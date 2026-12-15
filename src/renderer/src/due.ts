// Due work as Today opens it: the queue of next-day reimplementations and spaced reviews as it
// stood when opened, the item on screen, and each item's draft, run and result. Nothing is
// recorded until an item is submitted, so leaving costs nothing and the session lives only in
// memory. While it is open the app locks navigation and the assistant, as for a recall match.
import { useSyncExternalStore } from "react";
import type { Answer, DueResult, DueView } from "../../shared/ipc";
import type { DueItem } from "../../shared/view-models";
import { emptyDraft, errorMessage, programFiles, type RunState, toAnswer } from "./drill";

export interface DueWork {
  view: DueView | null;
  /** Why the item could not open or be marked, such as "This is no longer due". */
  error: string | null;
  draft: Answer | null;
  run: RunState | null;
  file: string | null;
  submitting: boolean;
  result: DueResult | null;
}

export interface DueSession {
  /** The queue when it was opened: an item stays listed once done. */
  queue: DueItem[];
  /** The item on screen. */
  at: number;
  /** Epoch milliseconds on the page's clock, for the elapsed time. */
  startedAt: number;
  work: Record<string, DueWork>;
}

let session: DueSession | null = null;
const listeners = new Set<() => void>();

function set(next: DueSession | null): void {
  session = next;
  for (const listener of listeners) listener();
}

function updateWork(id: string, change: Partial<DueWork>): void {
  const work = session?.work[id];
  if (!session || !work) return;
  set({ ...session, work: { ...session.work, [id]: { ...work, ...change } } });
}

/** The open due work, or null. */
export function useDueSession(): DueSession | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => session,
  );
}

const blank: DueWork = {
  view: null,
  error: null,
  draft: null,
  run: null,
  file: null,
  submitting: false,
  result: null,
};

/** Opens the item at `at` of the queue, once. */
async function load(id: string): Promise<void> {
  if (!session || session.work[id]) return;
  set({ ...session, work: { ...session.work, [id]: blank } });
  try {
    const view = await window.prepair.startDue(id);
    updateWork(id, { view, draft: emptyDraft(view.item) });
  } catch (e) {
    updateWork(id, { error: errorMessage(e) });
  }
}

/** Opens due work on one item of the queue. */
export function openDue(queue: DueItem[], at: number): void {
  if (session) return;
  set({ queue, at, startedAt: Date.now(), work: {} });
  const id = queue[at]?.id;
  if (id) void load(id);
}

/** Moves to another item of the queue. */
export function showDue(at: number): void {
  const id = session?.queue[at]?.id;
  if (!session || !id) return;
  set({ ...session, at });
  void load(id);
}

/** Leaves due work. */
export function closeDue(): void {
  set(null);
}

export function setDueDraft(id: string, draft: Answer): void {
  updateWork(id, { draft });
}

export function setDueFile(id: string, file: string): void {
  updateWork(id, { file });
}

/** The file a code item's editor shows, which Run runs. */
export function dueFile(work: DueWork): string {
  const files = work.draft?.kind === "code" ? programFiles(work.draft.program) : [];
  return files.find((f) => f.path === work.file)?.path ?? files[0]?.path ?? "main.py";
}

/** Runs the item's program, ungraded. */
export async function runDue(id: string): Promise<void> {
  const work = session?.work[id];
  if (work?.draft?.kind !== "code") return;
  updateWork(id, { run: { state: "running" } });
  try {
    const out = await window.prepair.runDueCode(id, work.draft.program, dueFile(work));
    updateWork(id, { run: { state: "done", out } });
  } catch (e) {
    updateWork(id, { run: { state: "failed", error: errorMessage(e) } });
  }
}

/** Marks and records the item. A second click while it is marked does nothing. */
export async function submitDue(id: string): Promise<void> {
  const work = session?.work[id];
  if (!work?.view || !work.draft || work.submitting || work.result?.recorded) return;
  updateWork(id, { submitting: true, error: null });
  try {
    const result = await window.prepair.submitDue(id, toAnswer(work.view.item, work.draft));
    updateWork(id, { submitting: false, result, run: null });
  } catch (e) {
    updateWork(id, { submitting: false, error: errorMessage(e) });
  }
}
