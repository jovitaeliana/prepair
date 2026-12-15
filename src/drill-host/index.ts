// The drill engine: makes every drill, exercise and question of a content file playable.
// Plain Node, no Electron imports (enforced by Biome), so it runs in Electron's main process and
// under `bun test` alike. Python runs in Pyodide worker threads (pool.ts), answer keys never leave
// this module except in a result after a submission, and every attempt is appended to a local log.
import { createHash, randomUUID } from "node:crypto";
import type { Subconcept } from "../content/schema";
import { type BatchEntry, markBatch } from "./batch";
import { contentItems, findItem, subconceptDrills } from "./items";
import { AttemptLog } from "./log";
import { files, type Marked, markItem, runProgram, VerdictCache } from "./mark";
import { PythonPool } from "./pool";
import type { PythonSources } from "./protocol";
import {
  type AnswerJudge,
  type AttemptRequest,
  AttemptRequestSchema,
  type AttemptResult,
  type ItemRef,
  type ScratchRunRequest,
  ScratchRunRequestSchema,
  type ScratchRunResult,
  type SubconceptCompletion,
  type SubconceptDrills,
} from "./types";
import { type Disagreement, verifyContent } from "./verify";

export interface DrillHostOptions {
  /** worker.ts under Bun, or the worker chunk electron-vite builds (`?modulePath`). */
  workerPath: string | URL;
  /** The Python each interpreter loads; see protocol.ts. */
  python: PythonSources;
  /** The append-only attempt log, a JSON Lines file. */
  logPath: string;
  /** A subconcept's parsed content, or null when it has none. May be sync or async. */
  content: (subconceptId: string) => Subconcept | null | Promise<Subconcept | null>;
  /** Marks free text and judged cells. Without one, those parts come back unmarked. */
  judge: AnswerJudge | null;
  /** How long the judge has before its parts come back unmarked. Default 60 s. */
  judgeTimeoutMs?: number;
  /** Interpreters running at once. Default 2. */
  size?: number;
  /** Booted interpreters kept waiting. Default 2. */
  spares?: number;
  /** Optional folder for caching the Pyodide memory snapshot across launches. */
  snapshotCacheDir?: string | undefined;
  /** Optional check for attempts synced from other devices, used to unlock trace/predict Run. */
  attempted?: (subconceptId: string, ref: ItemRef) => boolean | Promise<boolean>;
}

export interface DrillHost {
  /** Every playable item of a subconcept, without answer keys. */
  drills(subconceptId: string): Promise<SubconceptDrills>;
  /** Marks an attempt, appends it to the log, and returns the result with the recorded answers. */
  submit(request: AttemptRequest): Promise<AttemptResult>;
  /** Starts booting the Python snapshot and spare interpreters ahead of DSA marking or runs. */
  warm(): void;
  /**
   * Marks answers without logging them, with every judged part in one judge request: ranked
   * games, reimplementations and reviews, which main records in the ladder log itself.
   */
  markBatch(entries: readonly BatchEntry[]): Promise<BatchMark[]>;
  /**
   * Runs the player's own program for a code item, or for a trace or predict item already
   * attempted; ungraded and unlogged. One run at a time: a new run cancels the one before.
   */
  runScratch(request: ScratchRunRequest): Promise<ScratchRunResult>;
  /** Cancels the scratch run in progress, if any. */
  cancelScratch(): void;
  /** Which items of a subconcept the player has completed, from the log. */
  completion(subconceptId: string): Promise<SubconceptCompletion>;
  /** Completion summaries for several subconcepts in one pass. */
  completions(subconceptIds: string[]): Promise<Record<string, SubconceptCompletion>>;
  /** Runs the subconcept's trace and predict programs and lists recorded values that differ. */
  verify(subconceptId: string): Promise<Disagreement[]>;
  close(): Promise<void>;
}

/** One marked answer of a batch: the item's marks and its score. */
export type BatchMark = Marked & Pick<AttemptResult, "score" | "correct" | "complete">;

/** The score of marked parts: credit over the parts that were marked. */
function scored(marked: Marked): BatchMark {
  const counted = marked.parts.filter((p) => p.mark !== "unmarked");
  const got = counted.reduce((sum, p) => sum + p.credit, 0);
  const of = counted.length;
  const complete = counted.length === marked.parts.length;
  return {
    ...marked,
    score: { got, of },
    correct: complete && of > 0 && got === of,
    complete,
  };
}

