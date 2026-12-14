// Assistant threads: each sidebar thread tab's conversation, kept here by thread id so it
// survives switching tabs, and the page context every question is sent with.
// A thread belongs to one phase. The sidebar replaces a page's threads when its phase changes
// (see sidebar.ts), and a thread never sends or shows under another phase.
import { useMemo, useSyncExternalStore } from "react";
import { assistantPhase } from "../../ai-host/phase";
import type { AssistantContext, AssistantPhase, AssistantTurn } from "../../shared/ipc";
import { notePathFor } from "../../shared/notes";
import { useDrills, useSubconcept } from "./data";
import type { Route } from "./routes";
import { assistantStep, findItem } from "./steps";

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
/** The live session of each thread that has started or warmed. */
const sessions = new Map<string, { id: string; phase: AssistantPhase }>();
/** In-flight startAssistant calls, so prepareThread and ask share one startup. */
const starting = new Map<string, Promise<{ id: string; phase: AssistantPhase } | null>>();
const listeners = new Set<() => void>();
let nextId = 0;
let listening = false;
/** Bumped by clearThreads so a pre-start in flight during a match start is dropped. */
let generation = 0;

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
      case "assistant_failed": {
        const thread = threads.get(id);
        sessions.delete(id);
        // Ignore a silent failure from a pre-started session before the player has asked anything.
        if (thread?.state === "thinking") {
          update(id, () => ({ state: "failed", error: event.message }));
        }
        break;
      }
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
  generation += 1;
  for (const id of threads.keys()) {
    sessions.delete(id);
    update(id, () => ({ turns: [], streaming: "", state: "idle", error: null }));
  }
}

function ensureSession(
  id: string,
  context: AssistantContext,
): Promise<{ id: string; phase: AssistantPhase } | null> {
  const existing = sessions.get(id);
  if (existing) return Promise.resolve(existing);
  const pending = starting.get(id);
  if (pending) return pending;
  const gen = generation;
  // A thread that already has turns is getting a session to replace one main closed for being
  // idle. The new session is given the conversation so far, without the question being asked.
  const turns = threads.get(id)?.turns ?? [];
  const earlier = turns.at(-1)?.role === "you" ? turns.slice(0, -1) : turns;
  const run = window.prepair.startAssistant(context, earlier).then((started) => {
    const current = threads.get(id);
    // The tab closed, changed phase, or a recall match began while starting: drop the session.
    if (gen !== generation || !current || current.phase !== started.phase) {
      void window.prepair.closeAssistant(started.sessionId).catch(() => undefined);
      return null;
    }
    const session = { id: started.sessionId, phase: started.phase };
    sessions.set(id, session);
    return session;
  });
  starting.set(id, run);
  void run
    .catch(() => undefined)
    .finally(() => {
      if (starting.get(id) === run) starting.delete(id);
    });
  return run;
}

/**
 * Starts the thread's assistant session ahead of the first Send so CLI startup overlaps with
 * typing. Sends no model request; failures are ignored until the player actually asks.
 */
export function prepareThread(id: string, context: AssistantContext): void {
  const thread = threads.get(id);
  const phase = assistantPhase(context);
  if (!thread || phase === "testing" || phase !== thread.phase) return;
  if (sessions.has(id) || starting.has(id)) return;
  void ensureSession(id, context).catch(() => undefined);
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
      const session = await ensureSession(id, context);
      if (!session) return;
      try {
        await window.prepair.askAssistant(session.id, question, context);
      } catch (e) {
        // Main closes idle assistant sessions after a timeout or past its cap. Start a new one,
        // which is given the conversation so far.
        if (!message(e).includes("No assistant session")) throw e;
        sessions.delete(id);
        const fresh = await ensureSession(id, context);
        if (!fresh) return;
        await window.prepair.askAssistant(fresh.id, question, context);
      }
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
