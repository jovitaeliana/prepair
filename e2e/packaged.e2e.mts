// Checks the packaged app as a player gets it, on a fresh profile and notes folder in temp
// directories, with update checks off (PREPAIR_NO_UPDATES); the test reaches its window over the
// DevTools port. Screenshots and result.json go to artifacts/packaged/<timestamp>/.
// - macOS: release/mac-universal/prepair.app, built by `bun run test:packaged`. It is opened with
//   `open`, through Launch Services as Finder opens it, so it gets launchd's environment and no
//   shell PATH. Each slice of the universal app runs in turn (x86_64 under Rosetta).
// - Windows: release/win-unpacked/prepair.exe, built by `bun run test:packaged:win`, started
//   directly. Written for CI and not yet run on a Windows machine.
//
// Ways the packaged app can fail, and the check that covers each:
// - A file main needs is missing from the bundle (a package left out by electron-builder.yml, a
//   chunk): no window, or a bridge call throws.
// - The renderer fails to load from the asar or under its CSP: no heading in the window.
// - Pyodide or the drill worker cannot load from the asar, or the harness is missing: the code
//   drill is not marked.
// - The Pyodide snapshot cannot be cached in userData: no pyodide-cache folder.
// - `claude` is not found without the shell's PATH, or fails under launchd's environment:
//   detectClaude is not ready. PREPAIR_CHECK_CLAUDE=installed (macOS CI: installed, signed out)
//   also accepts logged_out; PREPAIR_CHECK_CLAUDE=missing (Windows CI: not installed) expects a
//   clean "missing".
// - The notes folder is not created or seeded (content chunks missing): no index.md.
// - The update check runs under test: update.log exists.
// - The universal merge broke the Intel slice: the x86_64 pass fails.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { type Browser, chromium, type Page } from "playwright-core";
import type { ClaudeStatus, PrepairApi } from "../src/shared/ipc";

declare global {
  interface Window {
    readonly prepair: PrepairApi;
  }
}

const root = join(import.meta.dirname, "..");
const windows = process.platform === "win32";
const bundle = join(root, "release", "mac-universal", "prepair.app");
const executable = windows
  ? join(root, "release", "win-unpacked", "prepair.exe")
  : join(bundle, "Contents", "MacOS", "prepair");
const artifactDir = join(
  root,
  "artifacts",
  "packaged",
  new Date().toISOString().replace(/[:.]/g, "-"),
);
const subconceptId = "dsa.values-and-control-flow.loops-and-accumulators";
const claudeStates: ClaudeStatus["state"][] =
  process.env.PREPAIR_CHECK_CLAUDE === "installed"
    ? ["ready", "logged_out"]
    : process.env.PREPAIR_CHECK_CLAUDE === "missing"
      ? ["missing"]
      : ["ready"];

interface SliceResult {
  arch: string;
  translated: boolean;
  version: string;
  claude: ClaudeStatus;
  drill: { item: string; firstScore: string; secondScore: string; correct: boolean };
  notes: string[];
  pyodideCache: boolean;
  updateLog: boolean;
  seconds: number;
}
const results: SliceResult[] = [];