export function createDrillHost(options: DrillHostOptions): DrillHost {
  const pool = new PythonPool({
    workerPath: options.workerPath,
    python: options.python,
    size: options.size ?? 2,
    spares: options.spares ?? 2,
    snapshotCacheDir: options.snapshotCacheDir,
  });
  const log = new AttemptLog(options.logPath);
  const verdicts = new VerdictCache();
  let scratch: AbortController | null = null;

  async function subconcept(id: string): Promise<Subconcept> {
    const found = await options.content(id);
    if (!found) throw new Error(`No content for subconcept ${id}`);
    return found;
  }

  return {
    async drills(id) {
      const s = await subconcept(id);
      // Warm Python only when a DSA subconcept's drills are opened, not on completion queries.
      if (s.track === "dsa") pool.warm();
      return subconceptDrills(s);
    },

    async submit(input) {
      const request = AttemptRequestSchema.parse(input);
      const s = await subconcept(request.subconceptId);
      const item = findItem(s, request.ref);
      if (!item) throw new Error(`No item ${request.ref.section}/${request.ref.id} in ${s.id}`);
      const started = performance.now();
      const marked = await markItem(
        {
          pool,
          judge: options.judge,
          judgeTimeoutMs: options.judgeTimeoutMs ?? 60_000,
          verdicts,
          subconcept: s,
        },
        item,
        request.answer,
      );
      const markingMs = Math.round(performance.now() - started);
      const { complete, ...marks } = scored(marked);
      const result: Omit<AttemptResult, "logged"> = {
        attemptId: randomUUID(),
        subconceptId: s.id,
        ref: item.ref,
        kind: item.kind,
        ...marks,
        complete,
        durationMs: Math.round(request.durationMs),
        markingMs,
      };
      const logged = await log.append({
        v: 1,
        id: result.attemptId,
        at: new Date().toISOString(),
        subconceptId: s.id,
        ref: item.ref,
        kind: item.kind,
        contentVersion: createHash("sha256")
          .update(JSON.stringify(item))
          .digest("hex")
          .slice(0, 16),
        answer: request.answer,
        score: result.score,
        correct: result.correct,
        complete,
        parts: marked.parts.map((p) => ({ id: p.id, mark: p.mark })),
        durationMs: result.durationMs,
        markingMs,
      });
      return { ...result, logged };
    },

    warm() {
      pool.warm();
    },

    async markBatch(entries) {
      if (entries.some((e) => e.subconcept.track === "dsa")) pool.warm();
      const marked = await markBatch(
        pool,
        options.judge,
        options.judgeTimeoutMs ?? 60_000,
        verdicts,
        entries,
      );
      return marked.map(scored);
    },

    async runScratch(input) {
      const request = ScratchRunRequestSchema.parse(input);
      const s = await subconcept(request.subconceptId);
      const item = findItem(s, request.ref);
      if (!item) throw new Error(`No item ${request.ref.section}/${request.ref.id} in ${s.id}`);
      // Running a trace or predict program would print its answers, so only after an attempt.
      const allowed =
        item.kind === "code" ||
        ((item.kind === "trace" || item.kind === "predict") &&
          ((await log.attempted(s.id, item.ref)) ||
            Boolean(await options.attempted?.(s.id, item.ref))));
      if (!allowed) {
        throw new Error(
          item.kind === "trace" || item.kind === "predict"
            ? "Submit an answer before running this program"
            : `A ${item.kind} item has no code to run`,
        );
      }
      const program = files(request.program, "main.py");
      const entry = request.entry ?? "main.py";
      if (!program.some((f) => f.path === entry)) throw new Error(`The program has no ${entry}`);
      scratch?.abort();
      const controller = new AbortController();
      scratch = controller;
      try {
        const out = await pool.session(
          "player",
          (run) => runProgram(run, program, undefined, entry),
          {
            lane: "scratch",
            signal: controller.signal,
          },
        );
        return { ...out, cancelled: controller.signal.aborted };
      } finally {
        if (scratch === controller) scratch = null;
      }
    },

    cancelScratch() {
      scratch?.abort();
      scratch = null;
    },

    async completion(id) {
      const refs = contentItems(await subconcept(id)).map((i) => i.ref);
      const items = await log.completion(id, refs);
      return {
        subconceptId: id,
        total: refs.length,
        completed: items.filter((i) => i.completed).length,
        items,
      };
    },

    async completions(ids) {
      const unique = [...new Set(ids)];
      const entries = await Promise.all(
        unique.map(async (id) => {
          const found = await options.content(id);
          if (!found) return null;
          const refs = contentItems(found).map((i) => i.ref);
          const items = await log.completion(id, refs);
          const summary: SubconceptCompletion = {
            subconceptId: id,
            total: refs.length,
            completed: items.filter((i) => i.completed).length,
            items,
          };
          return [id, summary] as const;
        }),
      );
      const out: Record<string, SubconceptCompletion> = {};
      for (const entry of entries) {
        if (entry) out[entry[0]] = entry[1];
      }
      return out;
    },

    verify: async (id) => verifyContent(pool, await subconcept(id)),
    close: () => pool.close(),
  };
}

export type { BatchEntry } from "./batch";
export type * from "./types";
export type { Disagreement } from "./verify";
