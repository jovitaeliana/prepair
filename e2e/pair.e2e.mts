// End-to-end test of pair sync: two built app instances, each with its own user data folder,
// against an isolated Convex backend (the open-source local backend binary, started here on free
// ports with a temporary database and removed afterwards; nothing touches the dev deployment).
// Player A connects through a TCP proxy the test can cut, to play offline.
// Accounts, invites and joins go through the typed IPC calls (their screens wait on the owner's
// pick of the mocks in design/mocks/pair); drills are marked by the real drill engine; what player
// B sees is read from B's window. Screenshots, the server's attempt rows and a result file go to
// artifacts/e2e-pair/<timestamp>/.
//
// Ways pair sync can fail, and the step that covers each:
// - A's attempt never reaches B, or only after a reload: "B sees A's drill live".
// - An attempt made offline is lost, is lost when the app quits before the network returns, or
//   arrives twice: "an offline attempt arrives exactly once".
// - A crash after the server stored a batch but before the cursor was saved uploads it again and
//   counts twice: "a crash mid-sync uploads nothing twice".
// - An invite works twice, works for its own creator, or lets a third player into a full pair:
//   "invites".
// - A player submits attempts as someone else, by naming another player, reusing another
//   player's attempt id, or with a made-up secret: "forged ownership".
// - A clock ahead of the server's puts attempts in the partner's future, or a clock behind it
//   changes which attempt earns RR: "clock differences".
// - The device secret reaches the renderer or the disk in plain text: "the secret stays in main".
//
// Runs under Node's test runner, like app.e2e.mts. Run with `bun run test:e2e:pair`, which
// builds first. Needs the network once, to download the backend binary into the Convex CLI's cache.
import assert from "node:assert/strict";
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server, type Socket, connect as tcpConnect } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { ConvexHttpClient } from "convex/browser";
import { makeFunctionReference } from "convex/server";
import { _electron, type ElectronApplication, type Page } from "playwright-core";
import { api } from "../convex/_generated/api.js";
import type { Answer, LadderSnapshot, PrepairApi } from "../src/shared/ipc";
import type { Attempt } from "../src/shared/ladder";
import type { PlayedAnswers } from "./answers";

declare global {
  interface Window {
    readonly prepair: PrepairApi;
  }
}

const root = join(import.meta.dirname, "..");
const artifactDir = join(
  root,
  "artifacts",
  "e2e-pair",
  new Date().toISOString().replace(/[:.]/g, "-"),
);
const work = mkdtempSync(join(tmpdir(), "prepair-e2e-pair-"));
const HASH_TRACKING = "dsa.arrays.hash-tracking";
const checks: { name: string; detail: string }[] = [];

function passed(name: string, detail: string): void {
  checks.push({ name, detail });
}

// ---------------------------------------------------------------------------------------------
// The isolated backend

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() =>
        typeof address === "object" && address ? resolve(address.port) : reject(new Error("port")),
      );
    });
  });

/** The backend release asset for this machine, as the Convex CLI names it. */
function backendAsset(): string {
  const arch = process.arch === "arm64" ? "aarch64" : "x86_64";
  if (process.platform === "darwin") return `convex-local-backend-${arch}-apple-darwin.zip`;
  if (process.platform === "win32") return "convex-local-backend-x86_64-pc-windows-msvc.zip";
  return `convex-local-backend-${arch}-unknown-linux-gnu.zip`;
}

