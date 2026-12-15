// The local ladder logs: every attempt that counts for rank, as one JSON line each.
// While signed out, a single solo log (userData/ladder-attempts.jsonl) holds local play.
// While signed in, each account has two append-only logs under accounts/<key>/:
// - ladder-attempts.jsonl: server-confirmed attempts in exact server `seq` order.
// - pending-attempts.jsonl: local attempts not yet confirmed by the server (the outbox).
// Standing, activity and drill completion are maintained incrementally in memory in O(1) per
// attempt, so the player sees rank, RR today and checkmarks offline and across devices without
// refolding the whole log or re-reading drill-attempts.jsonl.
import { createHash } from "node:crypto";
import { appendFile, mkdir, open, readFile, rename, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { app } from "electron";
import { z } from "zod";
import type { Grade } from "../ai-host/grade";
import type { Subconcept } from "../content/schema";
import {
  type ItemCompletion,
  type ItemRef,
  ItemRefSchema,
  type SubconceptCompletion,
} from "../drill-host/types";
import type { RecallResult, Standing } from "../shared/ipc";
import {
  type Attempt,
  applyAttempt,
  initialLadder,
  type LadderState,
  playerStanding,
  RECALL_PASS_PERCENT,
  type RecentRrBucket,
  recordRecentRr,
  rrSinceBuckets,
  solvedItemKey,
} from "../shared/ladder";
import type { ActivityItem } from "../shared/view-models";
import { drillLogPath } from "./drills";

const base = {
  id: z.string().min(1).max(64),
  at: z.number(),
  subconceptId: z.string().min(1).max(200),
  contentVersion: z.string().max(64),
};

const AttemptSchema = z.discriminatedUnion("kind", [
  z.object({
    ...base,
    kind: z.literal("item"),
    section: ItemRefSchema.shape.section,
    itemId: z.string().min(1).max(200),
    got: z.number(),
    of: z.number(),
    correct: z.boolean(),
    complete: z.boolean(),
  }),
  z.object({ ...base, kind: z.literal("recall"), percent: z.number(), voided: z.boolean() }),
]) satisfies z.ZodType<Attempt>;

/** What the ladder needs of a drill log record. Other fields are ignored. */
const DrillRecordSchema = z.object({
  id: z.string(),
  at: z.string(),
  subconceptId: z.string(),
  ref: ItemRefSchema,
  contentVersion: z.string(),
  score: z.object({ got: z.number(), of: z.number() }),
  correct: z.boolean(),
  complete: z.boolean(),
});

function parseLines<T>(text: string, schema: z.ZodType<T>): T[] {
  return text.split("\n").flatMap((line) => {
    if (!line.trim()) return [];
    try {
      const parsed = schema.safeParse(JSON.parse(line));
      return parsed.success ? [parsed.data] : [];
    } catch {
      // A line cut short by a crash.
      return [];
    }
  });
}

async function readText(path: string): Promise<string> {
  return readFile(path, "utf8").catch((error: unknown) => {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return "";
    throw error;
  });
}

async function fileSize(path: string): Promise<number> {
  return stat(path)
    .then((info) => info.size)
    .catch((error: unknown) => {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return 0;
      throw error;
    });
}

async function writeAtomic(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temp = `${path}.tmp`;
  await writeFile(temp, content, "utf8");
  await rename(temp, path);
}

function startOfToday(): number {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
}

/** Most feed lines kept per player. */
const FEED = 40;

/** Incremental fold accumulator; uses a Set for solved keys so each step is O(1). */
interface FoldAcc {
  ranks: LadderState["ranks"];
  solved: Set<string>;
  recallPaid: Record<string, number>;
  mastered: string[];
  recentRr: RecentRrBucket[];
  /** Newest last, capped at FEED. */
  activity: ActivityItem[];
}

function emptyFold(): FoldAcc {
  const init = initialLadder();
  return {
    ranks: { ...init.ranks },
    solved: new Set(),
    recallPaid: {},
    mastered: [],
    recentRr: [],
    activity: [],
  };
}

function cloneFold(acc: FoldAcc): FoldAcc {
  return {
    ranks: { ...acc.ranks },
    solved: new Set(acc.solved),
    recallPaid: { ...acc.recallPaid },
    mastered: [...acc.mastered],
    recentRr: [...acc.recentRr],
    activity: [...acc.activity],
  };
}

function applyToFold(acc: FoldAcc, attempt: Attempt, now: number): ReturnType<typeof applyAttempt> {
  const key = attempt.kind === "item" ? solvedItemKey(attempt) : null;
  const miniState: LadderState = {
    ranks: acc.ranks,
    solved: key && acc.solved.has(key) ? [key] : [],
    recallPaid: acc.recallPaid,
    mastered: acc.mastered,
  };
  const step = applyAttempt(miniState, attempt);
  acc.ranks = step.state.ranks;
  if (key && step.state.solved.length > miniState.solved.length) acc.solved.add(key);
  acc.recallPaid = step.state.recallPaid;
  acc.mastered = step.state.mastered;
  if (step.track && step.rr !== 0) {
    acc.recentRr = recordRecentRr(acc.recentRr, attempt.at, step.track, step.rr, now);
  }
  if (step.events.length > 0) {
    for (const [n, event] of step.events.entries()) {
      acc.activity.push({
        id: `${attempt.id}:${n}`,
        actor: "me",
        at: attempt.at,
        event,
      });
    }
    if (acc.activity.length > FEED) {
      acc.activity.splice(0, acc.activity.length - FEED);
    }
  }
  return step;
}

interface ItemStats {
  attempts: number;
  best: number;
  completed: boolean;
  lastAt: number;
}

type CompletionIndex = Map<string, Map<string, ItemStats>>;

const refKey = (section: ItemRef["section"], itemId: string) => `${section}/${itemId}`;

function addCompletion(index: CompletionIndex, attempt: Attempt): void {
  if (attempt.kind !== "item") return;
  let byItem = index.get(attempt.subconceptId);
  if (!byItem) {
    byItem = new Map();
    index.set(attempt.subconceptId, byItem);
  }
  const key = refKey(attempt.section, attempt.itemId);
  const existing = byItem.get(key);
  const score = attempt.complete && attempt.of > 0 ? attempt.got / attempt.of : 0;
  if (!existing) {
    byItem.set(key, {
      attempts: 1,
      best: score,
      completed: attempt.correct,
      lastAt: attempt.at,
    });
  } else {
    existing.attempts += 1;
    if (score > existing.best) existing.best = score;
    if (attempt.correct) existing.completed = true;
    if (attempt.at > existing.lastAt) existing.lastAt = attempt.at;
  }
}

export type LadderTarget = { kind: "solo" } | { kind: "account"; dir: string };

export interface LadderChange {
  /** Subconcepts whose item completion changed, or null after an account switch. */
  subconceptIds: string[] | null;
}

export interface Ladder {
  /** Confirmed server-ordered attempts followed by pending local ones. */
  attempts(): Promise<readonly Attempt[]>;
  /** Unsent local attempts (the outbox in account mode; all solo attempts while signed out). */
  pending(): Promise<readonly Attempt[]>;
  /** Number of unsent local attempts. */
  pendingCount(): Promise<number>;
  /** The local player's standing and activity, read from the incremental fold. */
  mine(): Promise<{ standing: Standing; activity: ActivityItem[] }>;
  /** Completion summary for one subconcept from confirmed + pending attempts. */
  completion(subconceptId: string, refs: readonly ItemRef[]): Promise<SubconceptCompletion>;
  /** True when the active log has any attempt (local or synced) for this item. */
  attempted(subconceptId: string, ref: ItemRef): Promise<boolean>;
  /** Records one drill attempt directly (O(1)) without re-reading drill-attempts.jsonl. */
  recordDrill(attempt: Attempt, advanceDrillCursor: boolean): Promise<void>;
  /**
   * Copies drill engine attempts written past the byte cursor (drill-import.json) into the active
   * log. Fast O(1) stat check when drill-attempts.jsonl has not grown.
   */
  importDrills(): Promise<void>;
  /** Appends local unsent attempts (e.g. solo play joining an account on first sign-in). */
  appendPending(attempts: readonly Attempt[]): Promise<void>;
  /**
   * Appends server-confirmed attempts in server `seq` order, strips any matching ids from the
   * pending outbox, and updates the incremental fold and completion index.
   */
  appendConfirmed(attempts: readonly Attempt[]): Promise<void>;
  /** Removes refused (`bad-input`) attempts from the pending outbox so they do not retry forever. */
  dropPending(ids: readonly string[]): Promise<void>;
  /** Records a graded recall match; the attempt id is the match id. */
  recordRecall(matchId: string, subconcept: Subconcept, grade: Grade): Promise<RecallResult>;
  /** What the last graded match on the subconcept did to the player's rank. */
  recallResult(subconceptId: string): Promise<RecallResult>;
  /** Switches between the solo log and an account's two-log folder, after pending writes land. */
  switchTo(target: LadderTarget): Promise<void>;
  /** Called after every change to the active log or switch between logs. */
  onChange(listener: (change: LadderChange) => void): () => void;
}

/** Every readable attempt in a log file that is not the active one, oldest first. */
export async function readLog(path: string): Promise<Attempt[]> {
  return parseLines(await readText(path), AttemptSchema);
}

/** The solo log: play while signed out. */
export function ladderPath(): string {
  return join(app.getPath("userData"), "ladder-attempts.jsonl");
}

const DrillCursorSchema = z.union([
  z.object({ offset: z.number().int().min(0) }),
  z.object({ lines: z.number().int().min(0) }),
]);

function toAttempt(r: z.infer<typeof DrillRecordSchema>): Attempt {
  return {
    id: r.id,
    at: Date.parse(r.at),
    subconceptId: r.subconceptId,
    contentVersion: r.contentVersion,
    kind: "item",
    section: r.ref.section,
    itemId: r.ref.id,
    got: r.score.got,
    of: r.score.of,
    correct: r.correct,
    complete: r.complete,
  };
}

interface LoadedLogs {
  confirmed: Attempt[];
  pending: Attempt[];
  confirmedIds: Set<string>;
  pendingIds: Set<string>;
  confirmedFold: FoldAcc;
  combinedFold: FoldAcc;
  confirmedCompletions: CompletionIndex;
}

function targetPaths(target: LadderTarget): { confirmedPath: string | null; pendingPath: string } {
  if (target.kind === "solo") return { confirmedPath: null, pendingPath: ladderPath() };
  return {
    confirmedPath: join(target.dir, "ladder-attempts.jsonl"),
    pendingPath: join(target.dir, "pending-attempts.jsonl"),
  };
}

export function openLadder(start: LadderTarget = { kind: "solo" }): Ladder {
  let target: LadderTarget = start;
  let loaded: Promise<LoadedLogs> | null = null;
  let writes: Promise<unknown> = Promise.resolve();
  let imports: Promise<unknown> = Promise.resolve();
  const listeners = new Set<(change: LadderChange) => void>();
  const recalls = new Map<string, Promise<RecallResult>>();

  function rebuildCombined(state: LoadedLogs, now = Date.now()): void {
    if (state.pending.length === 0) {
      state.combinedFold = state.confirmedFold;
      return;
    }
    const acc = cloneFold(state.confirmedFold);
    for (const a of state.pending) applyToFold(acc, a, now);
    state.combinedFold = acc;
  }

  async function loadTarget(t: LadderTarget): Promise<LoadedLogs> {
    const { confirmedPath, pendingPath } = targetPaths(t);
    const [confirmedText, pendingText] = await Promise.all([
      confirmedPath ? readText(confirmedPath) : Promise.resolve(""),
      readText(pendingPath),
    ]);
    const confirmedRaw = parseLines(confirmedText, AttemptSchema);
    const pendingRaw = parseLines(pendingText, AttemptSchema);
    const confirmed: Attempt[] = [];
    const confirmedIds = new Set<string>();
    const confirmedFold = emptyFold();
    const confirmedCompletions: CompletionIndex = new Map();
    const now = Date.now();
    for (const a of confirmedRaw) {
      if (confirmedIds.has(a.id)) continue;
      confirmedIds.add(a.id);
      confirmed.push(a);
      applyToFold(confirmedFold, a, now);
      addCompletion(confirmedCompletions, a);
    }
    const pending: Attempt[] = [];
    const pendingIds = new Set<string>();
    for (const a of pendingRaw) {
      if (confirmedIds.has(a.id) || pendingIds.has(a.id)) continue;
      pendingIds.add(a.id);
      pending.push(a);
    }
    const state: LoadedLogs = {
      confirmed,
      pending,
      confirmedIds,
      pendingIds,
      confirmedFold,
      combinedFold: confirmedFold,
      confirmedCompletions,
    };
    rebuildCombined(state, now);
    return state;
  }

  const ensureLoaded = (): Promise<LoadedLogs> => {
    loaded ??= loadTarget(target);
    return loaded;
  };

  const emit = (change: LadderChange) => {
    for (const listener of listeners) listener(change);
  };

  function serializeWrite<T>(task: () => Promise<T>): Promise<T> {
    const run = writes.then(task);
    writes = run.catch(() => undefined);
    return run;
  }

  function itemSubconcepts(attempts: readonly Attempt[]): string[] {
    const ids = new Set<string>();
    for (const a of attempts) if (a.kind === "item") ids.add(a.subconceptId);
    return [...ids];
  }

  async function appendPendingUnlocked(attempts: readonly Attempt[]): Promise<void> {
    const state = await ensureLoaded();
    const fresh: Attempt[] = [];
    for (const a of attempts) {
      if (state.confirmedIds.has(a.id) || state.pendingIds.has(a.id)) continue;
      state.pendingIds.add(a.id);
      fresh.push(a);
    }
    if (fresh.length === 0) return;
    const { pendingPath } = targetPaths(target);
    await mkdir(dirname(pendingPath), { recursive: true });
    await appendFile(pendingPath, fresh.map((a) => `${JSON.stringify(a)}\n`).join(""), "utf8");
    const now = Date.now();
    if (state.combinedFold === state.confirmedFold) {
      state.combinedFold = cloneFold(state.confirmedFold);
    }
    for (const a of fresh) {
      state.pending.push(a);
      applyToFold(state.combinedFold, a, now);
    }
    emit({ subconceptIds: itemSubconcepts(fresh) });
  }

  async function writeDrillCursor(offset: number): Promise<void> {
    const cursorPath = join(app.getPath("userData"), "drill-import.json");
    await writeAtomic(cursorPath, JSON.stringify({ offset }));
  }

  async function readDrillOffset(): Promise<number> {
    const cursorPath = join(app.getPath("userData"), "drill-import.json");
    const raw = await readText(cursorPath);
    if (!raw.trim()) return 0;
    try {
      const parsed = DrillCursorSchema.safeParse(JSON.parse(raw));
      if (!parsed.success) return 0;
      if ("offset" in parsed.data) return parsed.data.offset;
      // Migrate legacy line-count cursor once to a byte offset.
      const text = await readText(drillLogPath());
      const lines = text.split("\n");
      const count = Math.min(parsed.data.lines, Math.max(0, lines.length - 1));
      const prefix = count > 0 ? `${lines.slice(0, count).join("\n")}\n` : "";
      const offset = Buffer.byteLength(prefix, "utf8");
      await writeDrillCursor(offset);
      return offset;
    } catch {
      return 0;
    }
  }

  return {
    async attempts() {
      const state = await ensureLoaded();
      return state.pending.length === 0 ? state.confirmed : [...state.confirmed, ...state.pending];
    },

    async pending() {
      return [...(await ensureLoaded()).pending];
    },

    async pendingCount() {
      return (await ensureLoaded()).pending.length;
    },

    async mine() {
      const state = await ensureLoaded();
      const fold = state.combinedFold;
      const rrToday = rrSinceBuckets(fold.recentRr, startOfToday());
      const {
        name: _n,
        character: _c,
        ...standing
      } = playerStanding(
        { name: "", character: "crab" },
        fold.ranks,
        fold.mastered.length,
        rrToday,
      );
      return { standing, activity: [...fold.activity].reverse() };
    },

    async completion(subconceptId, refs) {
      const state = await ensureLoaded();
      const baseMap = state.confirmedCompletions.get(subconceptId);
      // Merge the small pending tail on top of the O(1) confirmed map.
      let merged = baseMap;
      for (const a of state.pending) {
        if (a.kind !== "item" || a.subconceptId !== subconceptId) continue;
        if (merged === baseMap) {
          merged = new Map();
          if (baseMap) {
            for (const [k, v] of baseMap) merged.set(k, { ...v });
          }
        }
        const key = refKey(a.section, a.itemId);
        const existing = merged?.get(key);
        const score = a.complete && a.of > 0 ? a.got / a.of : 0;
        if (!existing) {
          merged?.set(key, { attempts: 1, best: score, completed: a.correct, lastAt: a.at });
        } else {
          existing.attempts += 1;
          if (score > existing.best) existing.best = score;
          if (a.correct) existing.completed = true;
          if (a.at > existing.lastAt) existing.lastAt = a.at;
        }
      }
      const items: ItemCompletion[] = refs.map((ref) => {
        const stats = merged?.get(refKey(ref.section, ref.id));
        if (!stats) return { ref, attempts: 0, best: 0, completed: false, lastAt: null };
        return {
          ref,
          attempts: stats.attempts,
          best: stats.best,
          completed: stats.completed,
          lastAt: new Date(stats.lastAt).toISOString(),
        };
      });
      return {
        subconceptId,
        total: refs.length,
        completed: items.filter((i) => i.completed).length,
        items,
      };
    },

    async attempted(subconceptId, ref) {
      const state = await ensureLoaded();
      if (state.confirmedCompletions.get(subconceptId)?.has(refKey(ref.section, ref.id))) {
        return true;
      }
      return state.pending.some(
        (a) =>
          a.kind === "item" &&
          a.subconceptId === subconceptId &&
          a.section === ref.section &&
          a.itemId === ref.id,
      );
    },

    async recordDrill(attempt, advanceDrillCursor) {
      // Let any startup import finish first so advancing the cursor never skips an earlier line.
      await imports;
      await serializeWrite(async () => {
        await appendPendingUnlocked([attempt]);
        if (advanceDrillCursor) {
          const size = await fileSize(drillLogPath());
          if (size > 0) await writeDrillCursor(size);
        }
      });
    },

    importDrills() {
      const run = imports.then(async () => {
        const logFile = drillLogPath();
        const size = await fileSize(logFile);
        if (size === 0) return;
        let offset = await readDrillOffset();
        if (offset > size) offset = 0;
        if (size <= offset) return;
        const handle = await open(logFile, "r");
        let chunk: Buffer;
        try {
          chunk = Buffer.alloc(size - offset);
          const { bytesRead } = await handle.read(chunk, 0, chunk.length, offset);
          chunk = chunk.subarray(0, bytesRead);
        } finally {
          await handle.close();
        }
        // Only whole lines: a line the drill engine is still writing is read next time.
        const lastNewline = chunk.lastIndexOf(0x0a);
        if (lastNewline < 0) return;
        const completeText = chunk.subarray(0, lastNewline + 1).toString("utf8");
        const fresh = parseLines(completeText, DrillRecordSchema).map(toAttempt);
        if (fresh.length > 0) {
          await serializeWrite(() => appendPendingUnlocked(fresh));
        }
        await writeDrillCursor(offset + lastNewline + 1);
      });
      imports = run.catch(() => undefined);
      return run;
    },

    appendPending(attempts) {
      return serializeWrite(() => appendPendingUnlocked(attempts));
    },

    appendConfirmed(attempts) {
      return serializeWrite(async () => {
        if (attempts.length === 0) return;
        const { confirmedPath, pendingPath } = targetPaths(target);
        if (!confirmedPath) return;
        const state = await ensureLoaded();
        const freshConfirmed: Attempt[] = [];
        const incomingIds = new Set<string>();
        for (const a of attempts) {
          incomingIds.add(a.id);
          if (state.confirmedIds.has(a.id)) continue;
          state.confirmedIds.add(a.id);
          freshConfirmed.push(a);
        }
        if (freshConfirmed.length > 0) {
          await mkdir(dirname(confirmedPath), { recursive: true });
          await appendFile(
            confirmedPath,
            freshConfirmed.map((a) => `${JSON.stringify(a)}\n`).join(""),
            "utf8",
          );
          const now = Date.now();
          for (const a of freshConfirmed) {
            state.confirmed.push(a);
            applyToFold(state.confirmedFold, a, now);
            addCompletion(state.confirmedCompletions, a);
          }
        }
        let pendingChanged = false;
        const hadPending = new Set(state.pendingIds);
        if (state.pending.some((a) => incomingIds.has(a.id))) {
          state.pending = state.pending.filter((a) => !incomingIds.has(a.id));
          state.pendingIds = new Set(state.pending.map((a) => a.id));
          await writeAtomic(
            pendingPath,
            state.pending.map((a) => `${JSON.stringify(a)}\n`).join(""),
          );
          pendingChanged = true;
        }
        if (freshConfirmed.length > 0 || pendingChanged) {
          rebuildCombined(state);
          const newlyObserved = freshConfirmed.filter((a) => !hadPending.has(a.id));
          emit({ subconceptIds: itemSubconcepts(newlyObserved) });
        }
      });
    },

    dropPending(ids) {
      return serializeWrite(async () => {
        if (ids.length === 0) return;
        const drop = new Set(ids);
        const state = await ensureLoaded();
        if (!state.pending.some((a) => drop.has(a.id))) return;
        const { pendingPath } = targetPaths(target);
        const dropped = state.pending.filter((a) => drop.has(a.id));
        state.pending = state.pending.filter((a) => !drop.has(a.id));
        state.pendingIds = new Set(state.pending.map((a) => a.id));
        await writeAtomic(pendingPath, state.pending.map((a) => `${JSON.stringify(a)}\n`).join(""));
        rebuildCombined(state);
        emit({ subconceptIds: itemSubconcepts(dropped) });
      });
    },

    recordRecall(matchId, subconcept, grade) {
      const result = (async (): Promise<RecallResult> => {
        const attempt: Attempt = {
          id: matchId,
          at: Date.now(),
          subconceptId: subconcept.id,
          contentVersion: createHash("sha256")
            .update(JSON.stringify(subconcept.rubric))
            .digest("hex")
            .slice(0, 16),
          kind: "recall",
          percent: grade.overallPercent,
          voided: grade.voided,
        };
        // Wait for queued writes, so the state before is the state this attempt applies to.
        await writes;
        const state = await ensureLoaded();
        const beforeFold = cloneFold(state.combinedFold);
        const beforeRanks = { ...beforeFold.ranks };
        const step = applyToFold(beforeFold, attempt, Date.now());
        await serializeWrite(() => appendPendingUnlocked([attempt])).catch((error: unknown) => {
          // The result still stands; the match is not in the log, so it will not sync.
          console.error("The recall match could not be written to the ladder log:", error);
        });
        const track = step.track ?? subconcept.track;
        return {
          track,
          before: beforeRanks[track],
          after: step.state.ranks[track],
          rrGained: step.rr,
          passed: !grade.voided && grade.overallPercent >= RECALL_PASS_PERCENT,
        };
      })();
      recalls.set(subconcept.id, result);
      return result;
    },

    recallResult(subconceptId) {
      const found = recalls.get(subconceptId);
      if (!found) return Promise.reject(new Error(`No graded match on ${subconceptId}`));
      return found;
    },

    async switchTo(next) {
      await writes;
      await imports;
      if (
        next.kind === target.kind &&
        (next.kind === "solo" || (target.kind === "account" && next.dir === target.dir))
      ) {
        return;
      }
      target = next;
      loaded = null;
      emit({ subconceptIds: null });
    },

    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
