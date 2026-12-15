import { app, BrowserWindow } from "electron";
import { createAiHost } from "../ai-host";
import { assistantPhase } from "../ai-host/phase";
import type {
  AiHost,
  AssistantSession,
  ClaudeStatus,
  MatchSession,
  ReadyClaude,
} from "../ai-host/types";
import { subconceptContent } from "../shared/content";
import type { EventChannel, IpcHandlers, PrepairEvents } from "../shared/ipc";
import type { Ladder } from "./ladder";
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

/** Shared Claude status cache and judge runner used by both AI and drill handlers. */
export interface MainClaude {
  detect(): Promise<ClaudeStatus>;
  recheck(): Promise<ClaudeStatus>;
  judgeAnswers: AiHost["judgeAnswers"];
}

/** How long a ready Claude Code check stays cached before re-checking the CLI. */
const READY_CACHE_MS = 60_000;

/** Maximum live assistant sessions kept at once; older idle sessions are closed first. */
const MAX_ASSISTANTS = 2;

/** Idle assistant sessions close after this quiet period so Claude CLI processes do not pile up. */
const ASSISTANT_IDLE_MS = 5 * 60_000;

interface TrackedAssistant {
  session: AssistantSession;
  busy: boolean;
  started: boolean;
  timer: NodeJS.Timeout | null;
}

function broadcast<E extends EventChannel>(channel: E, payload: PrepairEvents[E]): void {
  for (const window of BrowserWindow.getAllWindows()) window.webContents.send(channel, payload);
}

/**
 * Exposes the AI host to the renderer. Matches and assistant sessions run in the main process,
 * which also enforces closed book: no assistant session may start or answer while a match runs,
 * and starting a match ends every assistant session. The examiner gets the player's note for
 * the subconcept from the bundle; the assistant reads the bundle through read-only tools. A
 * graded match goes into the ladder log. `assertNotTesting` throws while a ranked game runs,
 * which closes matches and the assistant too.
 */
