// The ranked game in progress as the game screen plays it: the part on screen, the drafts typed
// here, each coding part's last run, and whether a lock-in or the finish is under way. It lives
// outside the screen, so a draft survives the screen remounting, and it is kept by game id.
// Main keeps the answers (answerGamePart): a draft is saved shortly after each change, so a game
// resumed after a restart, or ended by the timer, has what was typed. The engine lets an answer
// change until the game ends; this screen does not go back: parts before `at` are locked in,
// and `at` is kept in localStorage from the first time the game shows, so a restart resumes on
// the same part. A game first shown here after a restart elsewhere starts on its first
// unanswered part.
import { useSyncExternalStore } from "react";
import type { Answer, GameView } from "../../shared/ipc";
import { finishRankedGame } from "./data";
import { emptyDraft, errorMessage, programFiles, type RunState, toAnswer } from "./drill";

export interface GameSession {
  gameId: string;
  /** The part on screen; parts before it are locked in. */
  at: number;
  /** Drafts typed on this screen, by part. A part without one shows its saved answer. */
  drafts: Record<number, Answer>;
  /** Each coding part's last Run. */
  runs: Record<number, RunState>;
  /** The file open in a multi-file coding part, by part. */
  files: Record<number, string>;
  /** A lock-in or the finish is under way: the buttons wait. */
  busy: boolean;
  error: string | null;
}

/** How long after the last keystroke a draft is saved. */
const SAVE_AFTER_MS = 700;

const sessions = new Map<string, GameSession>();
const listeners = new Set<() => void>();
/** Drafts waiting to be saved, by `${gameId}:${part}`. */
const pending = new Map<string, { timer: number; save: () => Promise<void> }>();

const atKey = (gameId: string) => `prepair.game.${gameId}.at`;

function storedAt(gameId: string): number | null {
  try {
    const value = Number.parseInt(localStorage.getItem(atKey(gameId)) ?? "", 10);
    return Number.isInteger(value) ? value : null;
  } catch {
    return null;
  }
}

function storeAt(gameId: string, at: number): void {
  try {
    localStorage.setItem(atKey(gameId), String(at));
  } catch {
    // Without storage a restart resumes on the first unanswered part instead.
  }
}

function update(gameId: string, change: Partial<GameSession>): void {
  const session = sessions.get(gameId);
  if (!session) return;
  sessions.set(gameId, { ...session, ...change });
  for (const listener of listeners) listener();
}

/** The game's session, created on first use on the part it was left on. */
export function useGameSession(view: GameView): GameSession {
  if (!sessions.has(view.id)) {
    const firstOpen = view.parts.findIndex((p) => p.answer === null);
    const last = view.parts.length - 1;
    const at = Math.max(
      0,
      Math.min(storedAt(view.id) ?? (firstOpen === -1 ? last : firstOpen), last),
    );
    storeAt(view.id, at);
    sessions.set(view.id, {
      gameId: view.id,
      at,
      drafts: {},
      runs: {},
      files: {},
      busy: false,
      error: null,
    });
  }
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => sessions.get(view.id) as GameSession,
  );
}

/** What a part shows: the draft typed here, else its saved answer, else an empty one. */
export function draftOf(session: GameSession, view: GameView, part: number): Answer | null {
  const shown = view.parts[part];
  if (!shown) return null;
  return session.drafts[part] ?? shown.answer ?? emptyDraft(shown.item);
}

/** Saves a part's draft to main now. */
function save(view: GameView, part: number, draft: Answer): Promise<void> {
  const shown = view.parts[part];
  if (!shown) return Promise.resolve();
  return window.prepair
    .answerGamePart(view.id, part, toAnswer(shown.item, draft))
    .then(() => undefined);
}

/** Takes the save waiting for the part off the timer, and returns it. */
function take(gameId: string, part: number): (() => Promise<void>) | null {
  const key = `${gameId}:${part}`;
  const waiting = pending.get(key);
  if (!waiting) return null;
  pending.delete(key);
  window.clearTimeout(waiting.timer);
  return waiting.save;
}