/** The local backend binary, downloaded into the Convex CLI's cache the first time. */
async function backendBinary(): Promise<string> {
  const windows = process.platform === "win32";
  const cache = join(
    windows
      ? (process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"))
      : join(homedir(), ".cache"),
    "convex",
    "binaries",
  );
  const binary = (version: string) =>
    join(cache, version, windows ? "convex-local-backend.exe" : "convex-local-backend");
  let version: string | null = null;
  try {
    const response = await fetch("https://version.convex.dev/v1/local_backend_version");
    const body: unknown = await response.json();
    if (typeof body === "object" && body && "version" in body && typeof body.version === "string") {
      version = body.version;
    }
  } catch {
    // Offline: use the newest binary already downloaded.
  }
  if (!version) {
    const cached = existsSync(cache) ? readdirSync(cache).sort() : [];
    version = cached.findLast((v) => existsSync(binary(v))) ?? null;
    if (!version) throw new Error("No Convex local backend binary, and no network to fetch one");
  }
  if (existsSync(binary(version))) return binary(version);
  const url = `https://github.com/convex/convex-backend/releases/download/${version}/${backendAsset()}`;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Downloading ${url} failed: ${response.status}`);
  const zip = join(work, "backend.zip");
  writeFileSync(zip, Buffer.from(await response.arrayBuffer()));
  mkdirSync(join(cache, version), { recursive: true });
  // bsdtar reads zip files, and ships with macOS and Windows 10 and later.
  execFileSync("tar", ["-xf", zip, "-C", join(cache, version)]);
  if (!windows) chmodSync(binary(version), 0o755);
  return binary(version);
}

let backend: ChildProcess | null = null;
let backendUrl = "";
let adminEnv: Record<string, string> = {};
/**
 * The Convex CLI's environment: the local backend's URL and admin key, and never the dev
 * deployment (`bun run` loads .env.local, whose CONVEX_DEPLOYMENT the CLI would refuse beside them).
 */
const cliEnv = () => {
  const { CONVEX_DEPLOYMENT: _dev, ...rest } = process.env;
  return { ...rest, ...adminEnv };
};
/** A project folder outside the repo for the Convex CLI, which writes .env.local where it runs. */
const project = join(work, "project");

async function startBackend(): Promise<void> {
  const binary = await backendBinary();
  const [port, sitePort] = [await freePort(), await freePort()];
  const instanceName = "prepair-e2e";
  const instanceSecret = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex");
  const adminKey = execFileSync(binary, [
    "keygen",
    "admin-key",
    "--instance-name",
    instanceName,
    "--instance-secret",
    instanceSecret,
  ])
    .toString()
    .trim();
  const data = join(work, "backend");
  mkdirSync(data);
  backend = spawn(
    binary,
    [
      "--port",
      String(port),
      "--site-proxy-port",
      String(sitePort),
      "--instance-name",
      instanceName,
      "--instance-secret",
      instanceSecret,
      "--local-storage",
      join(data, "storage"),
      "--disable-beacon",
      join(data, "db.sqlite3"),
    ],
    { stdio: "ignore" },
  );
  backendUrl = `http://127.0.0.1:${port}`;
  for (let i = 0; ; i++) {
    const up = await fetch(`${backendUrl}/version`).then(
      (r) => r.ok,
      () => false,
    );
    if (up) break;
    if (i > 100) throw new Error("The local backend did not start");
    await new Promise((r) => setTimeout(r, 200));
  }
  adminEnv = { CONVEX_SELF_HOSTED_URL: backendUrl, CONVEX_SELF_HOSTED_ADMIN_KEY: adminKey };
  mkdirSync(project);
  // Junctions need no admin rights on Windows; elsewhere the type is ignored.
  symlinkSync(join(root, "convex"), join(project, "convex"), "junction");
  symlinkSync(join(root, "node_modules"), join(project, "node_modules"), "junction");
  copyFileSync(join(root, "package.json"), join(project, "package.json"));
  convexCli(["dev", "--once", "--codegen", "disable", "--typecheck", "disable"]);
}

/** Runs the Convex CLI in the project folder with Node, which needs no shell on any platform. */
function convexCli(args: string[]): string {
  const cli = join(root, "node_modules", "convex", "bin", "main.js");
  return execFileSync(process.execPath, [cli, ...args], {
    cwd: project,
    env: cliEnv(),
    stdio: ["ignore", "pipe", "pipe"],
  }).toString();
}

/** Every row of a table, read with the admin key. */
function table(name: string): Record<string, unknown>[] {
  const out = convexCli(["data", name, "--format", "jsonLines", "--limit", "10000"]);
  return out
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line));
}

// ---------------------------------------------------------------------------------------------
// A cuttable connection for player A