export function aiHandlers(
  notes: NotesBundle,
  ladder: Ladder,
  assertCanWrite?: () => void,
  assertNotTesting?: () => void,
): { handlers: AiHandlers; claude: MainClaude } {
  const host = createAiHost();
  let cachedReady: { status: ReadyClaude; at: number } | null = null;
  let inflightDetect: Promise<ClaudeStatus> | null = null;

  function recordStatus(status: ClaudeStatus): ClaudeStatus {
    cachedReady = status.state === "ready" ? { status, at: Date.now() } : null;
    return status;
  }

  // Start checking Claude Code at app launch so Setup and the sidebar rarely wait on it.
  let initialDetect: Promise<ClaudeStatus> | null = host.detect().then(recordStatus);
  const matches = new Map<string, MatchSession>();
  const assistants = new Map<string, TrackedAssistant>();

  function detect(force = false): Promise<ClaudeStatus> {
    if (initialDetect) {
      const pending = initialDetect;
      initialDetect = null;
      return pending;
    }
    if (!force && cachedReady && Date.now() - cachedReady.at < READY_CACHE_MS) {
      return Promise.resolve(cachedReady.status);
    }
    if (inflightDetect) return inflightDetect;
    const run = host.detect().then(recordStatus);
    inflightDetect = run;
    void run.finally(() => {
      if (inflightDetect === run) inflightDetect = null;
    });
    return run;
  }

  function invalidateAndRecheck(): Promise<ClaudeStatus> {
    cachedReady = null;
    return detect(true);
  }

  async function readyClaude(): Promise<ReadyClaude> {
    const claude = await detect();
    if (claude.state !== "ready") throw new Error(`Claude Code is not ready (${claude.state})`);
    return claude;
  }

  function match(matchId: string): MatchSession {
    const found = matches.get(matchId);
    if (!found) throw new Error(`No running match ${matchId}`);
    return found;
  }

  function assistantEntry(sessionId: string): TrackedAssistant {
    if (matches.size > 0) throw new Error("The assistant is locked during a recall match");
    assertNotTesting?.();
    const found = assistants.get(sessionId);
    if (!found) throw new Error(`No assistant session ${sessionId}`);
    return found;
  }

  function closeAssistantEntry(sessionId: string): void {
    const entry = assistants.get(sessionId);
    if (!entry) return;
    if (entry.timer) clearTimeout(entry.timer);
    assistants.delete(sessionId);
    entry.session.close();
  }

  function armIdleTimer(sessionId: string, entry: TrackedAssistant): void {
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = setTimeout(() => {
      if (!entry.busy) closeAssistantEntry(sessionId);
    }, ASSISTANT_IDLE_MS);
  }

  function evictIdleAssistant(): void {
    if (assistants.size < MAX_ASSISTANTS) return;
    for (const [id, entry] of assistants) {
      if (!entry.busy) {
        closeAssistantEntry(id);
        return;
      }
    }
  }

  function closeAssistants(): void {
    for (const entry of assistants.values()) {
      if (entry.timer) clearTimeout(entry.timer);
      entry.session.close();
    }
    assistants.clear();
  }

  function closeMatches(): void {
    for (const session of matches.values()) session.abort();
    matches.clear();
  }

  app.on("will-quit", () => {
    closeAssistants();
    closeMatches();
  });

  const claude: MainClaude = {
    detect: () => detect(),
    recheck: () => invalidateAndRecheck(),
    judgeAnswers: (ready, request, controller) => host.judgeAnswers(ready, request, controller),
  };

  return {
    claude,
    handlers: {
      // Explicit UI checks consume the launch probe once, then always probe fresh.
      detectClaude: () => detect(true),
      async startMatch(subconceptId) {
        assertCanWrite?.();
        assertNotTesting?.();
        const subconcept = await subconceptContent(subconceptId);
        if (!subconcept) throw new Error(`No content for subconcept ${subconceptId}`);
        const ready = await readyClaude();
        closeAssistants();
        const body = await notes.matchNotes(subconceptId);
        // Events can fire before startMatch returns, so the id is read through this holder.
        const holder: { id?: string } = {};
        let started = false;
        let session: MatchSession;
        try {
          session = host.startMatch(ready, {
            subconcept,
            notes: { subconceptId, body },
            onEvent: (event) => {
              if (
                event.type === "examiner_delta" ||
                event.type === "examiner_message" ||
                event.type === "awaiting_answer"
              ) {
                started = true;
              } else if (event.type === "failed" && !started) {
                void invalidateAndRecheck();
              } else if (event.type === "graded" && holder.id) {
                // Recorded before the renderer hears of the grade, so it can ask for the result.
                void ladder.recordRecall(holder.id, subconcept, event.grade);
              }
              if (holder.id) broadcast("matchEvent", { matchId: holder.id, event });
            },
          });
        } catch (error) {
          void invalidateAndRecheck();
          throw error;
        }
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

      async startAssistant(context, earlier) {
        if (matches.size > 0) throw new Error("The assistant is locked during a recall match");
        assertNotTesting?.();
        // The phase comes from the page, decided here and not by the model.
        const phase = assistantPhase(context);
        if (phase === "testing") throw new Error("The assistant is locked during Testing");
        const ready = await readyClaude();
        evictIdleAssistant();
        const holder: { id?: string; entry?: TrackedAssistant } = {};
        let session: AssistantSession;
        try {
          session = host.startAssistant(ready, {
            phase,
            ...(earlier ? { earlier } : {}),
            notes: { list: () => notes.paths(), read: (path) => notes.read(path) },
            onEvent: (event) => {
              const id = holder.id;
              const entry = holder.entry;
              if (entry && id) {
                if (event.type === "assistant_delta" || event.type === "assistant_message") {
                  entry.started = true;
                } else if (event.type === "assistant_ready") {
                  entry.started = true;
                  entry.busy = false;
                  armIdleTimer(id, entry);
                } else if (event.type === "assistant_failed") {
                  entry.busy = false;
                  if (!entry.started) void invalidateAndRecheck();
                  if (entry.timer) clearTimeout(entry.timer);
                  assistants.delete(id);
                }
              }
              if (id) broadcast("assistantEvent", { sessionId: id, event });
            },
          });
        } catch (error) {
          void invalidateAndRecheck();
          throw error;
        }
        const entry: TrackedAssistant = { session, busy: false, started: false, timer: null };
        holder.id = session.id;
        holder.entry = entry;
        assistants.set(session.id, entry);
        armIdleTimer(session.id, entry);
        return { sessionId: session.id, phase };
      },
      askAssistant(sessionId, text, context) {
        const entry = assistantEntry(sessionId);
        // Move to the back of the map so LRU eviction closes the least recently used session.
        assistants.delete(sessionId);
        assistants.set(sessionId, entry);
        if (entry.timer) {
          clearTimeout(entry.timer);
          entry.timer = null;
        }
        entry.busy = true;
        try {
          entry.session.ask(text, context);
        } catch (error) {
          entry.busy = false;
          armIdleTimer(sessionId, entry);
          throw error;
        }
      },
      closeAssistant(sessionId) {
        closeAssistantEntry(sessionId);
      },
    },
  };
}
