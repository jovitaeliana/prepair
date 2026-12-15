// The account sheet's state (open or not, and on which tab), and the words the account surfaces
// use: the short sync line under the player's name, sign-in and pairing errors, and conflict
// copies. Sign-in is optional: signed out, the app plays solo and only offers it.
import { useSyncExternalStore } from "react";
import type { NotesSyncStatus, OversizedNote, SyncStatus } from "../../shared/ipc";

export type AccountTab = "account" | "invite" | "join";

let sheet: AccountTab | null = null;
const listeners = new Set<() => void>();

function set(next: AccountTab | null): void {
  sheet = next;
  for (const listener of listeners) listener();
}

/** The tab the account sheet is open on, or null while it is closed. */
export function useAccountSheet(): AccountTab | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => sheet,
  );
}

export function openAccountSheet(tab: AccountTab = "account"): void {
  set(tab);
}

export function closeAccountSheet(): void {
  set(null);
}

/** The code an IPC error starts with ("invite-used: ..."), or null. */
export function errorCode(error: unknown): string | null {
  const text = error instanceof Error ? error.message : String(error);
  // Electron prefixes errors from main with "Error invoking remote method '...': Error: ".
  return /([a-z-]+): /.exec(text.replace(/^.*Error: /, ""))?.[1] ?? null;
}

const SIGN_IN_ERRORS: Record<string, string> = {
  timeout: "The browser did not come back in time. Try again.",
  "state-mismatch": "That sign-in page was not the one prepair opened. Try again.",
  denied: "Sign-in did not finish.",
  "exchange-failed": "Sign-in did not finish. Check the connection and try again.",
  keychain: "This computer's keychain is not available, so prepair cannot keep you signed in.",
  "not-configured": "Sign-in is not set up in this build.",
  busy: "Already signed in.",
};

/** What a failed sign-in says, or null when the player cancelled it. */
export function signInError(error: unknown): string | null {
  const code = errorCode(error);
  if (code === "cancelled") return null;
  return (code && SIGN_IN_ERRORS[code]) ?? "Sign-in did not finish.";
}

const PAIR_ERRORS: Record<string, string> = {
  "invite-used": "That code has been used. Ask for a new one.",
  "invite-not-found": "No invite has this code.",
  "own-invite": "That is your own code. Send it to your partner.",
  "group-full": "That pair is full.",
  "already-paired": "You are already in a pair.",
  offline: "You are offline. Try again when connected.",
  "signed-out": "Sign in first.",
};

export function pairError(error: unknown): string {
  const code = errorCode(error);
  return (code && PAIR_ERRORS[code]) ?? "That did not work. Try again.";
}

const CONFLICT = /\.conflict-\d{4}-\d{2}-\d{2}-[a-z0-9]+(?:-\d+)?\.md$/i;

/** True for a conflict copy: the draft kept beside a note when two computers edited it apart. */
export function isConflictCopy(path: string): boolean {
  return CONFLICT.test(path);
}

/** The note a conflict copy was made beside. */
export function originalOf(path: string): string {
  return path.replace(CONFLICT, ".md");
}

/** "640 KB". */
export function kb(bytes: number): string {
  return `${Math.round(bytes / 1024)} KB`;
}

/** Notes that will not sync, by path, while notes sync can say so. */
export function oversizedOf(notes: NotesSyncStatus | null): Map<string, OversizedNote> {
  return new Map(
    notes && "oversized" in notes ? notes.oversized.map((note) => [note.path, note]) : [],
  );
}

/** Notes the player should look at: conflict copies, then notes too large to sync. */
export function notesToCheck(notes: NotesSyncStatus | null): string[] {
  if (!notes || !("conflicts" in notes)) return [];
  return [...notes.conflicts, ...notes.oversized.map((note) => note.path)];
}

/** The waiting count across attempts and notes. */
function waiting(sync: SyncStatus, notes: NotesSyncStatus | null): number {
  const attempts = "pending" in sync ? sync.pending : 0;
  const pendingNotes = notes && "pending" in notes ? notes.pending : 0;
  return attempts + pendingNotes;
}

export interface SyncLine {
  text: string;
  /** "action" for the sign-in offer, "warn" for something to look at. */
  tone: "muted" | "warn" | "action";
  /** The full error, when there is one. */
  title: string | null;
}

/** One status for the player, attempts and notes together, under their name in the sidebar. */
export function syncLine(sync: SyncStatus | null, notes: NotesSyncStatus | null): SyncLine | null {
  if (!sync) return null;
  if (sync.state === "signed-out") return { text: "Sign in", tone: "action", title: null };
  if (sync.state === "signing-in") return { text: "Signing in", tone: "muted", title: null };
  const error = sync.error ?? (notes && "error" in notes ? notes.error : null);
  if (error) return { text: "Sync error", tone: "warn", title: error };
  const count = waiting(sync, notes);
  if (sync.state === "offline") {
    return { text: count ? `Offline, ${count} waiting` : "Offline", tone: "muted", title: null };
  }
  if (notes?.state === "paused") return { text: "Notes paused", tone: "warn", title: null };
  const check = notesToCheck(notes).length;
  if (check) {
    return {
      text: `${check} ${check === 1 ? "note" : "notes"} to check`,
      tone: "warn",
      title: null,
    };
  }
  if (sync.state === "syncing" || count) {
    return { text: count ? `Syncing, ${count} waiting` : "Syncing", tone: "muted", title: null };
  }
  return { text: "Synced", tone: "muted", title: null };
}