const proxyPort = await freePort();
let proxy: Server | null = null;
const proxied = new Set<Socket>();

function proxyUp(): Promise<void> {
  const target = Number(new URL(backendUrl).port);
  proxy = createServer((client) => {
    const upstream = tcpConnect(target, "127.0.0.1");
    for (const socket of [client, upstream]) {
      proxied.add(socket);
      socket.on("close", () => proxied.delete(socket));
      socket.on("error", () => {
        client.destroy();
        upstream.destroy();
      });
    }
    client.pipe(upstream).pipe(client);
  });
  return new Promise((resolve) => proxy?.listen(proxyPort, "127.0.0.1", resolve));
}

function proxyDown(): Promise<void> {
  for (const socket of proxied) socket.destroy();
  return new Promise((resolve) => (proxy ? proxy.close(() => resolve()) : resolve()));
}

// ---------------------------------------------------------------------------------------------
// The two players

interface Player {
  name: string;
  character: "crab" | "turtle";
  userData: string;
  url: () => string;
  app?: ElectronApplication;
  page?: Page;
}

const notesDir = join(work, "notes");
const A: Player = {
  name: "Ada",
  character: "crab",
  userData: join(work, "a"),
  url: () => `http://127.0.0.1:${proxyPort}`,
};
const B: Player = {
  name: "Bo",
  character: "turtle",
  userData: join(work, "b"),
  url: () => backendUrl,
};

/** Every app launched, so a failed test cannot leave one running. */
const launched = new Set<ElectronApplication>();

/** Launches a player's app with setup already done. */
async function launch(player: Player): Promise<Page> {
  const app = await _electron.launch({
    args: [root, `--user-data-dir=${player.userData}`, "--force-color-profile=srgb"],
    cwd: root,
    env: {
      ...process.env,
      PREPAIR_NOTES_DIR: join(notesDir, player.name),
      PREPAIR_CONVEX_URL: player.url(),
    },
  });
  launched.add(app);
  const page = await app.firstWindow();
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0]?.setContentSize(1280, 800),
  );
  await page.waitForLoadState("domcontentloaded");
  const profile = { name: player.name, character: player.character, setupComplete: true };
  const saved = await page.evaluate(() => localStorage.getItem("prepair.profile.v1"));
  if (!saved) {
    await page.evaluate(
      (p) => localStorage.setItem("prepair.profile.v1", JSON.stringify(p)),
      profile,
    );
    await page.reload();
  }
  await page.getByRole("heading", { level: 1, name: "Today" }).waitFor();
  player.app = app;
  player.page = page;
  return page;
}

function pageOf(player: Player): Page {
  if (!player.page) throw new Error(`${player.name} is not running`);
  return player.page;
}

async function quit(player: Player): Promise<void> {
  await player.app?.close();
  delete player.app;
  delete player.page;
}

const ladder = (player: Player) => pageOf(player).evaluate(() => window.prepair.getLadder());

/** Waits until the player's ladder snapshot passes the check. */
async function untilLadder(
  player: Player,
  check: (s: LadderSnapshot) => boolean,
  what: string,
  timeout = 60_000,
): Promise<LadderSnapshot> {
  const started = Date.now();
  for (;;) {
    const snapshot = await ladder(player);
    if (check(snapshot)) return snapshot;
    if (Date.now() - started > timeout) {
      throw new Error(`${player.name}: timed out waiting for ${what}: ${JSON.stringify(snapshot)}`);
    }
    await new Promise((r) => setTimeout(r, 250));
  }
}

let shot = 0;
async function capture(player: Player, name: string): Promise<void> {
  const page = pageOf(player);
  await page.waitForFunction(() => [...document.images].every((img) => img.complete));
  shot += 1;
  await page.screenshot({
    path: join(artifactDir, `${String(shot).padStart(2, "0")}-${player.name}-${name}.png`),
  });
}

async function nav(player: Player, screen: string): Promise<void> {
  const page = pageOf(player);
  await page
    .getByRole("navigation", { name: "Main" })
    .getByRole("button", { name: screen })
    .click();
  await page.getByRole("heading", { level: 1, name: screen }).waitFor();
}

