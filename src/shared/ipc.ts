// The typed contract between the renderer and the Electron main process.
// Each key of PrepairInvoke is also its IPC channel name, handled with ipcMain.handle.
// Each key of PrepairEvents is a channel main pushes to the renderer with webContents.send.
// Preload exposes an object that satisfies PrepairApi as window.prepair,
// and main registers one handler per invoke key through IpcHandlers.
import type {
  AssistantContext,
  AssistantEvent,
  AssistantPhase,
  AssistantTurn,
  ClaudeStatus,
  MatchEvent,
} from "../ai-host/types";
import type {
  AttemptRequest,
  AttemptResult,
  ScratchRunRequest,
  ScratchRunResult,
  SubconceptCompletion,
  SubconceptDrills,
} from "../drill-host/types";
import type { NoteTree } from "./notes";
import type {
  ActivityItem,
  PlayerIdentity,
  PlayerStanding,
  RecallOutcome,
  SubconceptPage,
} from "./view-models";

export type {
  AssistantContext,
  AssistantEvent,
  AssistantPhase,
  AssistantTurn,
  ClaudeStatus,
  MatchEvent,
} from "../ai-host/types";
export type * from "../drill-host/types";

export interface AppInfo {
  name: string;
  version: string;
  electronVersion: string;
}

/** A player's standing without name and character; the local player's come from the profile. */
export type Standing = Omit<PlayerStanding, keyof PlayerIdentity>;

/**
 * Where the account and uploads stand. "signed-out": solo play; `error` says why the last sign-in
 * failed, if it did. "signing-in": the browser is open at the sign-in page. "offline": signed in
 * but not connected (or not yet authenticated) to the server. `pending` counts attempts in the
 * account's local log the server has not confirmed.
 */
export type SyncStatus =
  | { state: "signed-out"; error: string | null }
  | { state: "signing-in" }
  | { state: "offline" | "syncing" | "synced"; pending: number; error: string | null };

/** The ladder as main derives it (src/main/ladder.ts) and syncs it (src/main/sync.ts). */
export interface LadderSnapshot {
  /** The local player, folded from the local attempt log, so it shows offline and unpaired. */
  me: Standing;
  /** The local player's activity, newest first. */
  myActivity: ActivityItem[];
  /** The signed-in account, or null when signed out. */
  account: (PlayerIdentity & { email: string }) | null;
  /** The partner as the server has them, or null until paired and synced once. */
  pair: {
    partner: PlayerStanding;
    /** Newest first. */
    partnerActivity: ActivityItem[];
    /** Epoch milliseconds. */
    pairedAt: number;
    code: string;
  } | null;
  sync: SyncStatus;
}

/** Ladder, account and pair state without sync status (pushed separately on ladderChanged). */
export type LadderData = Omit<LadderSnapshot, "sync">;

/** What a graded recall match did to the player's rank; the renderer adds the unlocked problems. */
export type RecallResult = Omit<RecallOutcome, "easyUnlocked">;

export interface PrepairInvoke {
  getAppInfo(): Promise<AppInfo>;
  detectClaude(): Promise<ClaudeStatus>;
  /** Starts a recall match on a subconcept that has content. Fails unless claude is ready. */
  startMatch(subconceptId: string): Promise<{ matchId: string; subconceptName: string }>;
  submitAnswer(matchId: string, text: string): Promise<void>;
  abortMatch(matchId: string): Promise<void>;
  /**
   * Starts an assistant conversation for the phase of the given page. Fails for a Testing page
   * and while a recall match runs. `earlier` is the conversation so far when the session
   * replaces one that main closed for being idle.
   */
  startAssistant(
    context: AssistantContext,
    earlier?: AssistantTurn[],
  ): Promise<{ sessionId: string; phase: Exclude<AssistantPhase, "testing"> }>;
  /** Fails when the page is now in another phase than the session, or while a match runs. */
  askAssistant(sessionId: string, text: string, context: AssistantContext): Promise<void>;
  closeAssistant(sessionId: string): Promise<void>;
  /** The notes bundle as a tree. Note paths are relative to the bundle root, with "/". */
  listNotes(): Promise<NoteTree>;
  /** A note's full text, or null when it does not exist. Only .md paths inside the bundle. */
  readNote(path: string): Promise<string | null>;
  /** Replaces a note atomically, creating its folders. Only .md paths inside the bundle. */
  writeNote(path: string, content: string): Promise<void>;
  /**
   * Creates <kebab-name>.md in a bundle folder ("" is the root) with minimal frontmatter.
   * An existing note of that name is kept as it is. Returns the note's path either way.
   */
  createNote(folder: string, name: string): Promise<{ path: string }>;

