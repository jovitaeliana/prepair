// The What's new walkthrough's state: which version's notes this computer has seen, in
// localStorage, and the walkthrough waiting or open. After an update into a new release line
// (0.1 to 0.2) the notes of every line since the one last seen wait until App can show them (not
// over setup, a match, a game, due work or the session cover); closing them marks this version
// seen. A patch update (0.2.1 to 0.2.2) has none and is marked seen at once. A fresh install sees
// none: setup is its introduction. Settings opens every line's notes again.
import { useSyncExternalStore } from "react";
import { notesBetween, type WhatsNewStep } from "../../shared/whats-new";
import { setupComplete } from "./profile";

const KEY = "prepair.whatsNew.v1";
/**
 * What a player whose computer has no record has seen: 0.2.0 stored none, so an existing player
 * (setup done) is taken to come from before any notes.
 */
const BEFORE_NOTES = "0.1.0";

/** One step of the walkthrough, with the release line it is new in. */
export interface WalkStep extends WhatsNewStep {
  version: string;
}

export interface WhatsNew {
  steps: WalkStep[];
  /** The step shown first. */
  start: number;
  /** The version being run: closing marks it seen. */
  version: string;
}

/** The version seen; null when a fresh install has not learnt its version yet; undefined: no record. */
function readSeen(): string | null | undefined {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw === null) return undefined;
    const value: unknown = JSON.parse(raw);
    if (typeof value !== "object" || value === null || !("seen" in value)) return undefined;
    return typeof value.seen === "string" ? value.seen : null;
  } catch {
    return undefined;
  }
}

function writeSeen(seen: string | null): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ seen }));
  } catch (e) {
    console.error("What's new could not be marked seen:", e);
  }
}

// A fresh install is known now, before setup can be finished and before main says its version:
// it has seen everything up to the version it first ran.
if (readSeen() === undefined && !setupComplete()) writeSeen(null);

let waiting: WhatsNew | null = null;
const listeners = new Set<() => void>();

function set(next: WhatsNew | null): void {
  waiting = next;
  for (const listener of listeners) listener();
}

const flatten = (notes: ReturnType<typeof notesBetween>): WalkStep[] =>
  notes.flatMap(({ version, steps }) => steps.map((step) => ({ ...step, version })));

/** Called once main has said the app's version: queues the notes of the lines since the last version seen. */
export function loadWhatsNew(version: string): void {
  const seen = readSeen();
  const steps = seen === null ? [] : flatten(notesBetween(seen ?? BEFORE_NOTES, version));
  if (steps.length === 0) {
    writeSeen(version);
    return;
  }
  set({ steps, start: 0, version });
}

/** Every release line's notes up to this version's, opened at the first step of the newest. */
export function openWhatsNew(version: string): void {
  const steps = flatten(notesBetween(null, version));
  if (steps.length === 0) return;
  const newest = steps.at(-1)?.version;
  set({ steps, start: steps.findIndex((step) => step.version === newest), version });
}

/** Closes the walkthrough; its version is seen. */
export function closeWhatsNew(): void {
  if (waiting) writeSeen(waiting.version);
  set(null);
}

/** The walkthrough waiting to show or showing, or null. */
export function useWhatsNew(): WhatsNew | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => waiting,
  );
}