// Right answers from the content file's recorded ones, as app.e2e.mts gets them.
const answers: PlayedAnswers = JSON.parse(
  execFileSync("bun", ["e2e/answers.ts", HASH_TRACKING], { cwd: root }).toString(),
)[HASH_TRACKING];

function right(ref: string): Answer {
  const found = answers[ref];
  if (!found) throw new Error(`No recorded answer for ${ref}`);
  return found.right;
}

/** Plays one drill through the drill engine, as the drill pane submits it. */
async function playDrill(player: Player, ref: string): Promise<void> {
  const [section, id] = ref.split("/");
  const result = await pageOf(player).evaluate(
    (request) => window.prepair.submitDrillAttempt(request),
    {
      subconceptId: HASH_TRACKING,
      ref: { section: section as "drills", id: id ?? "" },
      answer: right(ref),
      durationMs: 30_000,
    },
  );
  assert.equal(result.correct, true, `${ref} was marked right`);
  assert.equal(result.logged, true);
}

/** An attempt as a server row holds it. */
function attemptOf(value: unknown): Attempt {
  assert.ok(typeof value === "object" && value !== null && "kind" in value && "id" in value);
  return value as Attempt;
}

/** A player's attempt rows on the server. */
function serverAttemptsOf(playerName: string): Record<string, unknown>[] {
  const player = table("players").find((p) => p.name === playerName);
  assert.ok(player, `${playerName} has an account on the server`);
  return table("attempts").filter((a) => a.player === player._id);
}

const feedLines = (player: Player, text: string) =>
  pageOf(player).locator(".feed .list li", { hasText: text });

// ---------------------------------------------------------------------------------------------

before(async () => {
  mkdirSync(artifactDir, { recursive: true });
  await startBackend();
  await proxyUp();
  await Promise.all([launch(A), launch(B)]);
});

after(async () => {
  await Promise.all([...launched].map((app) => app.close().catch(() => undefined)));
  await proxyDown();
  backend?.kill();
  writeFileSync(
    join(artifactDir, "result.json"),
    `${JSON.stringify({ backend: backendUrl, checks }, null, 2)}\n`,
  );
  rmSync(work, { recursive: true, force: true });
});

let spareInvite = "";
let bRecovery = "";

test("a fresh launch is solo, with the player's own rank from the local log", async () => {
  const snapshot = await ladder(A);
  assert.deepEqual(snapshot.sync, { state: "solo" });
  assert.equal(snapshot.account, null);
  assert.equal(snapshot.pair, null);
  const dsa = snapshot.me.tracks.dsa;
  assert.equal(dsa.state === "ranked" && dsa.rank.rr, 0);
  passed("solo", "no account, no pair, Gold 1 at 0 RR from an empty log");
});

