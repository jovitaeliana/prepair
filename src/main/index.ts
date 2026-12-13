import { join } from "node:path";
import { app, BrowserWindow, shell } from "electron";
import { registerIpcHandlers } from "./ipc";
import { matchHandlers } from "./matches";

function createWindow(): void {
  const window = new BrowserWindow({
    // The renderer is laid out for 1280 by 800 and stays usable down to the minimum.
    width: 1280,
    height: 800,
    minWidth: 1100,
    minHeight: 680,
    // The renderer's ground colour, so no white flashes before the first paint.
    backgroundColor: "#f6f9fc",
    show: false,
    webPreferences: {
      preload: join(__dirname, "../preload/index.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  window.once("ready-to-show", () => window.show());

  // External links (LeetCode, Hello Interview) open in the default browser, never in the app.
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://")) void shell.openExternal(url);
    return { action: "deny" };
  });

  // electron-vite sets ELECTRON_RENDERER_URL to the Vite dev server during `electron-vite dev`.
  const devServerUrl = process.env.ELECTRON_RENDERER_URL;
  if (!app.isPackaged && devServerUrl) {
    void window.loadURL(devServerUrl);
  } else {
    void window.loadFile(join(__dirname, "../renderer/index.html"));
  }
}

registerIpcHandlers({
  getAppInfo: () => ({
    name: app.getName(),
    version: app.getVersion(),
    electronVersion: process.versions.electron,
  }),
  ...matchHandlers(),
});

void app.whenReady().then(() => {
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});
