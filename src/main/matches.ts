import { BrowserWindow } from "electron";
import { createAiHost } from "../ai-host";
import type { MatchSession } from "../ai-host/types";
import { hashTrackingSampleNotes } from "../content/notes/hash-tracking.sample";
import { hashTracking } from "../content/subconcepts/hash-tracking";
import type { EventChannel, IpcHandlers, PrepairEvents } from "../shared/ipc";

type MatchHandlers = Pick<
  IpcHandlers,
  "detectClaude" | "startMatch" | "submitAnswer" | "abortMatch"
>;

function broadcast<E extends EventChannel>(channel: E, payload: PrepairEvents[E]): void {
  for (const window of BrowserWindow.getAllWindows()) window.webContents.send(channel, payload);
}

/** Exposes the AI host to the renderer. Matches run in the main process. */
export function matchHandlers(): MatchHandlers {
  const host = createAiHost();
  const sessions = new Map<string, MatchSession>();

  function session(matchId: string): MatchSession {
    const found = sessions.get(matchId);
    if (!found) throw new Error(`No running match ${matchId}`);
    return found;
  }

  return {
    detectClaude: () => host.detect(),
    async startMatch() {
      const claude = await host.detect();
      if (claude.state !== "ready") throw new Error(`Claude Code is not ready (${claude.state})`);
      // Events can fire before startMatch returns, so the id is read through this holder.
      const holder: { id?: string } = {};
      const match = host.startMatch(claude, {
        // The spike plays one fixed subconcept against sample notes.
        subconcept: hashTracking,
        notes: hashTrackingSampleNotes,
        onEvent: (event) => {
          if (holder.id) broadcast("matchEvent", { matchId: holder.id, event });
        },
      });
      holder.id = match.id;
      sessions.set(match.id, match);
      match.done
        .catch(() => {
          // Failure was already reported to the renderer as a "failed" event.
        })
        .finally(() => sessions.delete(match.id));
      return { matchId: match.id, subconceptName: hashTracking.name };
    },
    submitAnswer: (matchId, text) => session(matchId).submitAnswer(text),
    abortMatch: (matchId) => session(matchId).abort(),
  };
}