test("A makes an account and invites, B makes one and joins", async () => {
  const pageA = pageOf(A);
  const { recoveryCode } = await pageA.evaluate(
    (identity) => window.prepair.createAccount(identity),
    { name: A.name, character: A.character },
  );
  assert.match(recoveryCode, /^[A-Z2-9]{4}(-[A-Z2-9]{4}){4}$/);
  await assert.rejects(
    pageA.evaluate(() => window.prepair.createAccount({ name: "Again", character: "crab" })),
    /already has an account/,
  );
  const first = await pageA.evaluate(() => window.prepair.createInvite());
  const second = await pageA.evaluate(() => window.prepair.createInvite());
  assert.match(first.code, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert.notEqual(first.code, second.code);
  spareInvite = second.code;

  // Its own creator cannot use it.
  await assert.rejects(
    pageA.evaluate((code) => window.prepair.joinPair(code), first.code),
    /own-invite/,
  );

  const pageB = pageOf(B);
  bRecovery = (
    await pageB.evaluate((identity) => window.prepair.createAccount(identity), {
      name: B.name,
      character: B.character,
    })
  ).recoveryCode;
  // Typed the way a person might read it out.
  await pageB.evaluate(
    (code) => window.prepair.joinPair(code),
    first.code.toLowerCase().replace("-", " "),
  );
  const bSide = await untilLadder(B, (s) => s.pair !== null, "B's pair");
  const aSide = await untilLadder(A, (s) => s.pair !== null, "A's pair");
  assert.equal(bSide.pair?.partner.name, A.name);
  assert.equal(aSide.pair?.partner.name, B.name);
  assert.equal(aSide.pair?.code, first.code);
  passed("pairing", `A invited with ${first.code}; B joined typing it in lower case with a space`);
});

test("invites: single use, never for a third player", async () => {
  // A full pair hands out no more codes.
  await assert.rejects(
    pageOf(A).evaluate(() => window.prepair.createInvite()),
    /group-full/,
  );

  const http = new ConvexHttpClient(backendUrl);
  const secret = () => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex");
  const carol = secret();
  await http.mutation(api.accounts.create, {
    name: "Carol",
    character: "crab",
    secret: carol,
    recoveryCode: secret(),
  });
  const usedCode = (await ladder(A)).pair?.code ?? "";
  await assert.rejects(
    http.mutation(api.pairs.join, { secret: carol, code: usedCode }),
    /invite-used/,
  );
  // The second code A made before the pair filled is unused, but the pair is full.
  await assert.rejects(
    http.mutation(api.pairs.join, { secret: carol, code: spareInvite }),
    /group-full/,
  );
  await assert.rejects(
    http.mutation(api.pairs.join, { secret: carol, code: "ZZZZ-ZZZZ" }),
    /invite-not-found/,
  );
  passed(
    "invites",
    "used code, spare code into a full pair, own code and unknown code all refused",
  );
});

test("B sees A's drill live, with no reload", async () => {
  await nav(B, "Pair");
  await pageOf(B).locator(".versus").getByText(A.name).waitFor();
  await capture(B, "pair-before");
  const marker = await pageOf(B).evaluate(() => {
    (window as Window & { notReloaded?: true }).notReloaded = true;
    return true;
  });
  assert.ok(marker);

  await playDrill(A, "drills/first-repeat");
  const mine = await untilLadder(A, (s) => s.sync.state === "synced", "A synced");
  assert.equal(mine.me.tracks.dsa.state === "ranked" && mine.me.tracks.dsa.rank.rr, 2);

  await feedLines(B, `${A.name} solved a drill in Hash Tracking`)
    .first()
    .waitFor({ timeout: 30_000 });
  // The partner's side of the DSA row, and the sidebar's standing, show the new RR.
  await pageOf(B).locator(".versus .vrow").filter({ hasText: "DSA" }).getByText("2 RR").waitFor();
  await pageOf(B)
    .getByRole("navigation", { name: "Main" })
    .locator(".pr", { hasText: A.name })
    .getByText("2", { exact: true })
    .waitFor();
  assert.equal(
    await pageOf(B).evaluate(() => (window as Window & { notReloaded?: true }).notReloaded),
    true,
    "B's window was not reloaded",
  );
  // Notes are not synced: a real partner gets no sample notes in their name.
  assert.equal(await pageOf(B).locator(".notes-card").count(), 0);
  await capture(B, "pair-after-drill");
  await nav(B, "Today");
  await pageOf(B).locator(".partner-card").getByText("Gold 1, 2 RR", { exact: false }).waitFor();
  await capture(B, "today-after-drill");
  await nav(B, "Pair");
  passed("live", "A's drill reached B's Pair feed, versus row, sidebar and Today without a reload");
});

test("an offline attempt arrives exactly once", async () => {
  await proxyDown();
  await untilLadder(A, (s) => s.sync.state === "offline", "A offline");
  await playDrill(A, "drills/set-operations");
  let snapshot = await untilLadder(
    A,
    (s) => s.sync.state === "offline" && "pending" in s.sync && s.sync.pending === 1,
    "A's attempt pending",
  );
  // A's own rank moves at once, from the local log.
  assert.equal(snapshot.me.tracks.dsa.state === "ranked" && snapshot.me.tracks.dsa.rank.rr, 4);
  await nav(A, "Pair");
  await capture(A, "offline-pending");

  // A quits before the network returns; the attempt waits in the local log.
  await quit(A);
  await launch(A);
  snapshot = await untilLadder(
    A,
    (s) => "pending" in s.sync && s.sync.pending === 1,
    "A's attempt still pending after a restart",
  );
  assert.equal(snapshot.sync.state, "offline");
  // B has not seen it.
  assert.equal(await feedLines(B, `${A.name} solved a drill`).count(), 1);
  assert.equal(serverAttemptsOf(A.name).length, 1);

  await proxyUp();
  await untilLadder(A, (s) => s.sync.state === "synced", "A synced again", 90_000);
  await pageOf(B).locator(".versus .vrow").filter({ hasText: "DSA" }).getByText("4 RR").waitFor();
  assert.equal(await feedLines(B, `${A.name} solved a drill`).count(), 2);
  const rows = serverAttemptsOf(A.name);
  assert.equal(rows.length, 2);
  assert.equal(new Set(rows.map((r) => r.clientId)).size, 2);
  await capture(B, "pair-after-offline");
  passed(
    "offline",
    "played offline, restarted offline, reconnected: one upload, B's feed has it once",
  );
});

test("a crash mid-sync uploads nothing twice", async () => {
  // A crash after the server stored the attempts but before the cursor file was written leaves
  // the cursor behind the server. Roll it back to the start, as the worst such crash would.
  await quit(A);
  writeFileSync(join(A.userData, "sync.json"), JSON.stringify({ uploaded: 0 }));
  await launch(A);
  await untilLadder(A, (s) => s.sync.state === "synced", "A synced after the rollback");
  const rows = serverAttemptsOf(A.name);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((r) => r.seq).sort(), [1, 2]);
  await pageOf(B).waitForTimeout(1000);
  assert.equal(await feedLines(B, `${A.name} solved a drill`).count(), 2);
  writeFileSync(
    join(artifactDir, "server-attempts-ada.json"),
    `${JSON.stringify(rows, null, 2)}\n`,
  );
  passed(
    "crash",
    "cursor rolled back to 0 and relaunched: the server still has 2 attempts, seq 1 and 2",
  );
});