/** Saves what is waiting for the part, if anything. */
async function flush(gameId: string, part: number): Promise<void> {
  await take(gameId, part)?.();
}

/** Saves every draft still waiting, as time runs out. Failures are only logged. */
export function flushAll(gameId: string): void {
  for (const key of pending.keys()) {
    if (!key.startsWith(`${gameId}:`)) continue;
    const part = Number(key.slice(gameId.length + 1));
    void flush(gameId, part).catch((e: unknown) =>
      console.error("A draft could not be saved:", errorMessage(e)),
    );
  }
}

/** Keeps a part's draft, and saves it once typing pauses. */
export function setDraft(view: GameView, part: number, draft: Answer): void {
  const session = sessions.get(view.id);
  if (!session) return;
  update(view.id, { drafts: { ...session.drafts, [part]: draft } });
  const key = `${view.id}:${part}`;
  const before = pending.get(key);
  if (before) window.clearTimeout(before.timer);
  const entry = {
    save: () =>
      save(view, part, draft).catch((e: unknown) => update(view.id, { error: errorMessage(e) })),
    timer: window.setTimeout(() => void flush(view.id, part), SAVE_AFTER_MS),
  };
  pending.set(key, entry);
}

export function setFile(gameId: string, part: number, file: string): void {
  const session = sessions.get(gameId);
  if (session) update(gameId, { files: { ...session.files, [part]: file } });
}

/** The file a coding part's editor shows, which Run runs. */
export function openFile(session: GameSession, draft: Answer | null, part: number): string {
  const files = draft?.kind === "code" ? programFiles(draft.program) : [];
  const picked = session.files[part];
  return files.find((f) => f.path === picked)?.path ?? files[0]?.path ?? "main.py";
}

/**
 * Locks in the part on screen and moves to the next, or on the last part ends the game. The
 * draft is saved first; a second click while it runs does nothing.
 */
export async function lockIn(view: GameView): Promise<void> {
  const session = sessions.get(view.id);
  if (!session || session.busy) return;
  const part = session.at;
  const draft = draftOf(session, view, part);
  update(view.id, { busy: true, error: null });
  try {
    // The draft as it stands now is saved once, in place of any save still waiting.
    take(view.id, part);
    if (draft) await save(view, part, draft);
    if (part >= view.parts.length - 1) {
      await finishRankedGame(view.id);
      return;
    }
    storeAt(view.id, part + 1);
    update(view.id, { at: part + 1, busy: false });
  } catch (e) {
    update(view.id, { busy: false, error: errorMessage(e) });
  }
}

/** Ends the game now: the part on screen counts as answered, the rest score nothing. */
export async function endNow(view: GameView): Promise<void> {
  const session = sessions.get(view.id);
  if (!session || session.busy) return;
  update(view.id, { busy: true, error: null });
  try {
    await flush(view.id, session.at);
    await finishRankedGame(view.id);
  } catch (e) {
    update(view.id, { busy: false, error: errorMessage(e) });
  }
}

/** Runs a coding part's program, ungraded, with the open file as __main__. */
export async function run(view: GameView, part: number): Promise<void> {
  const session = sessions.get(view.id);
  const draft = session && draftOf(session, view, part);
  if (!session || draft?.kind !== "code") return;
  const runs = (state: RunState) => ({ runs: { ...sessions.get(view.id)?.runs, [part]: state } });
  update(view.id, runs({ state: "running" }));
  try {
    const out = await window.prepair.runGameCode(
      view.id,
      part,
      draft.program,
      openFile(session, draft, part),
    );
    update(view.id, runs({ state: "done", out }));
  } catch (e) {
    update(view.id, runs({ state: "failed", error: errorMessage(e) }));
  }
}

/** Forgets a finished game's session. */
export function forgetGame(gameId: string): void {
  sessions.delete(gameId);
  try {
    localStorage.removeItem(atKey(gameId));
  } catch {
    // Nothing kept.
  }
}
