// End-to-end test of sign-in and pair sync: built app instances, each with its own user data
// folder, against an isolated Convex backend (the open-source local backend binary, started here
// on free ports with a temporary database and removed afterwards; nothing touches the dev
// deployment) and the WorkOS emulator (@workos/emulate, in this process), which stands in for
// WorkOS AuthKit. Player A connects to Convex through a TCP proxy the test can cut, to play
// offline.
// Each window signs in the way a player does, through its main process: the test replaces
// shell.openExternal in that process with a browser stand-in that asks the emulator to sign in a
// seeded player (login_hint) and follows the redirect into the app's loopback listener. Invites
// and joins go through the typed IPC calls (their screens wait on the owner's pick of the mocks in
// design/mocks/sign-in); drills are marked by the real drill engine; what player B sees is read
// from B's window. Players with no window get their access tokens from the emulator directly.
// Screenshots, the server's attempt rows and a result file go to artifacts/e2e-pair/<timestamp>/.
//
// Ways sign-in and pair sync can fail, and the step that covers each:
// - A sign-in cannot be cancelled, never times out, or accepts a callback it did not start
//   (another `state`): "sign-in failure modes".
// - Solo play is lost at the first sign-in, or uploaded twice: "A and B sign in and pair".
// - A's attempt never reaches B, or only after a reload: "B sees A's drill live".
// - An attempt made offline is lost, is lost when the app quits before the network returns, or
//   arrives twice: "an offline attempt arrives exactly once".
// - A crash after the server stored a batch but before the cursor was saved uploads it again and
//   counts twice: "a crash mid-sync uploads nothing twice".
// - An invite works twice, works for its own creator, or lets a third player into a full pair:
//   "invites".
// - A player submits attempts as someone else, by naming another player, reusing another
//   player's attempt id, with no token, or with a token WorkOS did not sign: "forged ownership".
// - A token reaches the renderer, or the refresh token is on disk in plain text: the same test.
// - A clock ahead of the server's puts attempts in the partner's future, or a clock behind it
//   changes which attempt earns RR: "clock differences".
// - A second machine starts without the account's history or pair, uploads it again, or signing
//   out throws local data away: "a fresh machine signs in to the same account".
// - Another account signed in on the same machine sees or uploads the first one's data:
//   "another account on the same machine".
// - A session WorkOS ended keeps the app signed in, or a passing refresh failure signs it out:
//   "refresh failures".
// - Batched recompute drops rows across batch boundaries, double-pays an item across batches, or
//   diverges from live folding: "batched recompute matches the live fold".
// - A wrong or zero-RR attempt re-runs the partner's view, or a player's own attempt re-runs
//   their own view: "pairs.view skips self and no-op attempts".
// - Two machines signed in to the same account fail to pull each other's attempts live without a
//   restart, or a drill solved on one machine never shows as done on the other:
//   "two machines on one account sync attempts and drill completion live".
// - Two machines on the same account play offline and reconnect in either order, ending with
//   different server-ordered logs, missing or duplicate attempts, or different ranks; or a crash
//   between server commit and local bookkeeping loses an unsent attempt or duplicates a committed
//   one: "two machines offline on one account converge in either reconnect order".
// - Signing out mid-sync and signing in as another account leaks queued attempts, cursor state,
//   notes or completions into the wrong account, or deletes the first account's notes on disk:
//   "signing out mid-sync and switching accounts leaks nothing".
// - A trace or predict drill solved on one machine fails to unlock scratch "Run" on another
//   machine: "two machines on one account sync attempts and drill completion live".
// - Untouched generated starter notes upload on sign-in, an edit on one machine fails to update
//   the other machine's disk and open note tab live without a reload, or a pulled note echoes
//   back in an upload loop: "notes sync live across two machines, skip untouched starters, and do not loop".
// - Notes edited by an outside tool while closed are missed on launch, renames or deletes fail
//   to propagate, or deleting a curriculum note deletes it instead of resetting to the starter:
//   "external edits while closed, deletes, renames and curriculum reset sync cleanly".
// - Offline edits to the same note on two machines lose one player's text, fail to sync the
//   conflict copy to both devices, or an idempotent retry after a dropped response creates a
//   false conflict: "offline note conflict creates a synced conflict copy, and idempotent retry makes no false conflict".
// - A machine left with a stale open note overwrites a newer revision when the player returns:
//   "active session rule prevents a stale open note from overwriting a newer revision".
// - A note over 512 KiB uploads anyway, is truncated or deleted locally, or fails to report its
//   oversized warning in sync status: "a note over 512 KiB stays intact locally, does not upload, and reports oversized status".
// - A partner cannot see real synced notes on the Pair screen or via list/read, can write the
//   other player's notes, or a signed-out caller reads private notes:
//   "partner lists and reads notes live on Pair screen, cannot write them, and signed-out callers get nothing".
//
// Runs under Node's test runner, like app.e2e.mts. Run with `bun run test:e2e:pair`, which
// builds first. Needs the network once, to download the backend binary into the Convex CLI's cache.
import assert from "node:assert/strict";
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server, type Socket, connect as tcpConnect } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { createEmulator, type Emulator } from "@workos/emulate";
import { ConvexClient, ConvexHttpClient } from "convex/browser";
import { makeFunctionReference } from "convex/server";
import { _electron, type ElectronApplication, type Page } from "playwright-core";
import { api } from "../convex/_generated/api.js";
import type { Answer, LadderSnapshot, NotesSyncStatus, PrepairApi } from "../src/shared/ipc";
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

/**
 * The environment children start with: this process's, without the WorkOS secrets `bun run` loads
 * from .env.local. The app never reads them; no child gets them.
 */
function baseEnv(): NodeJS.ProcessEnv {
  const {
    WORKOS_API_KEY: _key,
    WORKOS_CLAIM_TOKEN: _claim,
    WORKOS_COOKIE_PASSWORD: _cookie,
    ...rest
  } = process.env;
  return rest;
}

// ---------------------------------------------------------------------------------------------
// WorkOS, emulated

/** The test's WorkOS client. Only its shape matters to the emulator. */
const CLIENT_ID = "client_01PREPAIRTEST000000000000000";
/** Everyone the test signs in. The emulator signs in only users it knows. */
const PEOPLE = [
  "ada",
  "bo",
  "cy",
  "carol",
  "dan",
  "eve",
  "fay",
  "gus",
  "hal",
  "ivy",
  "jay",
] as const;
type Person = (typeof PEOPLE)[number];
const email = (person: Person) => `${person}@prepair.test`;

let emulator: Emulator;
let workosUrl = "";

async function startWorkos(): Promise<void> {
  const port = await freePort();
  workosUrl = `http://127.0.0.1:${port}`;
  emulator = await createEmulator({
    port,
    // The issuer Convex checks and fetches the JWKS from: the emulator itself.
    issuer: workosUrl,
    seed: {
      users: PEOPLE.map((person) => ({
        email: email(person),
        first_name: person.charAt(0).toUpperCase() + person.slice(1),
        email_verified: true,
      })),
    },
  });
}

/** An access token for a person, by the same PKCE exchange the app makes, without a window. */
async function tokenFor(person: Person): Promise<{ token: string; userId: string }> {
  const verifier = randomBytes(32).toString("base64url");
  const authorize = new URL(`${workosUrl}/user_management/authorize`);
  authorize.search = new URLSearchParams({
    client_id: CLIENT_ID,
    redirect_uri: "http://127.0.0.1:9/callback",
    response_type: "code",
    provider: "authkit",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    state: "test",
    login_hint: email(person),
  }).toString();
  const redirect = await fetch(authorize, { redirect: "manual" });
  const code = new URL(redirect.headers.get("location") ?? "").searchParams.get("code") ?? "";
  const response = await fetch(`${workosUrl}/user_management/authenticate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_id: CLIENT_ID,
      grant_type: "authorization_code",
      code,
      code_verifier: verifier,
    }),
  });
  const body: unknown = await response.json();
  assert.equal(response.status, 200, `${person} signs in: ${JSON.stringify(body)}`);
  assert.ok(typeof body === "object" && body && "access_token" in body && "user" in body);
  const { access_token: token, user } = body as { access_token: string; user: { id: string } };
  return { token, userId: user.id };
}

/** A signed-in client for a person with no window, and their player, made on first use. */
async function clientFor(
  person: Person,
  character: "crab" | "turtle" = "crab",
): Promise<{ http: ConvexHttpClient; token: string; playerId: string }> {
  const { token } = await tokenFor(person);
  const http = new ConvexHttpClient(backendUrl);
  http.setAuth(token);
  const name = person.charAt(0).toUpperCase() + person.slice(1);
  const { playerId } = await http.mutation(api.players.ensure, { name, character });
  return { http, token, playerId };
}

/** A JWT in the shape WorkOS issues, signed with a key WorkOS never had. */
function forgedToken(userId: string): string {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const body = `${part({ alg: "RS256", typ: "JWT", kid: "forged" })}.${part({
    iss: `${workosUrl}/user_management/${CLIENT_ID}`,
    sub: userId,
    iat: now,
    exp: now + 300,
  })}`;
  return `${body}.${sign("sha256", Buffer.from(body), privateKey).toString("base64url")}`;
}

// ---------------------------------------------------------------------------------------------
// The isolated backend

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
  const { CONVEX_DEPLOYMENT: _dev, ...rest } = baseEnv();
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
    { stdio: "ignore", env: baseEnv() },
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
  // convex/ is copied: the CLI cannot bundle an app (convex.config.ts) through a link. Its imports
  // of ../src resolve through a link. Junctions need no admin rights on Windows; elsewhere the
  // type is ignored.
  cpSync(join(root, "convex"), join(project, "convex"), { recursive: true });
  symlinkSync(join(root, "src"), join(project, "src"), "junction");
  symlinkSync(join(root, "node_modules"), join(project, "node_modules"), "junction");
  copyFileSync(join(root, "package.json"), join(project, "package.json"));
  // The deployment trusts the emulator's tokens for the test's client.
  convexCli(["env", "set", "WORKOS_CLIENT_ID", CLIENT_ID]);
  convexCli(["env", "set", "WORKOS_API_URL", workosUrl]);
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

/** Every row of a table, read with the admin key. Int64 fields (commitTs) arrive with an `n` suffix. */
function table(name: string): Record<string, unknown>[] {
  const out = convexCli(["data", name, "--format", "jsonLines", "--limit", "10000"]);
  return out
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line.replace(/(:\s*)(-?\d+)n(?=[,}\]])/g, '$1"$2"')));
}

// ---------------------------------------------------------------------------------------------
// Cuttable TCP proxies for simulating offline devices

interface TcpProxy {
  port: number;
  url: () => string;
  up: () => Promise<void>;
  down: () => Promise<void>;
}

const proxies = new Set<TcpProxy>();

async function createProxy(): Promise<TcpProxy> {
  const port = await freePort();
  let server: Server | null = null;
  const sockets = new Set<Socket>();
  const p: TcpProxy = {
    port,
    url: () => `http://127.0.0.1:${port}`,
    up() {
      const target = Number(new URL(backendUrl).port);
      server = createServer((client) => {
        const upstream = tcpConnect(target, "127.0.0.1");
        for (const socket of [client, upstream]) {
          sockets.add(socket);
          socket.on("close", () => sockets.delete(socket));
          socket.on("error", () => {
            client.destroy();
            upstream.destroy();
          });
        }
        client.pipe(upstream).pipe(client);
      });
      return new Promise((resolve) => server?.listen(port, "127.0.0.1", resolve));
    },
    down() {
      for (const socket of sockets) socket.destroy();
      const s = server;
      server = null;
      return new Promise((resolve) => (s ? s.close(() => resolve()) : resolve()));
    },
  };
  proxies.add(p);
  return p;
}