test("forged ownership", async () => {
  const http = new ConvexHttpClient(backendUrl);
  const secret = () => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex");
  const dan = secret();
  await http.mutation(api.accounts.create, {
    name: "Dan",
    character: "turtle",
    secret: dan,
    recoveryCode: secret(),
  });
  const [ada] = serverAttemptsOf(A.name);
  const stolen = attemptOf(ada?.attempt);

  // No call takes a player id: the validator refuses one.
  await assert.rejects(
    http.mutation(makeFunctionReference<"mutation">("attempts:submit"), {
      secret: dan,
      attempts: [{ ...stolen, player: ada?.player }],
    }),
    /player/,
  );
  // A made-up secret is no one.
  await assert.rejects(
    http.mutation(api.attempts.submit, { secret: secret(), attempts: [stolen] }),
    /unknown-player/,
  );
  // Reusing A's attempt id files it under Dan, and A's log is untouched.
  await http.mutation(api.attempts.submit, { secret: dan, attempts: [stolen] });
  assert.equal(serverAttemptsOf(A.name).length, 2);
  assert.equal(serverAttemptsOf("Dan").length, 1);
  await pageOf(B).locator(".versus .vrow").filter({ hasText: "DSA" }).getByText("4 RR").waitFor();
  // Malformed scores are refused whole.
  await assert.rejects(
    http.mutation(api.attempts.submit, {
      secret: dan,
      attempts: [
        {
          ...stolen,
          id: "bad",
          kind: "item",
          section: "drills",
          itemId: "x",
          got: 5,
          of: 1,
          correct: true,
          complete: true,
        },
      ],
    }),
    /bad-input/,
  );
  // The secret never reaches the renderer, and is not on disk in plain text.
  const account = readFileSync(join(A.userData, "account.json"), "utf8");
  assert.doesNotMatch(account, /"secret":"[0-9a-f]{64}"/);
  assert.doesNotMatch(JSON.stringify(await ladder(A)), /secret/i);
  passed(
    "forgery",
    "player id refused, unknown secret refused, reused attempt id filed under the sender, bad score refused, secret encrypted",
  );
});

