/// <reference types="vite/client" />
/// <reference types="electron-vite/node" />
// Updates for the packaged app, the same on both platforms: a check shortly after launch and every
// few hours, a background download, then a native Restart or Later dialog; Later installs on quit.
// Background failures are only logged, to <userData>/update.log.
//
// Windows uses electron-updater: the NSIS installer is unsigned, and electron-updater checks an
// update's signature only when a publisher name is configured.
//
// macOS cannot: prepair is ad-hoc signed, and Squirrel.Mac, which electron-updater installs
// through, requires the new bundle to satisfy the running app's designated requirement, which for
// an ad-hoc signature is its exact code hash. Instead the app reads latest.json from the newest
// GitHub release, downloads the zip it names, checks its size and SHA-512, unpacks it into the
// user data folder and checks the bundle. Once the app quits, update-install.sh swaps the bundle
// and, after "Restart", relaunches it. A file the app downloads itself carries no quarantine flag,
// so the new version opens without a Gatekeeper prompt. Any failure leaves the installed app as
// it was.
//
// A downloaded update also shows as a row at the foot of the sidebar (getUpdateStatus,
// updateStatusChanged), whose button does what the dialog's Restart or Download does
// (installUpdate). It stays after Later, until the app restarts.
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { constants, createReadStream, createWriteStream } from "node:fs";
import { access, appendFile, mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { app, BrowserWindow, dialog, type MenuItemConstructorOptions, net, shell } from "electron";
import { autoUpdater } from "electron-updater";
import { z } from "zod";
import type { IpcHandlers, UpdateStatus } from "../shared/ipc";
import installScript from "./update-install.sh?raw";

declare global {
  interface ImportMetaEnv {
    readonly MAIN_VITE_UPDATE_FEED?: string;
  }
}

/** The public releases-only repo. */
const RELEASES = "https://github.com/wongkang01/prepair-releases/releases";
/** Where the app looks for updates; tests build with MAIN_VITE_UPDATE_FEED set to a local server. */
const FEED = import.meta.env.MAIN_VITE_UPDATE_FEED ?? `${RELEASES}/latest/download/latest.json`;
const DOWNLOAD_PAGE = `${RELEASES}/latest`;
const FIRST_CHECK_MS = 10_000;
const CHECK_EVERY_MS = 4 * 60 * 60 * 1000;

/** latest.json, written next to the zip by scripts/release/manifest.ts. */
const ManifestSchema = z.object({
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
  zip: z.string().regex(/^[\w.-]+\.zip$/),
  sha512: z.string().regex(/^[0-9a-f]{128}$/),
  size: z.number().int().positive(),
});
type Manifest = z.infer<typeof ManifestSchema>;

const run = promisify(execFile);

/**
 * Deletes a folder that may hold an app bundle. Node's fs.rm in Electron's main process treats
 * app.asar as a folder and fails with ENOTEMPTY, so this uses rm.
 */
async function removeTree(path: string): Promise<void> {
  await run("rm", ["-rf", path]);
}

/** Never in development or under tests (PREPAIR_NO_UPDATES), so neither checks nor prompts. */
const enabled = (): boolean =>
  app.isPackaged &&
  !process.env.PREPAIR_NO_UPDATES &&
  (process.platform === "darwin" || process.platform === "win32");
const logPath = (): string => join(app.getPath("userData"), "update.log");
const updatesDir = (): string => join(app.getPath("userData"), "updates");
/** The running app bundle, from .../prepair.app/Contents/MacOS/prepair. */
const bundlePath = (): string => resolve(app.getPath("exe"), "../../..");

/** macOS: an update unpacked and checked, waiting for the app to quit. */
let staged: { version: string; bundle: string } | null = null;
/** Windows: the version electron-updater has downloaded, waiting for the app to quit. */
let downloaded: string | null = null;
let checking = false;
let relaunch = false;
/** True once the row's button has begun an install, so a second click does nothing. */
let installing = false;
/** What the sidebar's update button shows. */
let status: UpdateStatus = null;
/** Versions already offered by a background check this session: each is offered once. */
const offered = new Set<string>();

function log(line: string): void {
  const text = `${new Date().toISOString()} ${line}\n`;
  void appendFile(logPath(), text).catch(() => {});
}

function setStatus(next: UpdateStatus): void {
  if (JSON.stringify(next) === JSON.stringify(status)) return;
  status = next;
  for (const window of BrowserWindow.getAllWindows()) {
    window.webContents.send("updateStatusChanged", next);
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Compares dotted versions: true when `a` is later than `b`. */
function isNewer(a: string, b: string): boolean {
  const [x, y] = [a, b].map((v) => v.split(".").map(Number));
  for (let i = 0; i < 3; i++) {
    const diff = (x?.[i] ?? 0) - (y?.[i] ?? 0);
    if (diff !== 0) return diff > 0;
  }
  return false;
}

async function fetchManifest(): Promise<Manifest> {
  const response = await net.fetch(FEED, {
    cache: "no-store",
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`latest.json: HTTP ${response.status}`);
  return ManifestSchema.parse(await response.json());
}

/** The app can replace its own bundle: not translocated, not on a read-only disk image. */
async function canReplaceBundle(): Promise<boolean> {
  const bundle = bundlePath();
  if (!bundle.endsWith(".app") || bundle.includes("/AppTranslocation/")) return false;
  try {
    await access(dirname(bundle), constants.W_OK);
    await access(bundle, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

async function plistValue(bundle: string, key: string): Promise<string> {
  const plist = join(bundle, "Contents", "Info.plist");
  const { stdout } = await run("plutil", ["-extract", key, "raw", "-o", "-", plist]);
  return stdout.trim();
}

async function sha512(path: string): Promise<string> {
  const hash = createHash("sha512");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

/** Downloads, verifies and unpacks the update; returns the unpacked bundle. */
async function stage(manifest: Manifest): Promise<string> {
  const dir = updatesDir();
  await removeTree(dir);
  await mkdir(dir, { recursive: true });
  const zip = join(dir, manifest.zip);
  const part = `${zip}.part`;
  // The zip sits next to latest.json: GitHub redirects releases/latest/download/<file> to the
  // newest release's file.
  const response = await net.fetch(new URL(manifest.zip, FEED).href, {
    signal: AbortSignal.timeout(30 * 60_000),
  });
  if (!response.ok || !response.body) throw new Error(`${manifest.zip}: HTTP ${response.status}`);
  await pipeline(Readable.fromWeb(response.body), createWriteStream(part));
  log(`downloaded ${manifest.zip}`);
  const { size } = await stat(part);
  if (size !== manifest.size)
    throw new Error(`${manifest.zip}: ${size} bytes, expected ${manifest.size}`);
  if ((await sha512(part)) !== manifest.sha512)
    throw new Error(`${manifest.zip}: checksum mismatch`);
  await rename(part, zip);

  const unpacked = join(dir, "unpacked");
  await run("ditto", ["-x", "-k", zip, unpacked]);
  log(`unpacked ${manifest.zip}`);
  await rm(zip);
  const name = (await readdir(unpacked)).find((entry) => entry.endsWith(".app"));
  if (!name) throw new Error(`${manifest.zip} holds no app`);
  const bundle = join(unpacked, name);
  const [id, ownId, version] = await Promise.all([
    plistValue(bundle, "CFBundleIdentifier"),
    plistValue(bundlePath(), "CFBundleIdentifier"),
    plistValue(bundle, "CFBundleShortVersionString"),
  ]);
  if (id !== ownId) throw new Error(`update is ${id}, not ${ownId}`);
  if (version !== manifest.version)
    throw new Error(`update is ${version}, not ${manifest.version}`);
  await run("codesign", ["--verify", "--deep", "--strict", bundle]);
  return bundle;
}

/** Offers to restart into `version`; `restart` installs it and quits. */
async function offerRestart(version: string, restart: () => void): Promise<void> {
  const { response } = await dialog.showMessageBox({
    type: "info",
    message: `prepair ${version} is ready`,
    detail: "Restart now to update, or prepair updates when you quit.",
    buttons: ["Restart", "Later"],
    defaultId: 0,
    cancelId: 1,
  });
  log(`offered ${version}: ${response === 0 ? "restart" : "later"}`);
  if (response === 0) restart();
}

function restartMac(): void {
  relaunch = true;
  app.quit();
}

function restartWindows(): void {
  // Silent install, then start the new version.
  autoUpdater.quitAndInstall(true, true);
}

async function offerDownload(version: string): Promise<void> {
  const { response } = await dialog.showMessageBox({
    type: "info",
    message: `prepair ${version} is available`,
    detail:
      "prepair can only update itself from the Applications folder. Download the new version, then drag prepair into Applications.",
    buttons: ["Download", "Later"],
    defaultId: 0,
    cancelId: 1,
  });
  log(`offered the download page for ${version}: ${response === 0 ? "download" : "later"}`);
  if (response === 0) await shell.openExternal(DOWNLOAD_PAGE);
}

function upToDate(): Promise<unknown> {
  return dialog.showMessageBox({
    type: "info",
    message: "prepair is up to date",
    detail: `Version ${app.getVersion()}`,
  });
}

async function checkMac(manual: boolean): Promise<void> {
  const latest = await fetchManifest();
  const { version } = latest;
  if (!isNewer(version, app.getVersion())) {
    log(`up to date: ${app.getVersion()}, latest ${version}`);
    if (manual) await upToDate();
    return;
  }
  const offer = manual || !offered.has(version);
  offered.add(version);
  if (!(await canReplaceBundle())) {
    log(`${version} available, but ${bundlePath()} cannot be replaced`);
    setStatus({ state: "download", version });
    if (offer) await offerDownload(version);
    return;
  }
  if (staged?.version !== version) {
    // A newer version replaces the one staged, which stage() deletes.
    staged = null;
    setStatus(null);
    log(`downloading ${version}`);
    const bundle = await stage(latest).catch(async (error: unknown) => {
      // A partial or rejected download is not kept.
      await removeTree(updatesDir()).catch(() => {});
      throw error;
    });
    staged = { version, bundle };
    log(`staged ${version} at ${staged.bundle}`);
  }
  setStatus({ state: "ready", version });
  if (offer) await offerRestart(version, restartMac);
}

/** electron-updater downloads in the background and offers the restart on update-downloaded. */
async function checkWindows(manual: boolean): Promise<void> {
  if (downloaded) {
    if (manual) await offerRestart(downloaded, restartWindows);
    return;
  }
  const result = await autoUpdater.checkForUpdates();
  if (!result?.isUpdateAvailable) {
    if (manual) await upToDate();
    return;
  }
  if (manual) {
    await dialog.showMessageBox({
      type: "info",
      message: `Downloading prepair ${result.updateInfo.version}`,
      detail: "prepair asks to restart once it is ready.",
    });
  }
}

function startWindows(): void {
  autoUpdater.logger = {
    info: (message: unknown) => log(String(message)),
    warn: (message: unknown) => log(String(message)),
    error: (message: unknown) => log(String(message)),
  };
  autoUpdater.on("error", (error) => log(`update failed: ${errorText(error)}`));
  autoUpdater.on("update-downloaded", ({ version }) => {
    downloaded = version;
    setStatus({ state: "ready", version });
    if (offered.has(version)) return;
    offered.add(version);
    void offerRestart(version, restartWindows);
  });
}

/** One check. A background check (`manual` false) never shows an error. */
async function check(manual: boolean): Promise<void> {
  if (checking) return;
  checking = true;
  try {
    await (process.platform === "darwin" ? checkMac(manual) : checkWindows(manual));
  } catch (error) {
    log(`update check failed: ${errorText(error)}`);
    if (manual) {
      await dialog.showMessageBox({
        type: "warning",
        message: "Could not check for updates",
        detail: "Check your connection and try again later.",
      });
    }
  } finally {
    checking = false;
  }
}

/** Hands a staged update to update-install.sh, which waits for this process to exit. */
function installOnQuit(): void {
  if (!staged) return;
  const command = relaunch ? [process.execPath, ...process.argv.slice(1)] : [];
  try {
    const child = spawn(
      "/bin/sh",
      [
        "-c",
        installScript,
        "update-install",
        String(process.pid),
        bundlePath(),
        staged.bundle,
        logPath(),
        ...command,
      ],
      { detached: true, stdio: "ignore" },
    );
    child.unref();
    log(`installing ${staged.version} after quit${relaunch ? ", then relaunching" : ""}`);
  } catch (error) {
    log(`could not start the installer: ${errorText(error)}`);
  }
  staged = null;
}

/** Removes what an earlier session or an interrupted install left behind. */
async function cleanUp(): Promise<void> {
  // The names update-install.sh gives the bundles it moves around.
  const bundle = bundlePath();
  const aside = (suffix: string) =>
    join(dirname(bundle), `.${basename(bundle, ".app")}-${suffix}.app`);
  await Promise.all(
    [updatesDir(), aside("new"), aside("old")].map((path) => removeTree(path).catch(() => {})),
  );
  const size = await stat(logPath()).then(
    (s) => s.size,
    () => 0,
  );
  if (size > 512 * 1024) await rm(logPath(), { force: true });
}

/**
 * The update button's handlers. `busy` says why a restart would interrupt something (a recall match
 * or a ranked game), or null.
 */
export function updateHandlers(
  busy: () => string | null,
): Pick<IpcHandlers, "getUpdateStatus" | "installUpdate"> {
  return {
    getUpdateStatus: () => status,
    async installUpdate() {
      if (!status || installing) return;
      const why = busy();
      if (why) throw new Error(why);
      if (status.state === "download") {
        log(`opened the download page for ${status.version} from the sidebar`);
        await shell.openExternal(DOWNLOAD_PAGE);
        return;
      }
      if (process.platform === "win32") {
        installing = true;
        log(`restarting into ${status.version} from the sidebar`);
        restartWindows();
        return;
      }
      // The staged bundle may have gone (cleaned up, or removed by hand): drop it, and a later
      // check downloads it again.
      const found =
        staged &&
        (await access(staged.bundle).then(
          () => true,
          () => false,
        ));
      if (!found) {
        log(`the staged ${status.version} has gone; dropped it`);
        staged = null;
        setStatus(null);
        return;
      }
      installing = true;
      log(`restarting into ${status.version} from the sidebar`);
      restartMac();
    },
  };
}

/** The app menu's update item; empty when updates are off. */
export function updateMenuItems(): MenuItemConstructorOptions[] {
  return enabled() ? [{ label: "Check for Updates…", click: () => void check(true) }] : [];
}

/** Checks shortly after launch and every few hours, and installs a downloaded update on quit. */
export function startUpdates(): void {
  if (!enabled()) return;
  const schedule = () => {
    log(`started ${app.getVersion()} at ${app.getPath("exe")}`);
    setTimeout(() => void check(false), FIRST_CHECK_MS);
    setInterval(() => void check(false), CHECK_EVERY_MS).unref();
  };
  if (process.platform === "win32") {
    startWindows();
    schedule();
    return;
  }
  app.on("will-quit", installOnQuit);
  void cleanUp().then(schedule);
}
