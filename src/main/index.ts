import type { FSWatcher } from "node:fs";
import { join } from "node:path";
import { app, BrowserWindow, Menu, type MenuItemConstructorOptions, shell } from "electron";
import { aiHandlers } from "./ai";
import { drillHandlers } from "./drills";
import { registerIpcHandlers } from "./ipc";
import { openLadder } from "./ladder";
import { notesHandlers, notesRoot, openNotesBundle, watchNotes } from "./notes";
import { type NotesSync, openNotesSync } from "./notes-sync";
import { pageHandlers } from "./page";
import { openSync, type Sync } from "./sync";
import { startUpdates, updateMenuItems } from "./updates";

/**
 * Replaces Electron's default menu, which binds Cmd+R to reload: a reload would wipe a running
 * recall match. Developer tools, and sign-in and sign-out until the account screens exist, stay
 * in development only. Nothing here binds Cmd+T: the renderer owns it for the sidebar's new tab,
 * in text fields too.
 */
function appMenu(sync: Sync): Menu {
  const report = (action: void | Promise<void>) =>
    void Promise.resolve(action).catch((error: unknown) => console.error("Account menu:", error));
  const template: MenuItemConstructorOptions[] = [
    // The standard app menu, with "Check for Updates…" under About in the packaged app. Windows
    // has no Services or Hide.
    {
      label: app.name,
      submenu: [
        { role: "about" },
        ...updateMenuItems(),
        { type: "separator" },
        ...(process.platform === "darwin"
          ? ([
              { role: "services" },
              { type: "separator" },
              { role: "hide" },
              { role: "hideOthers" },
              { role: "unhide" },
              { type: "separator" },
            ] satisfies MenuItemConstructorOptions[])
          : []),
        { role: "quit" },
      ],
    },
    { role: "editMenu" },
    ...(app.isPackaged
      ? []
      : [
          {
            label: "Develop",
            submenu: [
              { role: "toggleDevTools" as const },
              { type: "separator" as const },
              { label: "Sign In", click: () => report(sync.handlers.signIn()) },
              { label: "Cancel Sign-In", click: () => report(sync.handlers.cancelSignIn()) },
              { label: "Sign Out", click: () => report(sync.handlers.signOut()) },
            ],
          },
        ]),
    { role: "windowMenu" },
  ];
  return Menu.buildFromTemplate(template);
}

function createWindow(notesSync: NotesSync): void {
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
  // Active session rule: pull latest notes on return, flush pending edits when leaving.
  window.on("focus", () => notesSync.onReturn());
  window.on("blur", () => void notesSync.flushNow());

  // External links (LeetCode, Hello Interview) open in the default browser, never in the app.
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://")) void shell.openExternal(url);
    return { action: "deny" };
  });
  // The app is one page: no link, in a note or a reply, may navigate its window away.
  window.webContents.on("will-navigate", (event) => event.preventDefault());

  // electron-vite sets ELECTRON_RENDERER_URL to the Vite dev server during `electron-vite dev`.
  const devServerUrl = process.env.ELECTRON_RENDERER_URL;
  if (!app.isPackaged && devServerUrl) {
    void window.loadURL(devServerUrl);
  } else {
    void window.loadFile(join(__dirname, "../renderer/index.html"));
  }
}

void app.whenReady().then(async () => {
  // Missing starter notes are generated in the background so the window opens immediately; notes
  // IPC calls wait for notes.ready, and the file watcher starts once seeding finishes.
  const root = notesRoot();
  const notes = await openNotesBundle(root);
  // The ladder log behind rank and sync; drill attempts and graded matches are added to it.
  const ladder = openLadder();
  const ai = aiHandlers(notes, ladder);
  const sync = await openSync(ladder);
  const notesSync = openNotesSync(notes, sync.session);
  registerIpcHandlers({
    getAppInfo: () => ({
      name: app.getName(),
      version: app.getVersion(),
      electronVersion: process.versions.electron,
    }),
    ...ai.handlers,
    ...notesHandlers(notes),
    ...notesSync.handlers,
    ...pageHandlers(),
    ...drillHandlers(ai.claude, ladder),
    ...sync.handlers,
  });
  Menu.setApplicationMenu(appMenu(sync));
  createWindow(notesSync);
  startUpdates();
  let watcher: FSWatcher | null = null;
  let quitting = false;
  app.on("before-quit", () => {
    void notesSync.flushNow();
  });
  app.on("will-quit", () => {
    quitting = true;
    watcher?.close();
    watcher = null;
    notesSync.close();
  });
  void notes.ready.then(
    () => {
      if (!quitting)
        watcher = watchNotes(root, notes, (paths) => notesSync.onExternalChange(paths));
    },
    (error: unknown) => console.error("Notes bundle generation failed:", error),
  );
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow(notesSync);
  });
});
