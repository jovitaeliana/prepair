/// <reference types="vite/client" />
/// <reference types="electron-vite/node" />
// The drill engine (src/drill-host) behind the drill channels. It runs in the main process with
// its Python in worker threads, so answer keys and hidden tests stay here: the renderer gets
// key-free views, and recorded answers only in the result of a submission. Attempts go to an
// append-only log in the app's user data folder.
import { createHash } from "node:crypto";
import { join } from "node:path";
import { app } from "electron";
import { z } from "zod";
import pyrun from "../../scripts/content/pyrun.py?raw";
import { createDrillHost, type DrillHost } from "../drill-host";
import harness from "../drill-host/harness.py?raw";
import { contentItems, findItem } from "../drill-host/items";
import {
  AttemptRequestSchema,
  ScratchRunRequestSchema,
  type SubconceptCompletion,
} from "../drill-host/types";
import workerPath from "../drill-host/worker?modulePath";
import { subconceptContent } from "../shared/content";
import type { IpcHandlers } from "../shared/ipc";
import type { Attempt } from "../shared/ladder";
import type { MainClaude } from "./ai";
import { now } from "./clock";
import type { Ladder } from "./ladder";

type DrillHandlers = Pick<
  IpcHandlers,
  | "getDrills"
  | "submitDrillAttempt"
  | "runDrillCode"
  | "cancelDrillRun"
  | "getDrillCompletion"
  | "getDrillCompletions"
>;

const SubconceptId = z.string().min(1).max(200);
const SubconceptIds = z.array(SubconceptId).max(200);

/** Why the judge cannot mark, as the player reads it beside an unmarked part. */
const NOT_READY = {
  missing: "Claude Code was not found",
  logged_out: "Claude Code is signed out",
  outdated: "Claude Code is out of date",
  error: "Claude Code is not responding",
  folder_missing: "The Claude Code profile folder is missing",
} as const;

/** The attempt log: one JSON line per submitted attempt. */
export function drillLogPath(): string {
  return join(app.getPath("userData"), "drill-attempts.jsonl");
}

/** The folder holding Pyodide's cached memory snapshot across launches. */
export function pyodideCacheDir(): string {
  return join(app.getPath("userData"), "pyodide-cache");
}

/**
 * The drill channels, and the engine for ranked play (src/main/games.ts). The host is created on
 * first use, and its Python pool boots only when a DSA subconcept's drills are opened or Python
 * code runs. Completion summaries come from the synced ladder log so checkmarks, best scores and
 * section unlocks follow the player across devices. Each submitted attempt is appended directly
 * to the ladder log before the result is returned. `assertCanWrite` throws when a drill may not
 * be submitted (an inactive computer, a game in progress).
 */
export function openDrills(
  claude: MainClaude,
  ladder: Ladder,
  assertCanWrite?: () => void,
): { handlers: DrillHandlers; engine: () => DrillHost } {
  let host: DrillHost | null = null;
  const engine = (): DrillHost => {
    if (host) return host;
    host = createDrillHost({
      workerPath,
      python: { pyrun, harness },
      logPath: drillLogPath(),
      snapshotCacheDir: pyodideCacheDir(),
      content: subconceptContent,
      attempted: (subconceptId, ref) => ladder.attempted(subconceptId, ref),
      // Judged parts go to the player's Claude Code; when it is not ready, or does not answer
      // before the engine's deadline (which aborts the session), they come back unmarked.
      judge: {
        async judge(request, signal) {
          const status = await claude.detect();
          if (status.state !== "ready") throw new Error(NOT_READY[status.state]);
          const controller = new AbortController();
          signal.addEventListener("abort", () => controller.abort(), { once: true });
          try {
            return (await claude.judgeAnswers(status, request, controller)).verdicts;
          } catch (error) {
            if (!signal.aborted) {
              // Drop any cached ready state and re-check so sign-out or removal surfaces cleanly.
              const fresh = await claude.recheck();
              if (fresh.state !== "ready") throw new Error(NOT_READY[fresh.state]);
            }
            throw error;
          }
        },
      },
    });
    return host;
  };
  app.on("will-quit", () => void host?.close());
  const handlers: DrillHandlers = {
    getDrills: (subconceptId) => engine().drills(SubconceptId.parse(subconceptId)),
    submitDrillAttempt: async (request) => {
      assertCanWrite?.();
      const result = await engine().submit(AttemptRequestSchema.parse(request));
      const subconcept = await subconceptContent(result.subconceptId);
      const item = subconcept ? findItem(subconcept, result.ref) : undefined;
      const attempt: Attempt = {
        id: result.attemptId,
        at: now(),
        subconceptId: result.subconceptId,
        contentVersion: item
          ? createHash("sha256").update(JSON.stringify(item)).digest("hex").slice(0, 16)
          : "",
        kind: "item",
        section: result.ref.section,
        itemId: result.ref.id,
        got: result.score.got,
        of: result.score.of,
        correct: result.correct,
        complete: result.complete,
      };
      await ladder.recordDrill(attempt, result.logged).catch((error: unknown) => {
        // The next start copies it in from the drill log.
        console.error("The attempt could not be copied to the ladder log:", error);
      });
      return result;
    },
    runDrillCode: (request) => engine().runScratch(ScratchRunRequestSchema.parse(request)),
    cancelDrillRun: () => host?.cancelScratch(),
    getDrillCompletion: async (subconceptId) => {
      const id = SubconceptId.parse(subconceptId);
      const found = await subconceptContent(id);
      if (!found) throw new Error(`No content for subconcept ${id}`);
      return ladder.completion(
        id,
        contentItems(found).map((i) => i.ref),
      );
    },
    getDrillCompletions: async (subconceptIds) => {
      const unique = [...new Set(SubconceptIds.parse(subconceptIds))];
      const entries = await Promise.all(
        unique.map(async (id) => {
          const found = await subconceptContent(id);
          if (!found) return null;
          const summary = await ladder.completion(
            id,
            contentItems(found).map((i) => i.ref),
          );
          return [id, summary] as const;
        }),
      );
      const out: Record<string, SubconceptCompletion> = {};
      for (const entry of entries) {
        if (entry) out[entry[0]] = entry[1];
      }
      return out;
    },
  };
  return { handlers, engine };
}
