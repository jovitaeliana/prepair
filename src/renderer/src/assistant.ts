// Assistant threads: each sidebar thread tab's conversation, kept here by thread id so it
// survives switching tabs, and the page context every question is sent with.
// A thread belongs to one phase. The sidebar replaces a page's threads when its phase changes
// (see sidebar.ts), and a thread never sends or shows under another phase.
import { useMemo, useSyncExternalStore } from "react";
import { assistantPhase } from "../../ai-host/phase";
import type { AssistantContext, AssistantPhase } from "../../shared/ipc";
import { notePathFor } from "../../shared/notes";
import { useDrills, useSubconcept } from "./data";
import type { Route } from "./routes";
import { assistantStep, findItem } from "./steps";

export interface AssistantTurn {
  role: "you" | "assistant";
  text: string;
}

/** idle before the first question, thinking while a reply streams, ready after it. */
export type AssistantState = "idle" | "thinking" | "ready" | "failed";

export interface Thread {
  id: string;
  phase: AssistantPhase;
  /** The page's title until the first question, then that question, shortened. */
  title: string;
  turns: AssistantTurn[];
  streaming: string;
  state: AssistantState;
  error: string | null;
}

/**
 * What the assistant may know about the page: public content and the page's note path. An open
 * drill, exercise or question is sent as the drill engine's public view of its prompt, never the
 * player's answer or a result, which holds the recorded answers.
 */
export function useAssistantContext(route: Route): AssistantContext {
  const id = route.screen === "subconcept" ? route.id : "";
  const view = useSubconcept(id);
  const drills = useDrills(id);
  const key = route.screen === "subconcept" ? route.item : undefined;
  return useMemo((): AssistantContext => {
    if (route.screen === "subconcept" && view) {
      const step = assistantStep(view, key);
      const items = view.sections.flatMap((section) => section.items);
      const open = findItem(view, key)?.item;
      const ref = open && "ref" in open ? open.ref : null;
      const task =
        ref && drills && "drills" in drills
          ? drills.drills.items.find((v) => v.ref.section === ref.section && v.ref.id === ref.id)
          : undefined;
      return {
        page: "subconcept",
        note: notePathFor(view.id),
        subconcept: {
          name: view.name,
          track: view.track,
          tier: view.tier,
          pattern: view.pattern,
          step,
          primer: items
            .flatMap((item) =>
              item.kind === "lesson"
                ? [`${item.title.replace(/[^.?!]$/, "$&.")} ${item.rest}`.trim(), ...item.code]
                : [],
            )
            .join("\n\n")
            .replaceAll("`", ""),
          problems: items.flatMap((item) => (item.kind === "problem" ? [item.problem.title] : [])),
          // The open item's own prompt, never its answers.
          drills: task ? [`${task.title}: ${task.prompt.join(" ")}`] : [],
        },
      };
    }
    const page = route.screen === "subconcept" || route.screen === "setup" ? "today" : route.screen;
    return { page };
  }, [route.screen, view, drills, key]);
}

const threads = new Map<string, Thread>();
/** The live session of each thread that has asked something. */
const sessions = new Map<string, { id: string; phase: AssistantPhase }>();
const listeners = new Set<() => void>();
let nextId = 0;
let listening = false;

function emit(): void {
  for (const listener of listeners) listener();
}

function update(id: string, change: (t: Thread) => Partial<Thread>): void {
  const thread = threads.get(id);
  if (!thread) return;
  threads.set(id, { ...thread, ...change(thread) });
  emit();
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function listen(): void {
  if (listening) return;
  listening = true;
  window.prepair.on("assistantEvent", ({ sessionId, event }) => {
    const id = [...sessions].find(([, s]) => s.id === sessionId)?.[0];
    if (!id) return;
    switch (event.type) {
      case "assistant_delta":
        update(id, (t) => ({ streaming: t.streaming + event.text }));
        break;
      case "assistant_message":
        update(id, (t) => ({
          streaming: "",
          turns: [...t.turns, { role: "assistant", text: event.text }],
        }));
        break;
      case "assistant_ready":
        update(id, () => ({ state: "ready" }));
        break;
      case "assistant_failed":
        update(id, () => ({ state: "failed", error: event.message }));
        sessions.delete(id);
        break;
    }
  });
}

/** Starts an empty thread for one phase. Returns its id, which its sidebar tab uses. */
export function createThread(phase: AssistantPhase, title: string): string {
  listen();
  nextId += 1;
  const id = `thread-${nextId}`;
  threads.set(id, { id, phase, title, turns: [], streaming: "", state: "idle", error: null });
  emit();
  return id;
}

function endSession(id: string): void {
  const session = sessions.get(id);
  sessions.delete(id);
  if (session) void window.prepair.closeAssistant(session.id).catch(() => undefined);
}

/** Ends a thread's session and forgets its conversation. Called when its tab closes. */
export function closeThread(id: string): void {
  endSession(id);
  threads.delete(id);
  emit();
}

/**
 * Clears every conversation, as a recall match starts. Main has already ended their sessions,
 * and the book stays closed: nothing said before the match is shown after it.
 */
export function clearThreads(): void {
  for (const id of threads.keys()) {
    sessions.delete(id);
    update(id, () => ({ turns: [], streaming: "", state: "idle", error: null }));
  }
}

const TITLE_LENGTH = 40;

function titleFrom(question: string): string {
  const line = question.replace(/\s+/g, " ").trim();
  return line.length > TITLE_LENGTH ? `${line.slice(0, TITLE_LENGTH - 1).trimEnd()}…` : line;
}

/**
 * Asks a question in a thread with the page the player is on. Ignored when the page is now in
 * another phase than the thread, or in Testing.
 */
export function ask(id: string, text: string, context: AssistantContext): void {
  const thread = threads.get(id);
  const question = text.trim();
  const phase = assistantPhase(context);
  if (!thread || !question || phase === "testing" || phase !== thread.phase) return;
  update(id, (t) => ({
    title: t.turns.length === 0 ? titleFrom(question) : t.title,
    turns: [...t.turns, { role: "you", text: question }],
    state: "thinking",
    error: null,
  }));
  void (async () => {
    try {
      let session = sessions.get(id);
      if (!session) {
        const started = await window.prepair.startAssistant(context);
        // The tab closed while the session started: drop it.
        if (!threads.has(id)) {
          void window.prepair.closeAssistant(started.sessionId).catch(() => undefined);
          return;
        }
        session = { id: started.sessionId, phase: started.phase };
        sessions.set(id, session);
      }
      await window.prepair.askAssistant(session.id, question, context);
    } catch (e) {
      update(id, () => ({ state: "failed", error: message(e) }));
    }
  })();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** A thread's conversation, or undefined once it is closed. */
export function useThread(id: string): Thread | undefined {
  return useSyncExternalStore(subscribe, () => threads.get(id));
}
