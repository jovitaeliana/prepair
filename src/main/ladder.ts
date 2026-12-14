// The local ladder log: every attempt that counts for rank, in the order it happened, as one JSON
// line each in the user data folder. It is the outbox the sync uploads from (src/main/sync.ts),
// and the player's own rank, RR today and activity are folded from it with the shared rules
// (src/shared/ladder.ts), so they show with no network and no account.
// Drill, exercise and question attempts are copied in from the drill engine's log; recall matches
// are written here when the judge grades them.
import { createHash } from "node:crypto";
import { appendFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { app } from "electron";
import { z } from "zod";
import type { Grade } from "../ai-host/grade";
import type { Subconcept } from "../content/schema";
import { ItemRefSchema } from "../drill-host/types";
import type { RecallResult, Standing } from "../shared/ipc";
import {
  type Attempt,
  applyAttempt,
  deriveLadder,
  playerStanding,
  RECALL_PASS_PERCENT,
} from "../shared/ladder";
import type { ActivityItem, Track } from "../shared/view-models";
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

function startOfToday(): number {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
}

/** Most feed lines kept per player. */
const FEED = 40;

export interface Ladder {
  /** Every attempt, oldest first. */
  attempts(): Promise<readonly Attempt[]>;
  /** The local player's standing and activity, folded from the log. */
  mine(): Promise<{ standing: Standing; activity: ActivityItem[] }>;
  /** Copies drill engine attempts the log does not have yet. */
  importDrills(): Promise<void>;
  /** Records a graded recall match; the attempt id is the match id. */
  recordRecall(matchId: string, subconcept: Subconcept, grade: Grade): Promise<RecallResult>;
  /** What the last graded match on the subconcept did to the player's rank. */
  recallResult(subconceptId: string): Promise<RecallResult>;
  /** Replaces the log with `attempts`, as after reading a recovered account's history back. */
  replace(attempts: readonly Attempt[]): Promise<void>;
  /** Called after every change to the log. */
  onChange(listener: () => void): void;
}

export function ladderPath(): string {
  return join(app.getPath("userData"), "ladder-attempts.jsonl");
}

export function openLadder(path = ladderPath()): Ladder {
  let log: Promise<Attempt[]> | null = null;
  let writes: Promise<unknown> = Promise.resolve();
  const listeners = new Set<() => void>();
  const recalls = new Map<string, Promise<RecallResult>>();

  const all = () => {
    log ??= readText(path).then((text) => parseLines(text, AttemptSchema));
    return log;
  };
  const changed = () => {
    for (const listener of listeners) listener();
  };

  /** Appends attempts whose id the log does not have. Writes are queued, so lines never mix. */
  function append(attempts: Attempt[]): Promise<void> {
    const write = writes.then(async () => {
      const records = await all();
      const known = new Set(records.map((a) => a.id));
      const fresh = attempts.filter((a) => !known.has(a.id));
      if (fresh.length === 0) return;
      await mkdir(dirname(path), { recursive: true });
      await appendFile(path, fresh.map((a) => `${JSON.stringify(a)}\n`).join(""), "utf8");
      records.push(...fresh);
      changed();
    });
    writes = write.catch(() => undefined);
    return write;
  }

  async function mine() {
    const attempts = await all();
    const { state, applied } = deriveLadder(attempts);
    const today = startOfToday();
    const rrToday: Record<Track, number> = { dsa: 0, "system-design": 0 };
    for (const a of applied) if (a.track && a.attempt.at >= today) rrToday[a.track] += a.rr;
    const {
      name: _n,
      character: _c,
      ...standing
    } = playerStanding(
      { name: "", character: "crab" },
      state.ranks,
      state.mastered.length,
      rrToday,
    );
    const activity = applied
      .flatMap((a) =>
        a.events.map(
          (event, n): ActivityItem => ({
            id: `${a.attempt.id}:${n}`,
            actor: "me",
            at: a.attempt.at,
            event,
          }),
        ),
      )
      .reverse()
      .slice(0, FEED);
    return { standing, activity };
  }

  return {
    attempts: all,
    mine,

    async importDrills() {
      const records = parseLines(await readText(drillLogPath()), DrillRecordSchema);
      await append(
        records.map(
          (r): Attempt => ({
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
          }),
        ),
      );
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
        const before = deriveLadder(await all()).state;
        const step = applyAttempt(before, attempt);
        await append([attempt]).catch((error: unknown) => {
          // The result still stands; the match is not in the log, so it will not sync.
          console.error("The recall match could not be written to the ladder log:", error);
        });
        const track = step.track ?? subconcept.track;
        return {
          track,
          before: before.ranks[track],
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

    async replace(attempts) {
      const write = writes.then(async () => {
        await mkdir(dirname(path), { recursive: true });
        const temp = `${path}.tmp`;
        await writeFile(temp, attempts.map((a) => `${JSON.stringify(a)}\n`).join(""), "utf8");
        await rename(temp, path);
        log = Promise.resolve([...attempts]);
        changed();
      });
      writes = write.catch(() => undefined);
      return write;
    },

    onChange(listener) {
      listeners.add(listener);
    },
  };
}
