// The typed contract between the renderer and the Electron main process.
// Each key of PrepairInvoke is also its IPC channel name, handled with ipcMain.handle.
// Each key of PrepairEvents is a channel main pushes to the renderer with webContents.send.
// Preload exposes an object that satisfies PrepairApi as window.prepair,
// and main registers one handler per invoke key through IpcHandlers.
import type { ClaudeStatus, MatchEvent } from "../ai-host/types";

export type { ClaudeStatus, MatchEvent } from "../ai-host/types";

export interface AppInfo {
  name: string;
  version: string;
  electronVersion: string;
}

export interface PrepairInvoke {
  getAppInfo(): Promise<AppInfo>;
  detectClaude(): Promise<ClaudeStatus>;
  /** Starts a recall match on the spike's fixed subconcept. Fails unless claude is ready. */
  startMatch(): Promise<{ matchId: string; subconceptName: string }>;
  submitAnswer(matchId: string, text: string): Promise<void>;
  abortMatch(matchId: string): Promise<void>;
}

export interface PrepairEvents {
  matchEvent: { matchId: string; event: MatchEvent };
}

export type EventChannel = keyof PrepairEvents;

export interface PrepairApi extends PrepairInvoke {
  /** Subscribes to a main-process event. Returns the unsubscribe function. */
  on<E extends EventChannel>(channel: E, listener: (payload: PrepairEvents[E]) => void): () => void;
}

export type IpcChannel = keyof PrepairInvoke;

/** Main-process implementation of every channel. Handlers may be sync or async. */
export type IpcHandlers = {
  [C in IpcChannel]: (
    ...args: Parameters<PrepairInvoke[C]>
  ) => Awaited<ReturnType<PrepairInvoke[C]>> | ReturnType<PrepairInvoke[C]>;
};