const proxyA = await createProxy();
const proxyUp = () => proxyA.up();
const proxyDown = () => proxyA.down();

// ---------------------------------------------------------------------------------------------
// The players with windows

interface Player {
  name: string;
  person: Person;
  character: "crab" | "turtle";
  userData: string;
  url: () => string;
  app?: ElectronApplication;
  page?: Page;
}

const notesDir = join(work, "notes");
const A: Player = {
  name: "Ada",
  person: "ada",
  character: "crab",
  userData: join(work, "a"),
  url: () => proxyA.url(),
};
const B: Player = {
  name: "Bo",
  person: "bo",
  character: "turtle",
  userData: join(work, "b"),
  url: () => backendUrl,
};

/** Every app launched, so a failed test cannot leave one running. */
const launched = new Set<ElectronApplication>();

/** Launches a player's app with setup already done. */
async function launch(player: Player, env: Record<string, string> = {}): Promise<Page> {
  const app = await _electron.launch({
    args: [root, `--user-data-dir=${player.userData}`, "--force-color-profile=srgb"],
    cwd: root,
    env: {
      ...baseEnv(),
      PREPAIR_NOTES_DIR: join(notesDir, player.name),
      PREPAIR_NOTES_DEBOUNCE_MS: "250",
      PREPAIR_CONVEX_URL: player.url(),
      PREPAIR_WORKOS_API: workosUrl,
      PREPAIR_WORKOS_CLIENT_ID: CLIENT_ID,
      ...env,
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

function appOf(player: Player): ElectronApplication {
  if (!player.app) throw new Error(`${player.name} is not running`);
  return player.app;
}

async function quit(player: Player): Promise<void> {
  await player.app?.close();
  delete player.app;
  delete player.page;
}

/**
 * What the system browser does when the app opens the sign-in page: sign in `person` (the
 * emulator signs in whoever `login_hint` names, then redirects to the app's listener), come back
 * with someone else's `state`, or nothing at all.
 */
type BrowserStandIn =
  { kind: "sign-in"; email: string } | { kind: "wrong-state"; email: string } | { kind: "nothing" };

async function browser(player: Player, behaviour: BrowserStandIn): Promise<void> {
  await appOf(player).evaluate(({ shell }, b) => {
    shell.openExternal = async (url: string) => {
      if (b.kind === "nothing") return;
      const authorize = new URL(url);
      authorize.searchParams.set("login_hint", b.email);
      if (b.kind === "sign-in") {
        void fetch(authorize);
        return;
      }
      const redirect = await fetch(authorize, { redirect: "manual" });
      const callback = new URL(redirect.headers.get("location") ?? "");
      callback.searchParams.set("state", "not-the-one-the-app-made");
      void fetch(callback);
    };
  }, behaviour);
}

/** Signs a player's window in as `person` (by default the player's own account). */
async function signIn(player: Player, person: Person = player.person): Promise<void> {
  await browser(player, { kind: "sign-in", email: email(person) });
  await pageOf(player).evaluate(() => window.prepair.signIn());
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

const rrOf = (s: LadderSnapshot) =>
  s.me.tracks.dsa.state === "ranked" ? s.me.tracks.dsa.rank.rr : -1;
const pendingOf = (s: LadderSnapshot) => ("pending" in s.sync ? s.sync.pending : -1);

/** A person's account folder on a player's machine, named as src/main/auth.ts names it. */
async function accountDir(player: Player, person: Person = player.person): Promise<string> {
  const { userId } = await tokenFor(person);
  const key = createHash("sha256").update(`${workosUrl}|${userId}`).digest("hex").slice(0, 16);
  const dir = join(player.userData, "accounts", key);
  assert.ok(existsSync(dir), `${person} has an account folder on ${player.name}'s machine`);
  return dir;
}

/** The partner's side of a row of the Pair screen's versus table. */
const partnerSide = (player: Player, row: string) =>
  pageOf(player).locator(".versus .vrow").filter({ hasText: row }).locator(":scope > div").nth(2);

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
  execFileSync("bun", ["e2e/answers.ts", HASH_TRACKING], { cwd: root, env: baseEnv() }).toString(),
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

/** A person's player row on the server, found by their WorkOS user id. */
async function playerRowOf(person: Person): Promise<Record<string, unknown>> {
  const { userId } = await tokenFor(person);
  const row = table("players").find((p) => String(p.tokenIdentifier).endsWith(`|${userId}`));
  assert.ok(row, `${person} has a player on the server`);
  return row;
}

/** A person's attempt rows on the server. */
async function serverAttemptsOf(person: Person): Promise<Record<string, unknown>[]> {
  const player = await playerRowOf(person);
  return table("attempts").filter((a) => a.player === player._id);
}

/** A person's noteMeta rows on the server. */
async function serverNotesOf(person: Person): Promise<Record<string, unknown>[]> {
  const player = await playerRowOf(person);
  return table("noteMeta").filter((n) => n.player === player._id);
}

const notesFolderOf = (player: Player) => join(notesDir, player.name);

const notesSyncStatus = (player: Player) =>
  pageOf(player).evaluate(() => window.prepair.getNotesSyncStatus());

async function untilNotesSync(
  player: Player,
  check: (s: NotesSyncStatus) => boolean,
  what: string,
  timeout = 60_000,
): Promise<NotesSyncStatus> {
  const started = Date.now();
  for (;;) {
    const status = await notesSyncStatus(player);
    if (check(status)) return status;
    if (Date.now() - started > timeout) {
      throw new Error(`${player.name}: timed out waiting for ${what}: ${JSON.stringify(status)}`);
    }
    await new Promise((r) => setTimeout(r, 200));
  }
}

async function untilCondition(
  check: () => boolean | Promise<boolean>,
  what: string,
  timeout = 30_000,
): Promise<void> {
  const started = Date.now();
  for (;;) {
    if (await check()) return;
    if (Date.now() - started > timeout) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 150));
  }
}

const feedLines = (player: Player, text: string) =>
  pageOf(player).locator(".feed .list li", { hasText: text });

// ---------------------------------------------------------------------------------------------

before(async () => {
  mkdirSync(artifactDir, { recursive: true });
  await startWorkos();
  await startBackend();
  await proxyUp();
  await Promise.all([launch(A), launch(B)]);
});

after(async () => {
  await Promise.all([...launched].map((app) => app.close().catch(() => undefined)));
  await Promise.all([...proxies].map((p) => p.down().catch(() => undefined)));
  backend?.kill();
  await emulator?.close();
  writeFileSync(
    join(artifactDir, "result.json"),
    `${JSON.stringify({ backend: backendUrl, workos: workosUrl, checks }, null, 2)}\n`,
  );
  rmSync(work, { recursive: true, force: true });
});

let spareInvite = "";

test("a fresh launch is signed out and solo, with the player's own rank from the local log", async () => {
  const snapshot = await ladder(A);
  assert.deepEqual(snapshot.sync, { state: "signed-out", error: null });
  assert.equal(snapshot.account, null);
  assert.equal(snapshot.pair, null);
  assert.equal(rrOf(snapshot), 0);
  passed("solo", "signed out, no pair, Gold 1 at 0 RR from an empty log");
});

test("sign-in failure modes: cancel, a callback with another state, and a timeout", async () => {
  // Cancel while the browser is open.
  await browser(A, { kind: "nothing" });
  const cancelled = pageOf(A).evaluate(() =>
    window.prepair.signIn().then(
      () => "signed in",
      (error: unknown) => String(error),
    ),
  );
  await untilLadder(A, (s) => s.sync.state === "signing-in", "A signing in");
  await pageOf(A).evaluate(() => window.prepair.cancelSignIn());
  assert.match(await cancelled, /cancelled/);
  let snapshot = await untilLadder(A, (s) => s.sync.state === "signed-out", "A signed out");
  assert.equal(snapshot.account, null);

  // A callback that is not the one this sign-in started is refused.
  await browser(A, { kind: "wrong-state", email: email("ada") });
  await assert.rejects(
    pageOf(A).evaluate(() => window.prepair.signIn()),
    /state-mismatch/,
  );
  snapshot = await ladder(A);
  assert.equal(snapshot.account, null);
  assert.match(snapshot.sync.state === "signed-out" ? (snapshot.sync.error ?? "") : "", /state/);
  assert.equal(existsSync(join(A.userData, "session.json")), false, "no session was kept");

  // A browser that never comes back times out (shortened for the test).
  const cy: Player = {
    name: "Cy",
    person: "cy",
    character: "crab",
    userData: join(work, "c"),
    url: () => backendUrl,
  };
  await launch(cy, { PREPAIR_SIGN_IN_TIMEOUT_MS: "1500" });
  await browser(cy, { kind: "nothing" });
  const started = Date.now();
  await assert.rejects(
    pageOf(cy).evaluate(() => window.prepair.signIn()),
    /timeout/,
  );
  assert.ok(Date.now() - started < 10_000, "the timeout ended the sign-in");
  assert.equal((await ladder(cy)).sync.state, "signed-out");
  await quit(cy);
  passed(
    "sign-in failures",
    "cancel, a callback with another state, and a browser that never returns all end signed out",
  );
});

test("A and B sign in and pair; B's solo play joins B's account", async () => {
  // B plays before signing in: solo play on a machine nobody has signed in on joins the account.
  await playDrill(B, "drills/first-repeat");
  assert.equal(rrOf(await ladder(B)), 2);

  await signIn(A);
  const aSignedIn = await untilLadder(A, (s) => s.sync.state === "synced", "A synced");
  assert.equal(aSignedIn.account?.email, email("ada"));
  assert.equal(aSignedIn.account?.name, A.name);
  await assert.rejects(
    pageOf(A).evaluate(() => window.prepair.signIn()),
    /busy/,
  );
  const first = await pageOf(A).evaluate(() => window.prepair.createInvite());
  const second = await pageOf(A).evaluate(() => window.prepair.createInvite());
  assert.match(first.code, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert.notEqual(first.code, second.code);
  spareInvite = second.code;

  // Its own creator cannot use it.
  await assert.rejects(
    pageOf(A).evaluate((code) => window.prepair.joinPair(code), first.code),
    /own-invite/,
  );

  // B signs in from the development build's menu, which stands in for the screens until they exist.
  await browser(B, { kind: "sign-in", email: email("bo") });
  const menu = await appOf(B).evaluate(({ Menu }) => {
    const develop = Menu.getApplicationMenu()?.items.find((item) => item.label === "Develop");
    const labels = develop?.submenu?.items.map((item) => item.label) ?? [];
    develop?.submenu?.items.find((item) => item.label === "Sign In")?.click();
    return labels;
  });
  for (const label of ["Sign In", "Cancel Sign-In", "Sign Out"]) assert.ok(menu.includes(label));
  const bSynced = await untilLadder(B, (s) => s.sync.state === "synced", "B synced");
  assert.equal(rrOf(bSynced), 2);
  assert.equal((await serverAttemptsOf("bo")).length, 1, "B's solo drill uploaded once");
  assert.equal(readFileSync(join(B.userData, "ladder-attempts.jsonl"), "utf8"), "");
  // Typed the way a person might read it out.
  await pageOf(B).evaluate(
    (code) => window.prepair.joinPair(code),
    first.code.toLowerCase().replace("-", " "),
  );
  const bSide = await untilLadder(B, (s) => s.pair !== null, "B's pair");
  const aSide = await untilLadder(A, (s) => s.pair !== null, "A's pair");
  assert.equal(bSide.pair?.partner.name, A.name);
  assert.equal(aSide.pair?.partner.name, B.name);
  assert.equal(aSide.pair?.code, first.code);
  passed(
    "pairing",
    `both signed in through the browser stand-in; B's solo drill joined B's account once; A invited with ${first.code}; B joined typing it in lower case with a space`,
  );
});

test("invites: single use, never for a third player", async () => {
  // A full pair hands out no more codes.
  await assert.rejects(
    pageOf(A).evaluate(() => window.prepair.createInvite()),
    /group-full/,
  );
  const { http } = await clientFor("carol");
  const usedCode = (await ladder(A)).pair?.code ?? "";
  await assert.rejects(http.mutation(api.pairs.join, { code: usedCode }), /invite-used/);
  // The second code A made before the pair filled is unused, but the pair is full.
  await assert.rejects(http.mutation(api.pairs.join, { code: spareInvite }), /group-full/);
  await assert.rejects(http.mutation(api.pairs.join, { code: "ZZZZ-ZZZZ" }), /invite-not-found/);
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
  const mine = await untilLadder(
    A,
    (s) => s.sync.state === "synced" && pendingOf(s) === 0,
    "A synced",
  );
  assert.equal(rrOf(mine), 2);

  await feedLines(B, `${A.name} solved a drill in Hash Tracking`)
    .first()
    .waitFor({ timeout: 30_000 });
  // The partner's side of the DSA row, and the sidebar's standing, show the new RR.
  await partnerSide(B, "DSA").getByText("2 RR").waitFor();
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
    (s) => s.sync.state === "offline" && pendingOf(s) === 1,
    "A's attempt pending",
  );
  // A's own rank moves at once, from the local log.
  assert.equal(rrOf(snapshot), 4);
  await nav(A, "Pair");
  await capture(A, "offline-pending");

  // A quits before the network returns; the attempt waits in the account's local log, and the
  // session survives the restart.
  await quit(A);
  await launch(A);
  snapshot = await untilLadder(
    A,
    (s) => pendingOf(s) === 1,
    "A's attempt still pending after a restart",
  );
  assert.equal(snapshot.sync.state, "offline");
  assert.equal(snapshot.account?.email, email("ada"));
  // B has not seen it.
  assert.equal(await feedLines(B, `${A.name} solved a drill`).count(), 1);
  assert.equal((await serverAttemptsOf("ada")).length, 1);

  await proxyUp();
  await untilLadder(
    A,
    (s) => s.sync.state === "synced" && pendingOf(s) === 0,
    "A synced again",
    90_000,
  );
  await partnerSide(B, "DSA").getByText("4 RR").waitFor();
  assert.equal(await feedLines(B, `${A.name} solved a drill`).count(), 2);
  const rows = await serverAttemptsOf("ada");
  assert.equal(rows.length, 2);
  assert.equal(new Set(rows.map((r) => r.clientId)).size, 2);
  await capture(B, "pair-after-offline");
  passed(
    "offline",
    "played offline, restarted offline still signed in, reconnected: one upload, B's feed has it once",
  );
});

test("a crash mid-sync uploads nothing twice", async () => {
  // A crash after the server stored the attempts but before local bookkeeping ran leaves the
  // attempts in the pending outbox and the confirmed log and sync.json cursor behind the server.
  await quit(A);
  const dir = await accountDir(A);
  const confirmed = readFileSync(join(dir, "ladder-attempts.jsonl"), "utf8");
  assert.ok(confirmed.trim().length > 0, "A had confirmed attempts before the simulated crash");
  writeFileSync(join(dir, "pending-attempts.jsonl"), confirmed);
  writeFileSync(join(dir, "ladder-attempts.jsonl"), "");
  writeFileSync(join(dir, "sync.json"), JSON.stringify({ lastSeq: 0 }));
  await launch(A);
  await untilLadder(
    A,
    (s) => s.sync.state === "synced" && pendingOf(s) === 0,
    "A synced after the rollback",
  );
  const rows = await serverAttemptsOf("ada");
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((r) => r.seq).sort(), [1, 2]);
  assert.equal(readFileSync(join(dir, "pending-attempts.jsonl"), "utf8"), "");
  assert.equal(
    readFileSync(join(dir, "ladder-attempts.jsonl"), "utf8").trim().split("\n").length,
    2,
  );
  assert.deepEqual(JSON.parse(readFileSync(join(dir, "sync.json"), "utf8")), { lastSeq: 2 });
  await pageOf(B).waitForTimeout(1000);
  assert.equal(await feedLines(B, `${A.name} solved a drill`).count(), 2);
  writeFileSync(
    join(artifactDir, "server-attempts-ada.json"),
    `${JSON.stringify(rows, null, 2)}\n`,
  );
  passed(
    "crash",
    "confirmed log moved back to pending and cursor rolled back to 0: relaunch recovered seq 1 and 2 with no duplicate upload",
  );
});

test("forged ownership", async () => {
  const dan = await clientFor("dan", "turtle");
  const [ada] = await serverAttemptsOf("ada");
  const stolen = attemptOf(ada?.attempt);

  // No call takes a player id: the validator refuses one.
  await assert.rejects(
    dan.http.mutation(makeFunctionReference<"mutation">("attempts:submit"), {
      attempts: [{ ...stolen, player: ada?.player }],
    }),
    /player/,
  );
  // No token is no one.
  await assert.rejects(
    new ConvexHttpClient(backendUrl).mutation(api.attempts.submit, { attempts: [stolen] }),
    /signed-out/,
  );
  // A token in WorkOS's shape for A's user, signed with a key WorkOS never had, is refused.
  const forger = new ConvexHttpClient(backendUrl);
  const { userId: adaUser } = await tokenFor("ada");
  forger.setAuth(forgedToken(adaUser));
  await assert.rejects(forger.mutation(api.attempts.submit, { attempts: [stolen] }));
  // Reusing A's attempt id files it under Dan, and A's log is untouched.
  await dan.http.mutation(api.attempts.submit, { attempts: [stolen] });
  assert.equal((await serverAttemptsOf("ada")).length, 2);
  assert.equal((await serverAttemptsOf("dan")).length, 1);
  await partnerSide(B, "DSA").getByText("4 RR").waitFor();
  // Malformed scores are refused whole.
  await assert.rejects(
    dan.http.mutation(api.attempts.submit, {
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
  // No token reaches the renderer, and the refresh token is not on disk in plain text.
  const jwt = /eyJ[A-Za-z0-9_-]{10,}/;
  const session = readFileSync(join(A.userData, "session.json"), "utf8");
  assert.doesNotMatch(session, jwt);
  assert.doesNotMatch(session, /refresh_token/);
  const sealed = Buffer.from(JSON.parse(session).refresh, "base64");
  assert.ok(sealed.length > 0 && !/^[\x20-\x7e]+$/.test(sealed.toString("latin1")), "sealed");
  const snapshot = JSON.stringify(await ladder(A));
  assert.doesNotMatch(snapshot, jwt);
  assert.doesNotMatch(snapshot, /token|secret/i);
  passed(
    "forgery",
    "player id refused, no token refused, a token WorkOS did not sign refused, reused attempt id filed under the sender, bad score refused, no token in the renderer, refresh token encrypted",
  );
});

test("clock differences", async () => {
  const eve = await clientFor("eve");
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
  await eve.http.mutation(api.attempts.submit, {
    attempts: [{ ...item, id: "fast", at: now + 3 * 3_600_000 }],
  });
  await eve.http.mutation(api.attempts.submit, {
    attempts: [{ ...item, id: "slow", at: now - 2 * 86_400_000 }],
  });
  const rows = await serverAttemptsOf("eve");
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

test("a fresh machine signs in to the same account: history, pair, and local data kept on sign-out", async () => {
  const moved: Player = { ...B, name: "Bo", userData: join(work, "b-moved") };
  await launch(moved);
  await signIn(moved);
  // B's history comes down with the account, and the pair with it; nothing uploads twice.
  let snapshot = await untilLadder(
    moved,
    (s) => s.sync.state === "synced" && s.pair?.partner.name === A.name,
    "the account paired and synced on the second machine",
  );
  assert.equal(rrOf(snapshot), 2);
  assert.equal(snapshot.myActivity.length, 1);
  assert.equal((await serverAttemptsOf("bo")).length, 1);
  // Two machines are signed in at once; the first keeps syncing.
  assert.equal((await ladder(B)).sync.state, "synced");
  const devices = [B, moved].map(
    (p) => JSON.parse(readFileSync(join(p.userData, "device.json"), "utf8")).id,
  );
  assert.notEqual(devices[0], devices[1], "each install has its own device id");

  // Signing out keeps the account's data on this machine, and play goes back to solo.
  const dir = await accountDir(moved);
  await pageOf(moved).evaluate(() => window.prepair.signOut());
  snapshot = await untilLadder(moved, (s) => s.sync.state === "signed-out", "signed out");
  assert.equal(snapshot.account, null);
  assert.equal(snapshot.pair, null);
  assert.equal(rrOf(snapshot), 0);
  assert.equal(existsSync(join(moved.userData, "session.json")), false);
  assert.match(readFileSync(join(dir, "ladder-attempts.jsonl"), "utf8"), /first-repeat/);
  // Signing back in shows the account at once from that data, still with nothing uploaded twice.
  await signIn(moved);
  snapshot = await untilLadder(moved, (s) => s.sync.state === "synced", "signed back in");
  assert.equal(rrOf(snapshot), 2);
  assert.equal((await serverAttemptsOf("bo")).length, 1);
  await pageOf(moved).evaluate(() => window.prepair.signOut());
  await quit(moved);
  passed(
    "second machine",
    "a fresh machine signed in to B's account and got its history and pair; both machines synced at once; signing out kept the account's local data and signing back in reused it",
  );
});

test("another account on the same machine sees and uploads none of the first one's data", async () => {
  // B's machine signs out of B and into Carol, who has no attempts and no pair.
  await pageOf(B).evaluate(() => window.prepair.signOut());
  await untilLadder(B, (s) => s.sync.state === "signed-out", "B signed out");
  await signIn(B, "carol");
  const carol = await untilLadder(
    B,
    (s) => s.sync.state === "synced" && s.account?.email === email("carol"),
    "Carol synced on B's machine",
  );
  assert.equal(rrOf(carol), 0);
  assert.equal(carol.pair, null);
  assert.equal(carol.myActivity.length, 0);
  assert.equal((await serverAttemptsOf("carol")).length, 0);
  // A drill Carol plays goes to Carol, not to B.
  await playDrill(B, "drills/set-operations");
  await untilLadder(B, (s) => pendingOf(s) === 0 && rrOf(s) === 2, "Carol's drill synced");
  assert.equal((await serverAttemptsOf("carol")).length, 1);
  assert.equal((await serverAttemptsOf("bo")).length, 1);
  // Back to B: B's rank and pair, and B's data untouched.
  await pageOf(B).evaluate(() => window.prepair.signOut());
  await untilLadder(B, (s) => s.sync.state === "signed-out", "Carol signed out");
  await signIn(B);
  const back = await untilLadder(
    B,
    (s) => s.sync.state === "synced" && s.pair?.partner.name === A.name,
    "B back",
  );
  assert.equal(rrOf(back), 2);
  assert.equal(back.myActivity.length, 1);
  passed(
    "account switch",
    "Carol on B's machine started from her own empty account, her drill went to her alone, and B came back unchanged",
  );
});

test("refresh failures: a session WorkOS ended signs out and keeps local data; a passing one does not", async () => {
  // A passing failure: WorkOS answers 503 to the first refresh after a restart. The session is
  // kept, and the app retries and syncs.
  await quit(B);
  const hook = emulator.addErrorHook({
    method: "POST",
    path: "/user_management/authenticate",
    status: 503,
    count: 1,
  });
  await launch(B);
  let snapshot = await untilLadder(
    B,
    (s) => s.sync.state === "synced",
    "B synced after a passing refresh failure",
    60_000,
  );
  assert.equal(snapshot.account?.email, email("bo"));
  // The hook removes itself once served, so the refresh really did get the 503.
  assert.equal(emulator.removeErrorHook(hook.id), false, "the 503 was served");

  // WorkOS ended the session (its sessions revoked, as a sign-out elsewhere or an admin would):
  // the next refresh is refused with `invalid_grant`, and the app signs out, keeping the data.
  await quit(B);
  const dir = await accountDir(B);
  const workosAuth = { Authorization: `Bearer ${emulator.apiKey}` };
  const { userId } = await tokenFor("bo");
  const sessions: unknown = await fetch(`${workosUrl}/user_management/users/${userId}/sessions`, {
    headers: workosAuth,
  }).then((r) => r.json());
  assert.ok(typeof sessions === "object" && sessions && "data" in sessions);
  for (const { id } of sessions.data as { id: string }[]) {
    await fetch(`${workosUrl}/user_management/sessions/revoke`, {
      method: "POST",
      headers: { ...workosAuth, "Content-Type": "application/json" },
      body: JSON.stringify({ session_id: id }),
    });
  }
  await launch(B);
  snapshot = await untilLadder(B, (s) => s.sync.state === "signed-out", "B signed out by WorkOS");
  assert.equal(snapshot.account, null);
  assert.equal(existsSync(join(B.userData, "session.json")), false);
  assert.match(readFileSync(join(dir, "ladder-attempts.jsonl"), "utf8"), /first-repeat/);
  // Signing in again brings the account back from that data.
  await signIn(B);
  snapshot = await untilLadder(B, (s) => s.sync.state === "synced", "B signed in again");
  assert.equal(rrOf(snapshot), 2);
  passed(
    "refresh failures",
    "a 503 on refresh kept the session and synced on retry; invalid_grant signed out and kept the account's local data",
  );
});
test("batched recompute matches the live fold across multiple batches", async () => {
  const fay = await clientFor("fay");
  const fayId = fay.playerId;

  const now = Date.now();
  const oldAt = now - 5 * 86_400_000;
  const subconcepts = [
    HASH_TRACKING,
    "dsa.arrays.frequency-counting",
    "dsa.arrays.complement-and-index-lookup",
    "system-design.networking-fundamentals.request-lifecycle",
  ] as const;

  // 310 attempts (> RECOMPUTE_BATCH of 250): 265 distinct solved items (so activity, solvedItems
  // and attempts each span multiple scheduled batches), 20 wrong attempts, 20 duplicate replays
  // placed in batch 2 to catch cross-batch double-pay, and 5 recall matches.
  const log: Attempt[] = [];
  for (let i = 0; i < 265; i++) {
    const subconceptId = subconcepts[i % subconcepts.length] ?? HASH_TRACKING;
    log.push({
      id: `fay-solve-${i}`,
      at: i < 200 ? oldAt + i * 1000 : now - (265 - i) * 1000,
      subconceptId,
      contentVersion: "e2e",
      kind: "item",
      section: i % 2 === 0 ? "drills" : "exercises",
      itemId: `item-${i}`,
      got: 1,
      of: 1,
      correct: true,
      complete: true,
    });
  }
  for (let i = 0; i < 20; i++) {
    log.push({
      id: `fay-wrong-${i}`,
      at: now - (40 - i) * 1000,
      subconceptId: HASH_TRACKING,
      contentVersion: "e2e",
      kind: "item",
      section: "drills",
      itemId: `wrong-${i}`,
      got: 0,
      of: 1,
      correct: false,
      complete: true,
    });
  }
  // Replays of items already solved in batch 1; must still pay 0 RR after batched replay.
  for (let i = 0; i < 20; i++) {
    const subconceptId = subconcepts[i % subconcepts.length] ?? HASH_TRACKING;
    log.push({
      id: `fay-replay-${i}`,
      at: now - (20 - i) * 1000,
      subconceptId,
      contentVersion: "e2e",
      kind: "item",
      section: i % 2 === 0 ? "drills" : "exercises",
      itemId: `item-${i}`,
      got: 1,
      of: 1,
      correct: true,
      complete: true,
    });
  }
  // Recall matches: partial then pass on two subconcepts, plus a voided match.
  log.push(
    {
      id: "fay-recall-1",
      at: oldAt + 300_000,
      subconceptId: HASH_TRACKING,
      contentVersion: "e2e",
      kind: "recall",
      percent: 40,
      voided: false,
    },
    {
      id: "fay-recall-2",
      at: now - 5_000,
      subconceptId: HASH_TRACKING,
      contentVersion: "e2e",
      kind: "recall",
      percent: 80,
      voided: false,
    },
    {
      id: "fay-recall-3",
      at: now - 4_000,
      subconceptId: subconcepts[1],
      contentVersion: "e2e",
      kind: "recall",
      percent: 90,
      voided: false,
    },
    {
      id: "fay-recall-4",
      at: now - 3_000,
      subconceptId: subconcepts[3],
      contentVersion: "e2e",
      kind: "recall",
      percent: 75,
      voided: false,
    },
    {
      id: "fay-recall-5",
      at: now - 2_000,
      subconceptId: subconcepts[2],
      contentVersion: "e2e",
      kind: "recall",
      percent: 100,
      voided: true,
    },
  );
  assert.equal(log.length, 310);

  for (let i = 0; i < log.length; i += 100) {
    const res = await fay.http.mutation(api.attempts.submit, {
      attempts: log.slice(i, i + 100),
    });
    assert.equal(res.prevSeq, i);
    assert.equal(res.lastSeq, Math.min(log.length, i + 100));
    assert.equal(res.assigned.length, Math.min(100, log.length - i));
  }

  const snapshotFay = () => {
    const state = table("playerState").find((r) => r.player === fayId);
    const standing = table("playerStandings").find((r) => r.player === fayId);
    const head = table("syncHeads").find((r) => r.player === fayId);
    const solved = table("solvedItems")
      .filter((r) => r.player === fayId)
      .map((r) => String(r.key))
      .sort();
    const activity = table("activity")
      .filter((r) => r.player === fayId)
      .map((r) => ({ at: r.at, clientId: r.clientId, n: r.n, event: r.event }))
      .sort(
        (a, b) =>
          Number(a.at) - Number(b.at) ||
          String(a.clientId).localeCompare(String(b.clientId)) ||
          Number(a.n) - Number(b.n),
      );
    const attemptOutcomes = table("attempts")
      .filter((r) => r.player === fayId)
      .map((r) => ({ seq: r.seq, track: r.track, rr: r.rr }))
      .sort((a, b) => Number(a.seq) - Number(b.seq));
    return {
      state: state && {
        lastSeq: state.lastSeq,
        ranks: state.ranks,
        recallPaid: state.recallPaid,
        mastered: state.mastered,
      },
      standing: standing && {
        ranks: standing.ranks,
        masteredCount: standing.masteredCount,
        recentRr: standing.recentRr,
      },
      attemptsSeq: head?.attemptsSeq,
      solved,
      activity,
      attemptOutcomes,
    };
  };

  const beforeRecompute = snapshotFay();
  assert.equal(beforeRecompute.solved.length, 265);
  assert.ok(beforeRecompute.activity.length > 250, "activity exceeds one recompute batch");
  assert.equal(beforeRecompute.attemptsSeq, 310);

  convexCli(["run", "attempts:recompute", JSON.stringify({ player: fayId })]);

  // Wait for every scheduled recomputeStep to succeed.
  const started = Date.now();
  let steps = 0;
  for (;;) {
    const jobs = table("_scheduled_functions").filter((j) =>
      String(j.name ?? "").includes("recomputeStep"),
    );
    steps = jobs.length;
    const failed = jobs.find((j) => (j.state as { kind?: string } | undefined)?.kind === "failed");
    assert.equal(failed, undefined, `recomputeStep failed: ${JSON.stringify(failed)}`);
    const allDone =
      jobs.length >= 5 &&
      jobs.every((j) => (j.state as { kind?: string } | undefined)?.kind === "success");
    if (allDone) {
      // Confirm no new step was chained right after the last read.
      await new Promise((r) => setTimeout(r, 250));
      const again = table("_scheduled_functions").filter((j) =>
        String(j.name ?? "").includes("recomputeStep"),
      );
      if (
        again.length === jobs.length &&
        again.every((j) => (j.state as { kind?: string } | undefined)?.kind === "success")
      ) {
        steps = again.length;
        break;
      }
    }
    if (Date.now() - started > 30_000) {
      throw new Error(`Timed out waiting for recomputeStep: ${JSON.stringify(jobs)}`);
    }
    await new Promise((r) => setTimeout(r, 150));
  }

  const afterRecompute = snapshotFay();
  assert.deepEqual(afterRecompute, beforeRecompute);
  passed(
    "recompute",
    `310 attempts replayed across ${steps} scheduled steps; state, standings, 265 solved items and ${afterRecompute.activity.length} activity rows matched live fold`,
  );
});

test("pairs.view does not re-run on wrong attempts, replays or the sender's own attempts", async () => {
  const gus = await clientFor("gus");
  const hal = await clientFor("hal", "turtle");
  const code = await gus.http.mutation(api.pairs.createInvite, {});
  await hal.http.mutation(api.pairs.join, { code });

  const gusClient = new ConvexClient(backendUrl);
  const halClient = new ConvexClient(backendUrl);
  gusClient.setAuth(async () => gus.token);
  halClient.setAuth(async () => hal.token);
  try {
    let gusUpdates = 0;
    let halUpdates = 0;
    let halLatestRr = 0;

    const gusReady = new Promise<void>((resolve) => {
      gusClient.onUpdate(api.pairs.view, {}, () => {
        gusUpdates += 1;
        if (gusUpdates === 1) resolve();
      });
    });
    const halReady = new Promise<void>((resolve) => {
      halClient.onUpdate(api.pairs.view, {}, (view) => {
        halUpdates += 1;
        const dsa = view.partners[0]?.ranks.find((r) => r.track === "dsa");
        halLatestRr = dsa?.rr ?? 0;
        if (halUpdates === 1) resolve();
      });
    });
    await Promise.all([gusReady, halReady]);
    gusUpdates = 0;
    halUpdates = 0;

    // Wrong drill and voided recall: neither player's pairs.view should re-run.
    const wrongRes = await gus.http.mutation(api.attempts.submit, {
      attempts: [
        {
          id: "gus-wrong-1",
          at: Date.now(),
          subconceptId: HASH_TRACKING,
          contentVersion: "e2e",
          kind: "item",
          section: "drills",
          itemId: "first-repeat",
          got: 0,
          of: 1,
          correct: false,
          complete: true,
        },
        {
          id: "gus-void-1",
          at: Date.now(),
          subconceptId: HASH_TRACKING,
          contentVersion: "e2e",
          kind: "recall",
          percent: 80,
          voided: true,
        },
      ],
    });
    assert.equal(wrongRes.accepted, 2);
    assert.equal(wrongRes.prevSeq, 0);
    assert.equal(wrongRes.lastSeq, 2);
    await new Promise((r) => setTimeout(r, 600));
    assert.equal(gusUpdates, 0, "sender pairs.view did not re-run on wrong attempts");
    assert.equal(halUpdates, 0, "partner pairs.view did not re-run on wrong attempts");

    // Right drill: partner's pairs.view re-runs once, sender's still does not.
    await gus.http.mutation(api.attempts.submit, {
      attempts: [
        {
          id: "gus-right-1",
          at: Date.now(),
          subconceptId: HASH_TRACKING,
          contentVersion: "e2e",
          kind: "item",
          section: "drills",
          itemId: "first-repeat",
          got: 1,
          of: 1,
          correct: true,
          complete: true,
        },
      ],
    });
    const waitStarted = Date.now();
    while (halUpdates < 1) {
      if (Date.now() - waitStarted > 10_000) throw new Error("Timed out waiting for Hal's view");
      await new Promise((r) => setTimeout(r, 50));
    }
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(halUpdates, 1, "partner pairs.view updated once on right drill");
    assert.equal(halLatestRr, 2, "partner sees Gus at 2 RR");
    assert.equal(gusUpdates, 0, "sender pairs.view did not re-run on own right drill");

    // Replaying the already-solved drill pays 0 RR: neither view re-runs.
    await gus.http.mutation(api.attempts.submit, {
      attempts: [
        {
          id: "gus-replay-1",
          at: Date.now(),
          subconceptId: HASH_TRACKING,
          contentVersion: "e2e",
          kind: "item",
          section: "drills",
          itemId: "first-repeat",
          got: 1,
          of: 1,
          correct: true,
          complete: true,
        },
      ],
    });
    await new Promise((r) => setTimeout(r, 600));
    assert.equal(halUpdates, 1, "partner pairs.view did not re-run on zero-RR replay");
    assert.equal(gusUpdates, 0, "sender pairs.view still did not re-run");
    passed(
      "view-isolation",
      "wrong attempt, voided recall and zero-RR replay caused 0 partner updates; right drill updated partner once and sender 0 times",
    );
  } finally {
    await Promise.all([gusClient.close(), halClient.close()]);
  }
});

// Two machines signed into the same account ("ivy"), each behind its own cuttable proxy.
let proxyM1: TcpProxy;
let proxyM2: TcpProxy;
let M1: Player;
let M2: Player;

test("two machines on one account sync attempts and drill completion live", async () => {
  proxyM1 = await createProxy();
  proxyM2 = await createProxy();
  await Promise.all([proxyM1.up(), proxyM2.up()]);
  M1 = {
    name: "Ivy-1",
    person: "ivy",
    character: "crab",
    userData: join(work, "ivy-1"),
    url: () => proxyM1.url(),
  };
  M2 = {
    name: "Ivy-2",
    person: "ivy",
    character: "crab",
    userData: join(work, "ivy-2"),
    url: () => proxyM2.url(),
  };

  await Promise.all([launch(M1), launch(M2)]);
  await Promise.all([signIn(M1), signIn(M2)]);
  await Promise.all([
    untilLadder(M1, (s) => s.sync.state === "synced", "M1 synced"),
    untilLadder(M2, (s) => s.sync.state === "synced", "M2 synced"),
  ]);

  // Open Hash Tracking and expand Drills on M2 before M1 plays anything.
  await pageOf(M2)
    .getByRole("button", { name: /Hash Tracking/ })
    .click();
  await pageOf(M2).getByRole("heading", { level: 1, name: "Hash Tracking" }).waitFor();
  const drillsHead = pageOf(M2).locator(".ohead", {
    has: pageOf(M2).locator(".name", { hasText: /^Drills$/ }),
  });
  if ((await drillsHead.getAttribute("aria-expanded")) !== "true") await drillsHead.click();
  const firstRow = pageOf(M2).locator('.orow[data-ref="drills/first-repeat"]');
  await firstRow.waitFor();
  assert.notEqual(await firstRow.getAttribute("data-state"), "done");
  await pageOf(M2).evaluate(() => {
    (window as Window & { notReloaded?: true }).notReloaded = true;
  });

  // M1 solves a drill; M2 sees the rank and the checkmark live without reloading or restarting.
  await playDrill(M1, "drills/first-repeat");
  await untilLadder(
    M1,
    (s) => s.sync.state === "synced" && pendingOf(s) === 0,
    "M1 synced drill 1",
  );
  await untilLadder(
    M2,
    (s) => s.sync.state === "synced" && rrOf(s) === 2,
    "M2 pulled M1's attempt live",
  );
  await pageOf(M2)
    .locator('.orow[data-ref="drills/first-repeat"][data-state="done"]')
    .waitFor({ timeout: 15_000 });
  assert.equal(
    await pageOf(M2).evaluate(() => (window as Window & { notReloaded?: true }).notReloaded),
    true,
    "M2 was not reloaded",
  );
  const compM2 = await pageOf(M2).evaluate(
    (id) => window.prepair.getDrillCompletion(id),
    HASH_TRACKING,
  );
  assert.equal(compM2.completed, 1);
  assert.equal(compM2.items.find((i) => i.ref.id === "first-repeat")?.completed, true);
  // A trace drill attempted on M1 also unlocks scratch "Run" on M2 without a local drill log entry.
  const scratchM2 = await pageOf(M2).evaluate((req) => window.prepair.runDrillCode(req), {
    subconceptId: HASH_TRACKING,
    ref: { section: "drills" as const, id: "first-repeat" },
    program: 'print("unlocked-from-m1")\n',
  });
  assert.equal(scratchM2.cancelled, false);
  assert.match(scratchM2.stdout, /unlocked-from-m1/);
  await capture(M2, "subconcept-live-completion");

  // Reverse direction: M2 plays a drill, M1 pulls it live.
  await playDrill(M2, "drills/set-operations");
  await untilLadder(
    M2,
    (s) => s.sync.state === "synced" && pendingOf(s) === 0,
    "M2 synced drill 2",
  );
  await untilLadder(
    M1,
    (s) => s.sync.state === "synced" && rrOf(s) === 4,
    "M1 pulled M2's attempt live",
  );
  const compM1 = await pageOf(M1).evaluate(
    (id) => window.prepair.getDrillCompletion(id),
    HASH_TRACKING,
  );
  assert.equal(compM1.completed, 2);
  passed(
    "multi-device-live",
    "M1's drill appeared on M2's rank and open Hash Tracking UI checkmark live without reload, and M2's drill synced back to M1",
  );
});

test("two machines offline on one account converge in either reconnect order", async () => {
  const dir1 = await accountDir(M1);
  const dir2 = await accountDir(M2);

  const assertConverged = async (expectedRows: number, expectedRr: number) => {
    const serverRows = (await serverAttemptsOf("ivy")).sort(
      (a, b) => Number(a.seq) - Number(b.seq),
    );
    assert.equal(serverRows.length, expectedRows);
    assert.deepEqual(
      serverRows.map((r) => Number(r.seq)),
      Array.from({ length: expectedRows }, (_, i) => i + 1),
    );
    const parseJsonl = (text: string) =>
      text
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Attempt);
    const parsed1 = parseJsonl(readFileSync(join(dir1, "ladder-attempts.jsonl"), "utf8"));
    const parsed2 = parseJsonl(readFileSync(join(dir2, "ladder-attempts.jsonl"), "utf8"));
    assert.deepEqual(
      parsed1,
      parsed2,
      "both machines have identical confirmed attempts in exact server seq order",
    );
    assert.deepEqual(
      parsed1.map((a) => a.id),
      serverRows.map((r) => String(r.clientId)),
      "confirmed log order matches server seq order",
    );
    assert.equal(readFileSync(join(dir1, "pending-attempts.jsonl"), "utf8"), "");
    assert.equal(readFileSync(join(dir2, "pending-attempts.jsonl"), "utf8"), "");
    assert.equal(rrOf(await ladder(M1)), expectedRr);
    assert.equal(rrOf(await ladder(M2)), expectedRr);
    return serverRows;
  };

  // Round 1: both offline, both solve the same drill plus a unique drill; M1 reconnects first, then M2.
  await Promise.all([proxyM1.down(), proxyM2.down()]);
  await Promise.all([
    untilLadder(M1, (s) => s.sync.state === "offline", "M1 offline round 1"),
    untilLadder(M2, (s) => s.sync.state === "offline", "M2 offline round 1"),
  ]);
  await playDrill(M1, "drills/add-before-check");
  await playDrill(M1, "drills/unique-in-order");
  await playDrill(M2, "drills/add-before-check");
  await playDrill(M2, "drills/set-of-lists");

  await proxyM1.up();
  await untilLadder(
    M1,
    (s) => s.sync.state === "synced" && pendingOf(s) === 0,
    "M1 synced first in round 1",
    90_000,
  );
  await proxyM2.up();
  await Promise.all([
    untilLadder(
      M1,
      (s) => s.sync.state === "synced" && pendingOf(s) === 0 && rrOf(s) === 10,
      "M1 converged round 1",
      90_000,
    ),
    untilLadder(
      M2,
      (s) => s.sync.state === "synced" && pendingOf(s) === 0 && rrOf(s) === 10,
      "M2 converged round 1",
      90_000,
    ),
  ]);
  await assertConverged(6, 10);

  // Round 2: opposite reconnect order (M2 first, then M1), again with a colliding drill.
  await Promise.all([proxyM1.down(), proxyM2.down()]);
  await Promise.all([
    untilLadder(M1, (s) => s.sync.state === "offline", "M1 offline round 2"),
    untilLadder(M2, (s) => s.sync.state === "offline", "M2 offline round 2"),
  ]);
  await playDrill(M1, "drills/steps-until-repeat");
  await playDrill(M2, "drills/list-scan-cost");
  await playDrill(M2, "drills/steps-until-repeat");

  await proxyM2.up();
  await untilLadder(
    M2,
    (s) => s.sync.state === "synced" && pendingOf(s) === 0,
    "M2 synced first in round 2",
    90_000,
  );
  await proxyM1.up();
  await Promise.all([
    untilLadder(
      M1,
      (s) => s.sync.state === "synced" && pendingOf(s) === 0 && rrOf(s) === 14,
      "M1 converged round 2",
      90_000,
    ),
    untilLadder(
      M2,
      (s) => s.sync.state === "synced" && pendingOf(s) === 0 && rrOf(s) === 14,
      "M2 converged round 2",
      90_000,
    ),
  ]);
  await assertConverged(9, 14);

  // Crash between server commit and local bookkeeping with both committed and uncommitted attempts.
  await proxyM1.down();
  await untilLadder(M1, (s) => s.sync.state === "offline", "M1 offline before crash");
  await playDrill(M1, "drills/sort-then-neighbours");
  await untilLadder(M1, (s) => pendingOf(s) === 1, "M1 has 1 uncommitted pending drill");
  await quit(M1);
  const confirmedLines = readFileSync(join(dir1, "ladder-attempts.jsonl"), "utf8")
    .trim()
    .split("\n");
  const uncommittedText = readFileSync(join(dir1, "pending-attempts.jsonl"), "utf8");
  writeFileSync(join(dir1, "ladder-attempts.jsonl"), `${confirmedLines.slice(0, 7).join("\n")}\n`);
  writeFileSync(
    join(dir1, "pending-attempts.jsonl"),
    `${confirmedLines.slice(7).join("\n")}\n${uncommittedText}`,
  );
  writeFileSync(join(dir1, "sync.json"), JSON.stringify({ lastSeq: 7 }));

  await proxyM1.up();
  await launch(M1);
  await Promise.all([
    untilLadder(
      M1,
      (s) => s.sync.state === "synced" && pendingOf(s) === 0 && rrOf(s) === 16,
      "M1 recovered after crash",
      90_000,
    ),
    untilLadder(
      M2,
      (s) => s.sync.state === "synced" && pendingOf(s) === 0 && rrOf(s) === 16,
      "M2 pulled post-crash drill",
      90_000,
    ),
  ]);
  const finalRows = await assertConverged(10, 16);
  writeFileSync(
    join(artifactDir, "ivy-convergence.json"),
    `${JSON.stringify({ serverRows: finalRows, m1Seq: JSON.parse(readFileSync(join(dir1, "sync.json"), "utf8")), m2Seq: JSON.parse(readFileSync(join(dir2, "sync.json"), "utf8")) }, null, 2)}\n`,
  );
  passed(
    "multi-device-offline",
    "both offline reconnecting M1-then-M2, M2-then-M1, and a mid-sync crash with mixed committed/uncommitted pending rows all converged to byte-identical 10-row server-ordered logs at 16 RR",
  );
});

const HASH_NOTE = "dsa/arrays/hash-tracking.md";

test("notes sync live across two machines, skip untouched starters, and do not loop", async () => {
  await Promise.all([
    untilNotesSync(M1, (s) => s.state === "synced" && s.pending === 0, "M1 notes synced"),
    untilNotesSync(M2, (s) => s.state === "synced" && s.pending === 0, "M2 notes synced"),
  ]);
  // None of the 136 untouched generated starter notes were uploaded.
  assert.equal((await serverNotesOf("ivy")).length, 0, "untouched starters are not uploaded");

  // Open hash-tracking.md in M2's sidebar (M2 is already on the Hash Tracking page).
  const sidebarM2 = pageOf(M2).getByRole("complementary", { name: "Sidebar" });
  const openBtn = sidebarM2.getByRole("button", { name: "Open sidebar" });
  if (await openBtn.count()) await openBtn.click();
  await sidebarM2.getByRole("tab", { name: "hash-tracking.md" }).click();
  await sidebarM2.getByTestId("note-rendered").waitFor();
  await pageOf(M2).evaluate(() => {
    (window as Window & { notesNotReloaded?: true }).notesNotReloaded = true;
  });

  // Edit hash-tracking.md on M1; M2's disk and open note update live without reload.
  const baseM1 = await pageOf(M1).evaluate((p) => window.prepair.readNote(p), HASH_NOTE);
  assert.ok(baseM1, "M1 has seeded hash-tracking.md");
  const edited = `${baseM1}\nKey invariant: check membership before inserting into seen.\n`;
  await pageOf(M1).evaluate(([p, body]) => window.prepair.writeNote(p, body), [
    HASH_NOTE,
    edited,
  ] as const);

  await untilCondition(
    () => readFileSync(join(notesFolderOf(M2), HASH_NOTE), "utf8") === edited,
    "M2 disk received M1's note edit",
  );
  await sidebarM2
    .getByTestId("note-rendered")
    .getByText("check membership before inserting into seen", { exact: false })
    .waitFor({ timeout: 15_000 });
  assert.equal(
    await pageOf(M2).evaluate(
      () => (window as Window & { notesNotReloaded?: true }).notesNotReloaded,
    ),
    true,
    "M2 window did not reload",
  );
  await capture(M2, "notes-live-sync");

  const metaAfter = await serverNotesOf("ivy");
  assert.equal(metaAfter.length, 1, "only the edited note uploaded, never untouched starters");
  assert.equal(metaAfter[0]?.path, HASH_NOTE);
  assert.equal(metaAfter[0]?.rev, 1);

  // Confirm no upload echo loop: rev stays 1 after waiting past several debounce periods.
  await new Promise((r) => setTimeout(r, 900));
  const metaLater = await serverNotesOf("ivy");
  assert.equal(metaLater.length, 1);
  assert.equal(metaLater[0]?.rev, 1, "pulled note was not uploaded back in a loop");
  passed(
    "notes-live",
    "0 of 136 untouched starters uploaded; M1 edit reached M2 disk and open note tab live without reload; rev stayed 1 with no echo loop",
  );
});

test("external edits while closed, deletes, renames and curriculum reset sync cleanly", async () => {
  // Edit an existing note and add a custom note externally while M1 is closed.
  await quit(M1);
  const m1HashPath = join(notesFolderOf(M1), HASH_NOTE);
  const extText = `${readFileSync(m1HashPath, "utf8")}\nAdded in external editor while closed.\n`;
  writeFileSync(m1HashPath, extText, "utf8");
  mkdirSync(join(notesFolderOf(M1), "custom"), { recursive: true });
  const customOld = "custom/external-note.md";
  const customNew = "custom/renamed-note.md";
  const customBody = "# External Note\n\nWritten outside prepair.\n";
  writeFileSync(join(notesFolderOf(M1), customOld), customBody, "utf8");

  await launch(M1);
  await untilNotesSync(
    M1,
    (s) => s.state === "synced" && s.pending === 0,
    "M1 synced external edits",
  );
  await untilCondition(
    () =>
      readFileSync(join(notesFolderOf(M2), HASH_NOTE), "utf8") === extText &&
      existsSync(join(notesFolderOf(M2), customOld)) &&
      readFileSync(join(notesFolderOf(M2), customOld), "utf8") === customBody,
    "M2 received external edits made while M1 was closed",
  );

  // Rename custom note on disk on M1 -> propagates as delete + create on M2.
  renameSync(join(notesFolderOf(M1), customOld), join(notesFolderOf(M1), customNew));
  await untilCondition(
    () =>
      !existsSync(join(notesFolderOf(M2), customOld)) &&
      existsSync(join(notesFolderOf(M2), customNew)) &&
      readFileSync(join(notesFolderOf(M2), customNew), "utf8") === customBody,
    "rename propagated to M2",
  );

  // Delete custom note on M1 -> removed on M2.
  rmSync(join(notesFolderOf(M1), customNew));
  await untilCondition(
    () => !existsSync(join(notesFolderOf(M2), customNew)),
    "custom note delete propagated to M2",
  );

  // Delete curriculum note on M1 -> resets to blank starter on M2 (still present, 0 player words).
  rmSync(m1HashPath);
  await untilCondition(() => {
    const p = join(notesFolderOf(M2), HASH_NOTE);
    if (!existsSync(p)) return false;
    const text = readFileSync(p, "utf8");
    return (
      !text.includes("check membership before inserting") &&
      !text.includes("Added in external editor") &&
      text.includes("## Relationships")
    );
  }, "deleted curriculum note reset to blank starter on M2");

  passed(
    "notes-external-ops",
    "external edits while closed synced on relaunch; rename and custom delete propagated; deleted curriculum note reset to blank starter on M2",
  );
});

test("offline note conflict creates a synced conflict copy, and idempotent retry makes no false conflict", async () => {
  const shared = "custom/shared.md";
  const v1 = "# Shared\n\nInitial synced version.\n";
  await pageOf(M1).evaluate(([p, body]) => window.prepair.writeNote(p, body), [
    shared,
    v1,
  ] as const);
  await untilCondition(
    () =>
      existsSync(join(notesFolderOf(M2), shared)) &&
      readFileSync(join(notesFolderOf(M2), shared), "utf8") === v1,
    "shared.md synced to M2",
  );
  await Promise.all([
    untilNotesSync(M1, (s) => s.state === "synced" && s.pending === 0, "M1 synced v1"),
    untilNotesSync(M2, (s) => s.state === "synced" && s.pending === 0, "M2 synced v1"),
  ]);

  // Both machines go offline and edit the same note differently.
  await Promise.all([proxyM1.down(), proxyM2.down()]);
  await Promise.all([
    untilNotesSync(M1, (s) => s.state === "offline", "M1 notes offline"),
    untilNotesSync(M2, (s) => s.state === "offline", "M2 notes offline"),
  ]);
  const m1Edit = "# Shared\n\nM1 offline version wins canonical path.\n";
  const m2Edit = "# Shared\n\nM2 offline version preserved in conflict copy.\n";
  await pageOf(M1).evaluate(([p, b]) => window.prepair.writeNote(p, b), [shared, m1Edit] as const);
  await pageOf(M2).evaluate(([p, b]) => window.prepair.writeNote(p, b), [shared, m2Edit] as const);

  // M1 reconnects first (server copy becomes M1's edit at rev 2), then M2 reconnects.
  await proxyM1.up();
  await untilNotesSync(
    M1,
    (s) => s.state === "synced" && s.pending === 0,
    "M1 synced rev 2",
    90_000,
  );
  await proxyM2.up();
  await Promise.all([
    untilNotesSync(
      M1,
      (s) => s.state === "synced" && s.pending === 0 && s.conflicts.length >= 1,
      "M1 got conflict copy",
      90_000,
    ),
    untilNotesSync(
      M2,
      (s) => s.state === "synced" && s.pending === 0 && s.conflicts.length >= 1,
      "M2 synced conflict copy",
      90_000,
    ),
  ]);

  const status1 = await notesSyncStatus(M1);
  const status2 = await notesSyncStatus(M2);
  assert.equal(status1.state, "synced");
  assert.equal(status2.state, "synced");
  const conflictPath = status2.conflicts.find((p) => p.startsWith("custom/shared.conflict-"));
  assert.ok(conflictPath, `conflict copy listed in status: ${JSON.stringify(status2.conflicts)}`);
  assert.ok(status1.conflicts.includes(conflictPath), "conflict copy synced to M1 too");
  assert.equal(readFileSync(join(notesFolderOf(M1), shared), "utf8"), m1Edit);
  assert.equal(readFileSync(join(notesFolderOf(M2), shared), "utf8"), m1Edit);
  assert.equal(readFileSync(join(notesFolderOf(M1), conflictPath), "utf8"), m2Edit);
  assert.equal(readFileSync(join(notesFolderOf(M2), conflictPath), "utf8"), m2Edit);

  // Dropped response + retry with stale expectedRev=1 and identical hash returns noop (no false conflict).
  const ivyClient = await clientFor("ivy");
  const retryHash = createHash("sha256").update(m1Edit, "utf8").digest("hex");
  const retryRes = await ivyClient.http.mutation(api.notes.upsertBatch, {
    deviceId: "retry-test",
    items: [
      {
        path: shared,
        expectedRev: 1,
        deleted: false,
        hash: retryHash,
        words: 6,
        title: "Shared",
        updatedAt: Date.now(),
        content: m1Edit,
      },
    ],
  });
  assert.equal(retryRes.results[0]?.status, "noop");
  assert.equal(retryRes.results[0]?.rev, 2);
  passed(
    "notes-conflict",
    `offline divergence kept M1 at ${shared} and synced M2's draft as ${conflictPath} to both machines; stale-rev identical-hash retry returned noop`,
  );
});

test("active session rule prevents a stale open note from overwriting a newer revision", async () => {
  const shared = "custom/shared.md";
  const staleBase = readFileSync(join(notesFolderOf(M2), shared), "utf8");

  // Open custom/shared.md in M2's Source mode, then cut M2's network while M1 updates it.
  const sidebarM2 = pageOf(M2).getByRole("complementary", { name: "Sidebar" });
  const crumbs = sidebarM2.getByRole("navigation", { name: "Path" });
  await crumbs.getByRole("button").first().click();
  await sidebarM2.getByRole("button", { name: /custom/ }).click();
  await sidebarM2.getByRole("button", { name: /shared\.md/ }).click();
  const modeBtn = sidebarM2.getByRole("button", { name: "Source" });
  if ((await modeBtn.getAttribute("aria-pressed")) !== "true") await modeBtn.click();
  const sourceM2 = sidebarM2.getByLabel("Note source");
  await untilCondition(
    async () => (await sourceM2.inputValue()).includes("M1 offline version"),
    "M2 opened shared.md in source mode",
  );

  await proxyM2.down();
  await untilNotesSync(M2, (s) => s.state === "offline", "M2 offline before M1 active edit");

  const newer = "# Shared\n\nM1 newer active edit rev 3.\n";
  await pageOf(M1).evaluate(([p, b]) => window.prepair.writeNote(p, b), [shared, newer] as const);
  await untilNotesSync(M1, (s) => s.state === "synced" && s.pending === 0, "M1 synced rev 3");

  // Return to M2 (reconnect + focus): M2 pulls rev 3 and updates its open editor before writing.
  await proxyM2.up();
  await appOf(M2).evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.emit("focus");
  });
  await untilNotesSync(
    M2,
    (s) => s.state === "synced" && s.pending === 0,
    "M2 pulled on return",
    90_000,
  );
  await untilCondition(
    async () => (await sourceM2.inputValue()).includes("M1 newer active edit rev 3"),
    "M2 open source editor updated to rev 3 on return",
  );

  // Even if a stale tab flushes a draft based on the old version, expectedBase protects rev 3.
  const staleDraft = "# Shared\n\nStale tab draft that must not overwrite rev 3.\n";
  const writeRes = await pageOf(M2).evaluate(
    ([p, body, base]) => window.prepair.writeNote(p, body, base),
    [shared, staleDraft, staleBase] as const,
  );
  assert.ok(writeRes.conflictPath, "stale expectedBase diverted draft to a conflict copy");
  await untilNotesSync(
    M1,
    (s) => s.state === "synced" && s.pending === 0,
    "M1 synced after stale guard",
  );
  await untilNotesSync(
    M2,
    (s) => s.state === "synced" && s.pending === 0,
    "M2 synced after stale guard",
  );
  assert.equal(readFileSync(join(notesFolderOf(M1), shared), "utf8"), newer);
  assert.equal(readFileSync(join(notesFolderOf(M2), shared), "utf8"), newer);
  assert.equal(readFileSync(join(notesFolderOf(M2), writeRes.conflictPath), "utf8"), staleDraft);
  passed(
    "notes-active-session",
    "returning to M2 pulled rev 3 into its open editor; a stale-base save preserved rev 3 and saved the draft to a conflict copy",
  );
});

test("a note over 512 KiB stays intact locally, does not upload, and reports oversized status", async () => {
  const hugePath = "custom/huge.md";
  const hugeContent = `# Huge Note\n\n${"x".repeat(540 * 1024)}\n`;
  await pageOf(M1).evaluate(([p, body]) => window.prepair.writeNote(p, body), [
    hugePath,
    hugeContent,
  ] as const);
  const status = await untilNotesSync(
    M1,
    (s) => s.state === "synced" && s.oversized.some((o) => o.path === hugePath),
    "M1 reports huge.md oversized",
  );
  assert.equal(status.state, "synced");
  const warning = status.oversized.find((o) => o.path === hugePath);
  assert.ok(warning && warning.bytes > 512 * 1024 && warning.limitBytes === 512 * 1024);
  assert.equal(readFileSync(join(notesFolderOf(M1), hugePath), "utf8"), hugeContent);
  assert.equal(
    existsSync(join(notesFolderOf(M2), hugePath)),
    false,
    "oversized note never synced to M2",
  );
  assert.equal(
    (await serverNotesOf("ivy")).some((n) => n.path === hugePath),
    false,
    "oversized note never uploaded to Convex",
  );
  // A normal note written afterwards still syncs cleanly.
  const okPath = "custom/after-huge.md";
  const okBody = "# Still Syncing\n\nNormal note.\n";
  await pageOf(M1).evaluate(([p, b]) => window.prepair.writeNote(p, b), [okPath, okBody] as const);
  await untilCondition(
    () => existsSync(join(notesFolderOf(M2), okPath)),
    "normal note after oversized note synced to M2",
  );
  passed(
    "notes-size-cap",
    `540 KiB note stayed intact locally, did not upload, reported ${warning.bytes} B > ${warning.limitBytes} B in status, and did not block other notes`,
  );
});

test("partner lists and reads notes live on Pair screen, cannot write them, and signed-out callers get nothing", async () => {
  // Ada writes two notes; Bo sees Ada's latest note live on Pair screen and can list/read both.
  await nav(B, "Pair");
  const adaHash = await pageOf(A).evaluate((p) => window.prepair.readNote(p), HASH_NOTE);
  assert.ok(adaHash, "Ada has hash-tracking.md");
  const adaEdited = `${adaHash}\nUse a set for O(1) membership checks.\n`;
  await pageOf(A).evaluate(([p, body]) => window.prepair.writeNote(p, body), [
    HASH_NOTE,
    adaEdited,
  ] as const);
  const adaPlanPath = "custom/study-plan.md";
  const adaPlanBody = "# Study Plan\n\nReview arrays and graphs before Friday.\n";
  await pageOf(A).evaluate(([p, body]) => window.prepair.writeNote(p, body), [
    adaPlanPath,
    adaPlanBody,
  ] as const);
  await untilNotesSync(A, (s) => s.state === "synced" && s.pending === 0, "Ada synced notes");

  // Bo's Pair screen shows Ada's real notes card live with no reload.
  await pageOf(B).locator(".notes-card").waitFor({ timeout: 20_000 });
  const cardText = (await pageOf(B).locator(".notes-card").textContent()) ?? "";
  assert.match(cardText, /Ada's notes:/);
  assert.ok(
    cardText.includes("Review arrays and graphs") || cardText.includes("O(1) membership checks"),
    `partner card showed real note text: ${cardText}`,
  );
  await capture(B, "pair-partner-notes");

  const tree = await pageOf(B).evaluate(() => window.prepair.listPartnerNotes());
  assert.ok(tree, "Bo listed Ada's notes tree");
  const readPlan = await pageOf(B).evaluate((p) => window.prepair.readPartnerNote(p), adaPlanPath);
  assert.equal(readPlan, adaPlanBody);
  const readHash = await pageOf(B).evaluate((p) => window.prepair.readPartnerNote(p), HASH_NOTE);
  assert.equal(readHash, adaEdited);

  // Bo cannot write Ada's notes: a player arg is rejected, and upsertBatch writes only under Bo.
  const boClient = await clientFor("bo", "turtle");
  await assert.rejects(
    boClient.http.mutation(makeFunctionReference<"mutation">("notes:upsertBatch"), {
      player: (await playerRowOf("ada"))._id,
      deviceId: "bo-forge",
      items: [],
    }),
    /player/,
  );
  const boAttemptedOverwrite = "# Hijack\n\nShould only belong to Bo.\n";
  await boClient.http.mutation(api.notes.upsertBatch, {
    deviceId: "bo-own",
    items: [
      {
        path: adaPlanPath,
        expectedRev: 0,
        deleted: false,
        hash: createHash("sha256").update(boAttemptedOverwrite, "utf8").digest("hex"),
        words: 5,
        title: "Hijack",
        updatedAt: Date.now(),
        content: boAttemptedOverwrite,
      },
    ],
  });
  assert.equal(
    await pageOf(B).evaluate((p) => window.prepair.readPartnerNote(p), adaPlanPath),
    adaPlanBody,
    "Ada's note is untouched by Bo's write",
  );
  assert.equal(readFileSync(join(notesFolderOf(A), adaPlanPath), "utf8"), adaPlanBody);

  // Signed-out caller gets nothing from partner queries and is refused on private note calls.
  const anon = new ConvexHttpClient(backendUrl);
  assert.equal(await anon.query(api.notes.partnerLatest, {}), null);
  assert.deepEqual(await anon.query(api.notes.partnerList, {}), []);
  assert.equal(await anon.query(api.notes.partnerRead, { path: adaPlanPath }), null);
  await assert.rejects(anon.query(api.notes.changes, { afterTs: 0n }), /signed-out/);
  await assert.rejects(anon.query(api.notes.getBodies, { ids: [] }), /signed-out/);
  await assert.rejects(
    anon.mutation(api.notes.upsertBatch, { deviceId: "anon", items: [] }),
    /signed-out/,
  );

  writeFileSync(
    join(artifactDir, "notes-sync-summary.json"),
    `${JSON.stringify(
      {
        adaServerNotes: await serverNotesOf("ada"),
        ivyServerNotes: await serverNotesOf("ivy"),
        partnerTree: tree,
      },
      null,
      2,
    )}\n`,
  );
  passed(
    "notes-partner",
    "Bo saw Ada's real note live on Pair screen and read both notes; Bo could not modify Ada's notes; signed-out callers got nothing",
  );
});

test("signing out mid-sync and switching accounts leaks nothing", async () => {
  const ivyDir = await accountDir(M1, "ivy");
  await proxyM1.down();
  await untilLadder(M1, (s) => s.sync.state === "offline", "M1 offline before mid-sync sign-out");
  await playDrill(M1, "drills/exactly-twice");
  await untilLadder(M1, (s) => pendingOf(s) === 1, "Ivy has 1 pending drill");

  // Reconnect and immediately sign out mid-sync, then switch to Jay on the same machine.
  await proxyM1.up();
  await pageOf(M1).evaluate(() => window.prepair.signOut());
  await untilLadder(M1, (s) => s.sync.state === "signed-out", "M1 signed out mid-sync");
  await signIn(M1, "jay");
  await untilLadder(
    M1,
    (s) => s.sync.state === "synced" && s.account?.email === email("jay"),
    "Jay signed in on M1",
  );

  // Jay has none of Ivy's drills or notes; notes sync pauses on the shared folder with no deleted files.
  assert.equal(rrOf(await ladder(M1)), 0);
  const jayNotesStatus = await untilNotesSync(
    M1,
    (s) => s.state === "paused" && s.reason === "different-account",
    "Jay notes sync paused on Ivy's machine folder",
  );
  assert.deepEqual(jayNotesStatus, { state: "paused", reason: "different-account" });
  assert.equal((await serverNotesOf("jay")).length, 0, "none of Ivy's notes uploaded to Jay");
  assert.ok(
    existsSync(join(notesFolderOf(M1), "custom/shared.md")),
    "Ivy's local notes were not deleted on account switch",
  );
  await playDrill(M1, "drills/name-the-trigger");
  await untilLadder(
    M1,
    (s) => s.sync.state === "synced" && pendingOf(s) === 0 && rrOf(s) === 2,
    "Jay synced own drill",
  );
  const jayRows = await serverAttemptsOf("jay");
  assert.equal(jayRows.length, 1);
  assert.equal(attemptOf(jayRows[0]?.attempt).kind, "item");
  assert.equal(
    (attemptOf(jayRows[0]?.attempt) as Extract<Attempt, { kind: "item" }>).itemId,
    "name-the-trigger",
  );
  const jayDir = await accountDir(M1, "jay");
  assert.equal(
    readFileSync(join(jayDir, "ladder-attempts.jsonl"), "utf8").trim().split("\n").length,
    1,
  );
  assert.deepEqual(JSON.parse(readFileSync(join(jayDir, "sync.json"), "utf8")), { lastSeq: 1 });
  const jayComp = await pageOf(M1).evaluate(
    (id) => window.prepair.getDrillCompletion(id),
    HASH_TRACKING,
  );
  assert.equal(jayComp.completed, 1);
  assert.equal(jayComp.items.find((i) => i.ref.id === "name-the-trigger")?.completed, true);

  // Ivy's server and local logs contain none of Jay's drill.
  const ivyRowsBeforeReturn = await serverAttemptsOf("ivy");
  assert.ok(
    ivyRowsBeforeReturn.every((r) => {
      const a = attemptOf(r.attempt);
      return a.kind !== "item" || a.itemId !== "name-the-trigger";
    }),
    "Ivy has none of Jay's attempts on the server",
  );
  assert.doesNotMatch(
    readFileSync(join(ivyDir, "ladder-attempts.jsonl"), "utf8"),
    /name-the-trigger/,
  );
  assert.doesNotMatch(
    readFileSync(join(ivyDir, "pending-attempts.jsonl"), "utf8"),
    /name-the-trigger/,
  );

  // Signing back in as Ivy finishes syncing Ivy's queued drill cleanly to both machines.
  await pageOf(M1).evaluate(() => window.prepair.signOut());
  await untilLadder(M1, (s) => s.sync.state === "signed-out", "Jay signed out");
  await signIn(M1, "ivy");
  await Promise.all([
    untilLadder(
      M1,
      (s) => s.sync.state === "synced" && pendingOf(s) === 0 && rrOf(s) === 18,
      "Ivy finished syncing queued drill on return",
      90_000,
    ),
    untilLadder(
      M2,
      (s) => s.sync.state === "synced" && rrOf(s) === 18,
      "M2 pulled Ivy's returned drill",
      90_000,
    ),
  ]);
  assert.equal((await serverAttemptsOf("ivy")).length, 11);
  assert.equal((await serverAttemptsOf("jay")).length, 1);
  assert.equal((await serverNotesOf("jay")).length, 0, "Jay still has 0 leaked notes");
  await untilNotesSync(
    M1,
    (s) => s.state === "synced" && s.pending === 0,
    "Ivy notes sync resumed on return",
  );
  assert.ok(existsSync(join(notesFolderOf(M1), "custom/shared.md")), "Ivy's note still intact");

  await Promise.all([quit(M1), quit(M2)]);
  await Promise.all([proxyM1.down(), proxyM2.down()]);
  passed(
    "mid-sync-switch",
    "signing out mid-sync and switching to Jay leaked nothing into Jay or Ivy; returning to Ivy synced its queued drill cleanly to both machines",
  );
});
