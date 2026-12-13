import { contextBridge, type IpcRendererEvent, ipcRenderer } from "electron";
import type {
  EventChannel,
  IpcChannel,
  PrepairApi,
  PrepairEvents,
  PrepairInvoke,
} from "../shared/ipc";

function invoke<C extends IpcChannel>(
  channel: C,
  ...args: Parameters<PrepairInvoke[C]>
): ReturnType<PrepairInvoke[C]> {
  return ipcRenderer.invoke(channel, ...args) as ReturnType<PrepairInvoke[C]>;
}

const api = {
  getAppInfo: () => invoke("getAppInfo"),
  detectClaude: () => invoke("detectClaude"),
  startMatch: () => invoke("startMatch"),
  submitAnswer: (matchId, text) => invoke("submitAnswer", matchId, text),
  abortMatch: (matchId) => invoke("abortMatch", matchId),
  on<E extends EventChannel>(channel: E, listener: (payload: PrepairEvents[E]) => void) {
    // Payloads come from main and are trusted to match the contract.
    const handler = (_event: IpcRendererEvent, payload: PrepairEvents[E]) => listener(payload);
    ipcRenderer.on(channel, handler);
    return () => {
      ipcRenderer.off(channel, handler);
    };
  },
} satisfies PrepairApi;

contextBridge.exposeInMainWorld("prepair", api);