async function until<T>(what: string, poll: () => T | undefined, timeout = 60_000): Promise<T> {
  const end = Date.now() + timeout;
  for (;;) {
    const value = poll();
    if (value !== undefined) return value;
    if (Date.now() > end) assert.fail(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

function running(): boolean {
  try {
    execFileSync("pgrep", ["-f", executable]);
    return true;
  } catch {
    return false;
  }
}

/** Starts the app and returns how to stop it: through Launch Services on macOS. */
function start(arch: string, userData: string, notesDir: string): () => Promise<void> {
  const args = [`--user-data-dir=${userData}`, "--remote-debugging-port=0"];
  if (windows) {
    const child = spawn(executable, args, {
      env: { ...process.env, PREPAIR_NO_UPDATES: "1", PREPAIR_NOTES_DIR: notesDir },
      stdio: "ignore",
    });
    return async () => {
      // The app's helper processes go with it (/T).
      execFileSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
      await until(
        "the app to exit",
        () => (child.exitCode !== null || child.signalCode ? true : undefined),
        20_000,
      );
    };
  }
  execFileSync("open", [
    "-n",
    "--arch",
    arch,
    "--env",
    "PREPAIR_NO_UPDATES=1",
    "--env",
    `PREPAIR_NOTES_DIR=${notesDir}`,
    "--stdout",
    join(artifactDir, `${arch}-stdout.log`),
    "--stderr",
    join(artifactDir, `${arch}-stderr.log`),
    bundle,
    "--args",
    ...args,
  ]);
  return async () => {
    if (running()) execFileSync("pkill", ["-TERM", "-f", executable]);
    await until("the app to exit", () => (running() ? undefined : true), 20_000);
  };
}

/** Attaches to the app's window through the DevTools port Chromium writes to the profile. */
async function attach(userData: string): Promise<{ browser: Browser; page: Page }> {
  const portFile = join(userData, "DevToolsActivePort");
  const port = await until("the DevTools port", () =>
    existsSync(portFile)
      ? readFileSync(portFile, "utf8").split("\n")[0]?.trim() || undefined
      : undefined,
  );
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  const context = browser.contexts()[0];
  assert.ok(context, "the app has a browser context");
  const page = context.pages()[0] ?? (await context.waitForEvent("page"));
  return { browser, page };
}

for (const arch of windows ? ["x64"] : ["arm64", "x86_64"]) {
  test(`the ${arch} app opens as a player opens it and works`, async () => {
    mkdirSync(artifactDir, { recursive: true });
    const started = Date.now();
    const userData = mkdtempSync(join(tmpdir(), "prepair-packaged-"));
    const notesParent = mkdtempSync(join(tmpdir(), "prepair-packaged-notes-"));
    const notesDir = join(notesParent, "prepair");
    const stop = start(arch, userData, notesDir);
    const { browser, page } = await attach(userData);
    try {
      await page.waitForSelector("h1", { timeout: 60_000 });
      await page.screenshot({ path: join(artifactDir, `${arch}-1-window.png`) });

      // Rosetta marks a translated process with P_TRANSLATED in its flags.
      let translated = false;
      if (!windows) {
        const pid = execFileSync("pgrep", ["-f", executable], { encoding: "utf8" }).trim();
        const flags = execFileSync("ps", ["-o", "flags=", "-p", pid], { encoding: "utf8" });
        translated = (Number.parseInt(flags.trim(), 16) & 0x20000) !== 0;
        assert.equal(translated, arch === "x86_64", `main process flags ${flags.trim()}`);
      }
      const { version } = await page.evaluate(() => window.prepair.getAppInfo());

      const claude = await page.evaluate(() => window.prepair.detectClaude());
      assert.ok(claudeStates.includes(claude.state), `Claude Code: ${JSON.stringify(claude)}`);

      // A code drill, marked by Pyodide in a worker: the starter first, then the reference
      // solution the first result reveals.
      const drill = await page.evaluate(async (id) => {
        const { items } = await window.prepair.getDrills(id);
        const item = items.find((view) => view.kind === "code");
        if (item?.kind !== "code") throw new Error(`${id} has no code item`);
        const submit = (program: typeof item.starter) =>
          window.prepair.submitDrillAttempt({
            subconceptId: id,
            ref: item.ref,
            answer: { kind: "code", program },
            durationMs: 1000,
          });
        const first = await submit(item.starter);
        if (first.reveal.kind !== "code") throw new Error("no reference solution revealed");
        const second = await submit(first.reveal.reference);
        return {
          item: item.title,
          firstScore: `${first.score.got}/${first.score.of}`,
          secondScore: `${second.score.got}/${second.score.of}`,
          correct: second.correct && second.complete,
        };
      }, subconceptId);
      assert.ok(drill.correct, `the reference solution is marked right: ${JSON.stringify(drill)}`);

      // listNotes waits for the notes folder to be generated.
      const tree = await page.evaluate(() => window.prepair.listNotes());
      const notes = tree.children.map((entry) => entry.name);
      assert.ok(existsSync(join(notesDir, "index.md")), "the notes folder has its index");
      await page.screenshot({ path: join(artifactDir, `${arch}-2-after-drill.png`) });

      const pyodideCache = existsSync(join(userData, "pyodide-cache"));
      assert.ok(pyodideCache, "the Pyodide snapshot is cached in userData");
      const updateLog = existsSync(join(userData, "update.log"));
      assert.equal(updateLog, false, "no update check under test");

      results.push({
        arch,
        translated,
        version,
        claude,
        drill,
        notes,
        pyodideCache,
        updateLog,
        seconds: (Date.now() - started) / 1000,
      });
    } finally {
      await browser.close();
      await stop();
      writeFileSync(
        join(artifactDir, "result.json"),
        `${JSON.stringify({ bundle, results }, null, 2)}\n`,
      );
      rmSync(userData, { recursive: true, force: true });
      rmSync(notesParent, { recursive: true, force: true });
    }
  });
}