test("clock differences", async () => {
  const http = new ConvexHttpClient(backendUrl);
  const secret = () => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex");
  const eve = secret();
  await http.mutation(api.accounts.create, {
    name: "Eve",
    character: "crab",
    secret: eve,
    recoveryCode: secret(),
  });
  const item = {
    subconceptId: HASH_TRACKING,
    contentVersion: "e2e",
    kind: "item" as const,
    section: "drills" as const,
    itemId: "first-repeat",
    got: 1,
    of: 1,
    correct: true,
    complete: true,
  };
  const now = Date.now();
  // A clock three hours fast, then a clock two days slow, answering the same drill right.
  await http.mutation(api.attempts.submit, {
    secret: eve,
    attempts: [{ ...item, id: "fast", at: now + 3 * 3_600_000 }],
  });
  await http.mutation(api.attempts.submit, {
    secret: eve,
    attempts: [{ ...item, id: "slow", at: now - 2 * 86_400_000 }],
  });
  const rows = serverAttemptsOf("Eve");
  const fast = rows.find((r) => r.clientId === "fast");
  const slow = rows.find((r) => r.clientId === "slow");
  assert.ok(Number(fast?.at) <= Date.now(), "a fast clock cannot date an attempt in the future");
  // RR follows upload order, not the clocks: the first upload earned the drill's RR.
  assert.equal(fast?.rr, 2);
  assert.equal(slow?.rr, 0);
  passed(
    "clocks",
    "a +3 h attempt is dated at arrival; a later upload dated -2 d does not take its RR",
  );
});

test("a recovery code moves an account to another machine", async () => {
  await playDrill(B, "drills/first-repeat");
  await untilLadder(B, (s) => s.sync.state === "synced", "B synced");
  await quit(B);
  const moved: Player = { ...B, userData: join(work, "b-moved") };
  await launch(moved);
  const identity = await pageOf(moved).evaluate(
    (code) => window.prepair.recoverAccount(code),
    bRecovery,
  );
  assert.deepEqual(identity, { name: B.name, character: B.character });
  // B's history comes back with the account, and the pair with it.
  const snapshot = await untilLadder(
    moved,
    (s) => s.sync.state === "synced" && s.pair?.partner.name === A.name,
    "the moved account paired and synced",
  );
  assert.equal(snapshot.me.tracks.dsa.state === "ranked" && snapshot.me.tracks.dsa.rank.rr, 2);
  assert.equal(snapshot.myActivity.length, 1);
  assert.equal(serverAttemptsOf(B.name).length, 1);
  await quit(moved);
  // The old machine's secret no longer works.
  await launch(B);
  await untilLadder(
    B,
    (s) => s.sync.state !== "solo" && /unknown-player/.test(s.sync.error ?? ""),
    "the old machine refused",
  );
  // An account the keychain cannot unlock shows as locked, never as solo, and cannot be
  // replaced by a new one; its recovery code still moves it here.
  await quit(B);
  const file = JSON.parse(readFileSync(join(B.userData, "account.json"), "utf8"));
  writeFileSync(
    join(B.userData, "account.json"),
    JSON.stringify({ ...file, secret: Buffer.from("not encrypted").toString("base64") }),
  );
  await launch(B);
  assert.equal((await ladder(B)).sync.state, "locked");
  await assert.rejects(
    pageOf(B).evaluate(() => window.prepair.createAccount({ name: "Bo", character: "turtle" })),
    /already has an account/,
  );
  await pageOf(B).evaluate((code) => window.prepair.recoverAccount(code), bRecovery);
  await untilLadder(B, (s) => s.sync.state === "synced", "B moved back");
  passed(
    "recovery",
    "a fresh machine took the account with its history and pair; the old one is refused; an account the keychain cannot unlock is locked, not solo",
  );
});
