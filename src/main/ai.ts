import { BrowserWindow } from "electron";
import { createAiHost } from "../ai-host";
import { assistantPhase } from "../ai-host/phase";
import type { AssistantSession, MatchSession, ReadyClaude } from "../ai-host/types";
import { subconceptContent } from "../shared/content";
import type { EventChannel, IpcHandlers, PrepairEvents } from "../shared/ipc";
import type { NotesBundle } from "./notes";

type AiHandlers = Pick<
  IpcHandlers,
  | "detectClaude"
  | "startMatch"
  | "submitAnswer"
  | "abortMatch"
  | "startAssistant"
  | "askAssistant"
  | "closeAssistant"
>;

function broadcast<E extends EventChannel>(channel: E, payload: PrepairEvents[E]): void {
  for (const window of BrowserWindow.getAllWindows()) window.webContents.send(channel, payload);
}

/**
 * Exposes the AI host to the renderer. Matches and assistant sessions run in the main process,
 * which also enforces closed book: no assistant session may start or answer while a match runs,
 * and starting a match ends every assistant session. The examiner gets the player's note for
 * the subconcept from the bundle; the assistant reads the bundle through read-only tools.
 */
export function aiHandlers(notes: NotesBundle): AiHandlers {
  const host = createAiHost();
  const matches = new Map<string, MatchSession>();
  const assistants = new Map<string, AssistantSession>();

  async function readyClaude(): Promise<ReadyClaude> {
    const claude = await host.detect();
    if (claude.state !== "ready") throw new Error(`Claude Code is not ready (${claude.state})`);
    return claude;
  }

  function match(matchId: string): MatchSession {
    const found = matches.get(matchId);
    if (!found) throw new Error(`No running match ${matchId}`);
    return found;
  }

  function assistant(sessionId: string): AssistantSession {
    if (matches.size > 0) throw new Error("The assistant is locked during a recall match");
    const found = assistants.get(sessionId);
    if (!found) throw new Error(`No assistant session ${sessionId}`);
    return found;
  }

  function closeAssistants(): void {
    for (const session of assistants.values()) session.close();
    assistants.clear();
  }

  return {
    detectClaude: () => host.detect(),
    async startMatch(subconceptId) {
      const subconcept = subconceptContent(subconceptId);
      if (!subconcept) throw new Error(`No content for subconcept ${subconceptId}`);
      const claude = await readyClaude();
      closeAssistants();
      const body = await notes.matchNotes(subconceptId);
      // Events can fire before startMatch returns, so the id is read through this holder.
      const holder: { id?: string } = {};
      const session = host.startMatch(claude, {
        subconcept,
        notes: { subconceptId, body },
        onEvent: (event) => {
          if (holder.id) broadcast("matchEvent", { matchId: holder.id, event });
        },
      });
      holder.id = session.id;
      matches.set(session.id, session);
      session.done
        .catch(() => {
          // Failure was already reported to the renderer as a "failed" event.
        })
        .finally(() => matches.delete(session.id));
      return { matchId: session.id, subconceptName: subconcept.name };
    },
    submitAnswer: (matchId, text) => match(matchId).submitAnswer(text),
    abortMatch: (matchId) => match(matchId).abort(),

    async startAssistant(context) {
      if (matches.size > 0) throw new Error("The assistant is locked during a recall match");
      // The phase comes from the page, decided here and not by the model.
      const phase = assistantPhase(context);
      if (phase === "testing") throw new Error("The assistant is locked during Testing");
      const claude = await readyClaude();
      const holder: { id?: string } = {};
      const session = host.startAssistant(claude, {
        phase,
        notes: { list: () => notes.paths(), read: (path) => notes.read(path) },
        onEvent: (event) => {
          if (holder.id) broadcast("assistantEvent", { sessionId: holder.id, event });
        },
      });
      holder.id = session.id;
      assistants.set(session.id, session);
      return { sessionId: session.id, phase };
    },
    askAssistant: (sessionId, text, context) => assistant(sessionId).ask(text, context),
    closeAssistant(sessionId) {
      assistants.get(sessionId)?.close();
      assistants.delete(sessionId);
    },
  };
}
