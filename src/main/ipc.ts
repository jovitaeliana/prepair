import { ipcMain } from "electron";
import type { IpcChannel, IpcHandlers } from "../shared/ipc";

function register<C extends IpcChannel>(channel: C, handler: IpcHandlers[C]): void {
  ipcMain.handle(channel, (_event, ...args: unknown[]) =>
    // Arguments come from the renderer and are typed by the contract. Handlers that touch the
    // disk (notes.ts) check them again with zod.
    handler(...(args as Parameters<IpcHandlers[C]>)),
  );
}

/** Registers one ipcMain handler per channel. Call once before creating windows. */
export function registerIpcHandlers(handlers: IpcHandlers): void {
  for (const channel of Object.keys(handlers) as IpcChannel[]) {
    register(channel, handlers[channel]);
  }
}
