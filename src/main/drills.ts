/// <reference types="vite/client" />
/// <reference types="electron-vite/node" />
// The drill engine (src/drill-host) behind the drill channels. It runs in the main process with
// its Python in worker threads, so answer keys and hidden tests stay here: the renderer gets
// key-free views, and recorded answers only in the result of a submission. Attempts go to an
// append-only log in the app's user data folder.
import { join } from "node:path";
import { app } from "electron";
import { z } from "zod";
import pyrun from "../../scripts/content/pyrun.py?raw";
import { createDrillHost, type DrillHost } from "../drill-host";
import harness from "../drill-host/harness.py?raw";
import { AttemptRequestSchema, ScratchRunRequestSchema } from "../drill-host/types";
import workerPath from "../drill-host/worker?modulePath";
import { subconceptContent } from "../shared/content";
import type { IpcHandlers } from "../shared/ipc";
import type { MainClaude } from "./ai";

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
 * The drill channels. The host is created on first use, and its Python pool boots only when a DSA
 * subconcept's drills are opened or Python code runs, never for getDrillCompletion alone.
 * `submitted` runs after each attempt is marked and logged, before the result is returned, so the
 * ladder already counts the attempt when the page shows it.
 */
export function drillHandlers(claude: MainClaude, submitted: () => Promise<void>): DrillHandlers {
  let host: DrillHost | null = null;
  const engine = (): DrillHost => {
    if (host) return host;
    host = createDrillHost({
      workerPath,
      python: { pyrun, harness },
      logPath: drillLogPath(),
      snapshotCacheDir: pyodideCacheDir(),
      content: subconceptContent,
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
  return {
    getDrills: (subconceptId) => engine().drills(SubconceptId.parse(subconceptId)),
    submitDrillAttempt: async (request) => {
      const result = await engine().submit(AttemptRequestSchema.parse(request));
      await submitted().catch((error: unknown) => {
        // The next start copies it in from the drill log.
        console.error("The attempt could not be copied to the ladder log:", error);
      });
      return result;
    },
    runDrillCode: (request) => engine().runScratch(ScratchRunRequestSchema.parse(request)),
    cancelDrillRun: () => host?.cancelScratch(),
    getDrillCompletion: (subconceptId) => engine().completion(SubconceptId.parse(subconceptId)),
    getDrillCompletions: (subconceptIds) =>
      engine().completions(SubconceptIds.parse(subconceptIds)),
  };
}
