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

/** A local note that exceeds the 512 KiB sync cap; kept locally intact but not uploaded. */
export interface OversizedNote {
  path: string;
  bytes: number;
  limitBytes: number;
}

/**
 * Where notes sync stands on this machine. Exposed over IPC so a future UI can surface sync
 * state, size warnings, conflict copies, or a paused shared-machine folder without new queries.
 */
export type NotesSyncStatus =
  | { state: "signed-out" }
  | { state: "paused"; reason: "different-account" }
  | {
      state: "offline" | "syncing" | "synced";
      pending: number;
      oversized: OversizedNote[];
      conflicts: string[];
      error: string | null;
    };

/** The partner's latest written note, shown in the Pair screen's notes card. */
export interface PartnerLatestNote {
  path: string;
  title: string;
  subconceptId: string | null;
  words: number;
  updatedAt: number;
  body: string;
}

/** Narrowed notesChanged payload so unrelated tabs do not reload and unchanged trees do not re-walk. */
export interface NotesChangedEvent {
  /** Normalized POSIX paths that changed, or null if the whole bundle may have changed. */
  paths: string[] | null;
  /** True when files were created/deleted/renamed or remote word counts changed. */
  treeChanged: boolean;
}

/** Result of writing a note; `conflictPath` is set if a newer remote edit protected the canonical file. */
export interface WriteNoteResult {
  conflictPath: string | null;
}

/** A computer registered for the signed-in account. */
export interface SessionDevice {
  id: string;
  /** OS host name (trimmed of `.local`), shown as "active on Mac mini". */
  name: string;
}

/**
 * Explicit active-session state for the signed-in account.
 * - `solo`: signed out; no active-computer concept applies.
 * - `checking`: just connected while another computer was recorded active; waiting briefly to
 *   see if it is still alive before taking over automatically. Writes are blocked.
 * - `active`: this computer owns the session and may record attempts and write notes.
 * - `inactive`: another live computer owns the session; writes are blocked and the player may
 *   call `takeOverSession()` ("use this computer").
 * - `handing-off`: another computer requested takeover; input is blocked while pending attempts
 *   and notes flush to the server before releasing.
 * - `taking-over`: this computer requested takeover; waiting for the previous computer to flush
 *   and release (`waiting`), then pulling the latest attempts and notes (`syncing`) before
 *   becoming `active`.
 */
export type SessionStatus =
  | { state: "solo" }
  | { state: "checking"; otherDevice: SessionDevice }
  | { state: "active"; device: SessionDevice }
  | { state: "inactive"; device: SessionDevice; activeDevice: SessionDevice }
  | {
      state: "handing-off";
      device: SessionDevice;
      toDevice: SessionDevice;
      pendingAttempts: number;
      pendingNotes: number;
    }
  | {
      state: "taking-over";
      device: SessionDevice;
      fromDevice: SessionDevice;
      phase: "waiting" | "syncing";
    };

/** The ladder as main derives it (src/main/ladder.ts) and syncs it (src/main/sync.ts). */
export interface LadderSnapshot {
  /** The local player, folded from the local attempt log, so it shows offline and unpaired. */
  me: Standing;
  /** The local player's activity, newest first. */
  myActivity: ActivityItem[];
  /** The signed-in account, or null when signed out. Its name and character are the account's. */
  account: (PlayerIdentity & { email: string }) | null;
  /**
   * This computer's own name and character (userData/identity.json), used while signed out and to
   * seed a brand-new account at its first sign-in. Null until first-run setup saves one.
   */
  local: PlayerIdentity | null;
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
  /**
   * The player's LeetCode username: the account's when signed in (players.leetcode, live through
   * players.watchHead), else this computer's own (userData/leetcode.json). Null when none is set.
   */
  leetcode: string | null;
}

/**
 * What LeetCode said about a saved username, asked by main (src/main/leetcode.ts), never the
 * renderer. "unreachable": no answer in time, or one that could not be read.
 */
export type LeetcodeCheck =
  | { state: "found"; solved: { all: number; easy: number; medium: number; hard: number } }
  | { state: "not-found" }
  | { state: "unreachable" };

/** The Claude Code configuration folder prepair runs Claude Code with, on this computer. */
export interface ClaudeFolder {
  /** The chosen folder (passed as CLAUDE_CONFIG_DIR), or null for Claude Code's default. */
  configDir: string | null;
  /** Claude Code's default folder, shown when none is chosen. */
  defaultDir: string;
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
  /**
   * Replaces a note atomically, creating its folders. Only .md paths inside the bundle.
   * When `expectedBase` is given and a newer synced revision from another device already landed
   * on disk, the newer file is kept and the draft is saved to a sibling conflict copy instead.
   */
  writeNote(path: string, content: string, expectedBase?: string): Promise<WriteNoteResult>;
  /**
   * Creates <kebab-name>.md in a bundle folder ("" is the root) with minimal frontmatter.
   * An existing note of that name is kept as it is. Returns the note's path either way.
   */
  createNote(folder: string, name: string): Promise<{ path: string }>;
  /** Current notes sync status (including oversized warnings, conflict copies and shared-machine pause). */
  getNotesSyncStatus(): Promise<NotesSyncStatus>;
  /** The partner's synced notes as a read-only tree, or null when signed out or unpaired. */
  listPartnerNotes(): Promise<NoteTree | null>;
  /** Reads one synced note of the partner, or null when signed out, unpaired or missing. */
  readPartnerNote(path: string): Promise<string | null>;
  /**
   * Turns the live partner-latest-note subscription on or off (refcounted by active views).
   * Returns the latest known partner note, or null.
   */
  watchPartnerLatest(active: boolean): Promise<PartnerLatestNote | null>;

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
  /** Current active-session state for this computer. */
  getSessionStatus(): Promise<SessionStatus>;
  /** Requests graceful handoff to make this computer the active session ("use this computer"). */
  takeOverSession(): Promise<void>;

  /**
   * Saves the LeetCode username where name and character are kept ("" clears it), then asks
   * LeetCode whether the user exists. The username is saved whatever LeetCode answers. Fails like
   * updateAccount (inactive, offline) and with "bad-input" for a malformed name.
   */
  setLeetcode(username: string): Promise<LeetcodeCheck | null>;
  /** The Claude Code folder setting of this computer. */
  getClaudeFolder(): Promise<ClaudeFolder>;
  /**
   * Opens the native folder picker and uses the chosen folder for the next Claude Code session.
   * Returns the setting, unchanged when cancelled. Fails with "not-found" for a missing folder.
   */
  chooseClaudeFolder(): Promise<ClaudeFolder>;
  /** Goes back to Claude Code's default folder. */
  resetClaudeFolder(): Promise<ClaudeFolder>;
}

export interface PrepairEvents {
  matchEvent: { matchId: string; event: MatchEvent };
  assistantEvent: { sessionId: string; event: AssistantEvent };
  /** Something in the notes bundle changed on disk, by sync or another editor. */
  notesChanged: NotesChangedEvent;
  /** Notes sync status, oversized warnings or conflict copies changed. */
  notesSyncStatusChanged: NotesSyncStatus;
  /** The partner's latest written note changed (pushed only while watched). */
  partnerLatestChanged: PartnerLatestNote | null;
  /** Standing, activity, account or pair changed (sync status is pushed on syncStatusChanged). */
  ladderChanged: LadderData;
  /** Connection, sign-in or pending upload state changed. */
  syncStatusChanged: SyncStatus;
  /** Active-computer session state changed (solo, checking, active, inactive, handing-off, taking-over). */
  sessionStatusChanged: SessionStatus;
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
