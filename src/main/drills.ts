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
import { createAiHost } from "../ai-host";
import { createDrillHost, type DrillHost } from "../drill-host";
import harness from "../drill-host/harness.py?raw";
import { AttemptRequestSchema, ScratchRunRequestSchema } from "../drill-host/types";
import workerPath from "../drill-host/worker?modulePath";
import { subconceptContent } from "../shared/content";
import type { IpcHandlers } from "../shared/ipc";

type DrillHandlers = Pick<
  IpcHandlers,
  "getDrills" | "submitDrillAttempt" | "runDrillCode" | "cancelDrillRun" | "getDrillCompletion"
>;

const SubconceptId = z.string().min(1).max(200);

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

/**
 * The drill channels. The engine starts on first use, when a page first asks for drills, so the
 * Python runtime boots while the player reads and not at app launch.
 */
export function drillHandlers(): DrillHandlers {
  let host: DrillHost | null = null;
  const engine = (): DrillHost => {
    if (host) return host;
    const ai = createAiHost();
    host = createDrillHost({
      workerPath,
      python: { pyrun, harness },
      logPath: drillLogPath(),
      content: subconceptContent,
      // Judged parts go to the player's Claude Code; when it is not ready, or does not answer
      // before the engine's deadline (which aborts the session), they come back unmarked.
      judge: {
        async judge(request, signal) {
          const claude = await ai.detect();
          if (claude.state !== "ready") throw new Error(NOT_READY[claude.state]);
          const controller = new AbortController();
          signal.addEventListener("abort", () => controller.abort(), { once: true });
          return (await ai.judgeAnswers(claude, request, controller)).verdicts;
        },
      },
    });
    return host;
  };
  app.on("will-quit", () => void host?.close());
  return {
    getDrills: (subconceptId) => engine().drills(SubconceptId.parse(subconceptId)),
    submitDrillAttempt: (request) => engine().submit(AttemptRequestSchema.parse(request)),
    runDrillCode: (request) => engine().runScratch(ScratchRunRequestSchema.parse(request)),
    cancelDrillRun: () => host?.cancelScratch(),
    getDrillCompletion: (subconceptId) => engine().completion(SubconceptId.parse(subconceptId)),
  };
}