  /**
   * A subconcept page's public content (src/main/page.ts), or null when the subconcept has no
   * content file. Content files stay in main.
   */
  getSubconceptPage(subconceptId: string): Promise<SubconceptPage | null>;

  // Drills: the drill engine (src/drill-host) behind src/main/drills.ts. Answer keys and hidden
  // tests stay in main; recorded answers reach the renderer only in an AttemptResult.
  /** Every playable item of a subconcept (drills, exercises, questions), with no answers. */
  getDrills(subconceptId: string): Promise<SubconceptDrills>;
  /** Marks one attempt at one item, appends it to the attempt log, and returns the result. */
  submitDrillAttempt(request: AttemptRequest): Promise<AttemptResult>;
  /**
   * Runs the player's own program in the Python runner, ungraded and unlogged: for a code item,
   * or a trace or predict item after an attempt. A new run cancels the one in progress.
   */
  runDrillCode(request: ScratchRunRequest): Promise<ScratchRunResult>;
  /** Cancels the run in progress; its runDrillCode resolves with `cancelled: true`. */
  cancelDrillRun(): Promise<void>;
  /** Attempts, best score and completion per item of a subconcept, from the attempt log. */
  getDrillCompletion(subconceptId: string): Promise<SubconceptCompletion>;
  /** Completion summaries for several subconcepts in one call. */
  getDrillCompletions(subconceptIds: string[]): Promise<Record<string, SubconceptCompletion>>;

  // Ladder, account and pair (src/main/ladder.ts, src/main/sync.ts, src/main/auth.ts). Errors carry
  // a code first in their message: "invite-used: ...", "cancelled: ...". See ErrorCode in
  // convex/model.ts and SignInFailure in src/main/auth.ts. No token ever crosses this boundary.
  getLadder(): Promise<LadderSnapshot>;
  /** What the last graded recall match on the subconcept did to the player's rank. */
  getRecallResult(subconceptId: string): Promise<RecallResult>;
  /**
   * Signs in with WorkOS AuthKit in the system browser. Resolves once signed in; rejects when
   * cancelled, timed out, or the browser hand-off fails. Fails when already signed in.
   */
  signIn(): Promise<void>;
  /** Ends a sign-in in progress; its signIn rejects with "cancelled". */
  cancelSignIn(): Promise<void>;
  /** Signs out on this machine. The account's local data stays for the next sign-in. */
  signOut(): Promise<void>;
  /** Changes the name and character the partner sees, and keeps them for the next sign-in. */
  updateAccount(identity: PlayerIdentity): Promise<void>;
  /** A single-use code a partner joins with. Fails once the pair is full, and offline. */
  createInvite(): Promise<{ code: string }>;
  /** Joins the pair an invite code belongs to. Fails offline. */
  joinPair(code: string): Promise<void>;
}

export interface PrepairEvents {
  matchEvent: { matchId: string; event: MatchEvent };
  assistantEvent: { sessionId: string; event: AssistantEvent };
  /** Something in the notes bundle changed on disk, by the app or another editor. */
  notesChanged: null;
  /** Standing, activity, account or pair changed (sync status is pushed on syncStatusChanged). */
  ladderChanged: LadderData;
  /** Connection, sign-in or pending upload state changed. */
  syncStatusChanged: SyncStatus;
  /** Synced attempts or an account switch changed drill completion for these subconcepts (null = all). */
  completionsChanged: { subconceptIds: string[] | null };
}

export type EventChannel = keyof PrepairEvents;

export interface PrepairApi extends PrepairInvoke {
  /** Subscribes to a main-process event. Returns the unsubscribe function. */
  on<E extends EventChannel>(channel: E, listener: (payload: PrepairEvents[E]) => void): () => void;
  /**
   * Writes a note before the page unloads. Synchronous, so it lands before the window closes;
   * use writeNote everywhere else.
   */
  saveNoteNow(path: string, content: string): void;
}

/** The synchronous channel behind saveNoteNow. */
export const SAVE_NOTE_NOW = "saveNoteNow";

export type IpcChannel = keyof PrepairInvoke;

/** Main-process implementation of every channel. Handlers may be sync or async. */
export type IpcHandlers = {
  [C in IpcChannel]: (
    ...args: Parameters<PrepairInvoke[C]>
  ) => Awaited<ReturnType<PrepairInvoke[C]>> | ReturnType<PrepairInvoke[C]>;
};
