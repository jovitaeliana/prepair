/// <reference types="vite/client" />
// The signed-in account, upload and pair. The main process owns the WorkOS session
// (src/main/auth.ts) and the Convex connection: one ConvexClient authenticated with setAuth, so
// no token reaches the renderer and the renderer's CSP stays 'self'.
// Each account has a folder on this machine, accounts/<key>/, holding its ladder log (the outbox)
// and upload cursor; signed out, the app plays from the solo log. Attempts upload in log order, in
// batches, and the cursor records how many the server has confirmed; the server skips an attempt
// it already has, so a crash between upload and cursor write, or a retried batch, never counts
// twice. The first time an account signs in on a machine, its history comes down from the
// server, and solo play on a machine where nobody has signed in before joins it.
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { ConvexClient, ConvexHttpClient } from "convex/browser";
import type { FunctionReturnType } from "convex/server";
import { ConvexError } from "convex/values";
import { app, BrowserWindow } from "electron";
import { z } from "zod";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import type { IpcHandlers, LadderSnapshot, SyncStatus } from "../shared/ipc";
import { type Attempt, loadRanks, playerStanding, rrSinceBuckets } from "../shared/ladder";
import type { CharacterId, PlayerIdentity } from "../shared/view-models";
import { type Auth, type AuthUser, openAuth, SignInError, workosConfig } from "./auth";
import { type Ladder, ladderPath, readLog } from "./ladder";

type SyncHandlers = Pick<
  IpcHandlers,
  | "getLadder"
  | "getRecallResult"
  | "signIn"
  | "cancelSignIn"
  | "signOut"
  | "updateAccount"
  | "createInvite"
  | "joinPair"
>;

type PairView = FunctionReturnType<typeof api.pairs.view>;

/** The signed-in player, once `players.ensure` has answered on this connection. */
export interface SignedInPlayer {
  playerId: Id<"players">;
  /** The account's folder name on this machine; differs for every account. */
  accountKey: string;
  user: AuthUser;
}

/**
 * What the multi-device sync builds on. The client is authenticated as `player()`; when the player
 * changes (sign-in, sign-out, another account) listeners hear it before any work for the new
 * player starts, and work begun for an earlier player should check `player()` before it writes.
 */
export interface SyncSession {
  /** The authenticated client, or null when signed out or before the player is known. */
  client(): ConvexClient | null;
  player(): SignedInPlayer | null;
  onPlayerChange(listener: (player: SignedInPlayer | null) => void): () => void;
  /** A random id for this install, kept in device.json in the user data folder. */
  readonly deviceId: string;
  /** The signed-in account's folder on this machine (accounts/<key>), or null. */
  accountDir(): string | null;
}

export interface Sync {
  handlers: SyncHandlers;
  session: SyncSession;
}

/** Attempts per upload; the server takes at most 100. */
const BATCH = 50;
/** Wait before uploading again after the server refused a batch for a reason other than shape. */
const RETRY_MS = 30_000;
/** Wait before asking for a token again after a refresh failed for a passing reason. */
const REAUTH_MS = 15_000;

/**
 * The deployment URL: PREPAIR_CONVEX_URL at run time (tests point it at a local backend), else
 * VITE_CONVEX_URL from the build's env (.env.local in development, the production URL in a
 * release build), else none and the app stays solo.
 */
function serverUrl(): string | null {
  const url = z.url().safeParse(process.env.PREPAIR_CONVEX_URL || import.meta.env.VITE_CONVEX_URL);
  return url.success ? url.data : null;
}

const CharacterSchema = z.enum(["crab", "turtle"]) satisfies z.ZodType<CharacterId>;
const IdentitySchema = z.object({
  name: z.string().trim().min(1).max(40),
  character: CharacterSchema,
});

/** sync.json in an account folder: how many attempts at the start of its log the server has. */
const CursorSchema = z.object({ uploaded: z.number().int().min(0) });
/** joined.json in an account folder: the account's history came down to this machine. */
const JoinedSchema = z.object({ playerId: z.string() });
/** device.json: this install. */
const DeviceSchema = z.object({ id: z.string().min(1) });
/** solo-joined.json: solo play on this machine has joined an account, so later solo play stays. */
const SoloJoinedSchema = z.object({ accountKey: z.string() });

/** The server's error code and message, for errors it raised on purpose (convex/model.ts). */
const ServerErrorSchema = z.object({ code: z.string(), message: z.string() });

function serverError(error: unknown): Error {
  if (error instanceof ConvexError) {
    const data = ServerErrorSchema.safeParse(error.data);
    if (data.success) return new Error(`${data.data.code}: ${data.data.message}`);
  }
  return error instanceof Error ? error : new Error(String(error));
}

function errorCode(error: unknown): string | null {
  if (!(error instanceof ConvexError)) return null;
  const data = ServerErrorSchema.safeParse(error.data);
  return data.success ? data.data.code : null;
}

async function readJson<T>(path: string, schema: z.ZodType<T>): Promise<T | null> {
  try {
    const parsed = schema.safeParse(JSON.parse(await readFile(path, "utf8")));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temp = `${path}.tmp`;
  await writeFile(temp, JSON.stringify(value), { encoding: "utf8", mode: 0o600 });
  await rename(temp, path);
}

function startOfToday(): number {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
}

function msToMidnight(): number {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime() - now.getTime();
}

/** The partner and their activity, once the group is full. */
function pairOf(view: PairView | null): LadderSnapshot["pair"] {
  if (!view || view.pairedAt === null || view.code === null) return null;
  const partner = view.partners[0];
  if (!partner) return null;
  return {
    partner: playerStanding(
      { name: partner.name, character: partner.character },
      loadRanks(partner.ranks),
      partner.masteredCount,
      rrSinceBuckets(partner.recentRr, startOfToday()),
    ),
    partnerActivity: view.activity
      .filter((a) => a.player === partner.id)
      .map((a) => ({ id: a.id, actor: "partner", at: a.at, event: a.event })),
    pairedAt: view.pairedAt,
    code: view.code,
  };
}

/**
 * Opens the session saved on this machine, if any, starts uploading and watching the pair, and
 * returns the ladder and account IPC handlers with the session the next sync stage builds on.
 */
export async function openSync(ladder: Ladder): Promise<Sync> {
  const userData = app.getPath("userData");
  const url = serverUrl();
  const auth: Auth = await openAuth(workosConfig());

  let deviceId = (await readJson(join(userData, "device.json"), DeviceSchema))?.id;
  if (!deviceId) {
    deviceId = crypto.randomUUID();
    await writeJson(join(userData, "device.json"), { id: deviceId });
  }

  /** The account active on this machine: its folder, and the user it belongs to. */
  let active: { key: string; dir: string; user: AuthUser } | null = null;
  let player: SignedInPlayer | null = null;
  let identity: PlayerIdentity | null = null;
  let uploaded = 0;
  let client: ConvexClient | null = null;
  let authenticated = false;
  let view: PairView | null = null;
  let unsubscribe: (() => void) | null = null;
  let connected = false;
  let lastError: string | null = null;
  let midnight: NodeJS.Timeout | null = null;
  let retry: NodeJS.Timeout | null = null;
  let reauth: NodeJS.Timeout | null = null;
  const playerListeners = new Set<(player: SignedInPlayer | null) => void>();

  const identityPath = join(userData, "identity.json");
  identity = await readJson(identityPath, IdentitySchema);

  async function snapshot(): Promise<LadderSnapshot> {
    const [mine, all] = await Promise.all([ladder.mine(), ladder.attempts()]);
    const pending = Math.max(0, all.length - uploaded);
    const sync: SyncStatus = !active
      ? auth.signingIn()
        ? { state: "signing-in" }
        : { state: "signed-out", error: lastError }
      : {
          state: !connected || !player ? "offline" : pending > 0 ? "syncing" : "synced",
          pending,
          error: lastError,
        };
    return {
      me: mine.standing,
      myActivity: mine.activity,
      account: active && {
        email: active.user.email,
        name: identity?.name ?? active.user.firstName ?? active.user.email.split("@")[0] ?? "",
        character: identity?.character ?? "crab",
      },
      pair: active ? pairOf(view) : null,
      sync,
    };
  }

  // Changes come in bursts (a batch confirmed, the view updated); one snapshot covers each burst.
  let broadcastQueued = false;
  function changed(): void {
    if (broadcastQueued) return;
    broadcastQueued = true;
    setImmediate(() => {
      broadcastQueued = false;
      void snapshot().then((s) => {
        for (const window of BrowserWindow.getAllWindows()) {
          window.webContents.send("ladderChanged", s);
        }
      });
    });
  }

  function setPlayer(next: SignedInPlayer | null): void {
    if (player?.playerId === next?.playerId && player?.accountKey === next?.accountKey) return;
    player = next;
    for (const listener of playerListeners) listener(next);
    changed();
  }

  async function setUploaded(n: number): Promise<void> {
    uploaded = n;
    if (active) await writeJson(join(active.dir, "sync.json"), { uploaded });
    changed();
  }

  /** Uploads a batch; an attempt the server refuses as malformed is skipped, not retried forever. */
  async function submit(c: ConvexClient, batch: Attempt[]): Promise<void> {
    try {
      await c.mutation(api.attempts.submit, { attempts: batch });
    } catch (error) {
      if (errorCode(error) !== "bad-input" || batch.length === 1) {
        if (errorCode(error) === "bad-input") {
          console.error(`Attempt ${batch[0]?.id} was refused and is skipped:`, error);
          return;
        }
        throw error;
      }
      for (const one of batch) await submit(c, [one]);
    }
  }

  let flushing = false;
  let again = false;
  async function flush(): Promise<void> {
    const c = client;
    const owner = player;
    if (!c || !owner) return;
    if (flushing) {
      again = true;
      return;
    }
    flushing = true;
    try {
      do {
        again = false;
        const all = await ladder.attempts();
        while (uploaded < all.length && client === c && player === owner) {
          const batch = all.slice(uploaded, uploaded + BATCH);
          // Waits while offline: the client sends queued mutations when it reconnects.
          await submit(c, batch);
          if (player !== owner) return;
          await setUploaded(uploaded + batch.length);
        }
      } while (again);
      lastError = null;
    } catch (error) {
      lastError = serverError(error).message;
      console.error("Upload failed:", error);
      retry ??= setTimeout(() => {
        retry = null;
        void flush();
      }, RETRY_MS);
    } finally {
      flushing = false;
      changed();
    }
  }

  function scheduleMidnight(): void {
    if (midnight) clearTimeout(midnight);
    // RR today rolls over locally from the 15-minute buckets without re-subscribing.
    midnight = setTimeout(() => {
      changed();
      scheduleMidnight();
    }, msToMidnight() + 1000);
  }

  /**
   * The first sign-in of this account on this machine: its history comes down, and solo play
   * joins it if no account has taken this machine's solo play before. The account log becomes
   * the history in server order, then local attempts the server does not have, still to upload.
   */
  async function joinMachine(c: ConvexClient, key: string): Promise<void> {
    const history: Attempt[] = [];
    for (let after = 0; ; ) {
      const page = await c.query(api.attempts.mine, { afterSeq: after });
      history.push(...page.attempts);
      after = page.lastSeq;
      if (page.done) break;
    }
    const known = new Set(history.map((a) => a.id));
    const soloJoined = join(userData, "solo-joined.json");
    const solo = (await readJson(soloJoined, SoloJoinedSchema)) ? [] : await readLog(ladderPath());
    const local = [...(await ladder.attempts()), ...solo].filter((a) => {
      if (known.has(a.id)) return false;
      known.add(a.id);
      return true;
    });
    await ladder.replace([...history, ...local]);
    await setUploaded(history.length);
    if (!(await readJson(soloJoined, SoloJoinedSchema))) {
      await writeJson(soloJoined, { accountKey: key });
      if (solo.length > 0) await writeFile(ladderPath(), "", "utf8");
    }
  }

  /** Once the client is authenticated: the player row, the first-sign-in join, then sync. */
  async function ready(c: ConvexClient): Promise<void> {
    const account = active;
    if (!account || player) return;
    try {
      const me = await c.mutation(api.players.ensure, {
        name: identity?.name ?? account.user.firstName ?? account.user.email.split("@")[0] ?? "",
        character: identity?.character ?? "crab",
      });
      if (active !== account || client !== c) return;
      identity ??= { name: me.name, character: me.character };
      const joinedPath = join(account.dir, "joined.json");
      if (!(await readJson(joinedPath, JoinedSchema))) {
        await joinMachine(c, account.key);
        await writeJson(joinedPath, { playerId: me.playerId });
      }
      if (active !== account || client !== c) return;
      lastError = null;
      setPlayer({ playerId: me.playerId, accountKey: account.key, user: account.user });
      watch(c);
      void flush();
    } catch (error) {
      lastError = serverError(error).message;
      console.error("Setting up the signed-in player failed:", error);
      changed();
    }
  }

  function watch(c: ConvexClient): void {
    unsubscribe?.();
    unsubscribe = c.onUpdate(
      api.pairs.view,
      {},
      (next) => {
        view = next;
        changed();
      },
      (error) => {
        lastError = serverError(error).message;
        changed();
      },
    );
    scheduleMidnight();
  }

  function connect(): void {
    if (!url || !active || client) return;
    const c = new ConvexClient(url);
    client = c;
    const authenticate = () =>
      c.setAuth(
        (args) => auth.fetchToken(args),
        (isAuthenticated) => {
          authenticated = isAuthenticated;
          if (isAuthenticated) {
            void ready(c);
          } else if (auth.user() && client === c) {
            // A refresh failed for a passing reason (offline, WorkOS down): ask again later.
            if (reauth) clearTimeout(reauth);
            reauth = setTimeout(() => {
              reauth = null;
              if (client === c && auth.user()) authenticate();
            }, REAUTH_MS);
          }
          changed();
        },
      );
    c.subscribeToConnectionState((state) => {
      if (state.isWebSocketConnected === connected) return;
      connected = state.isWebSocketConnected;
      changed();
      if (connected && authenticated) void flush();
    });
    authenticate();
  }

  /** Makes the signed-in account active on this machine: its folder, log and cursor. */
  async function activate(user: AuthUser): Promise<void> {
    const key = auth.accountKey();
    if (!key || active?.key === key) return;
    const dir = join(userData, "accounts", key);
    active = { key, dir, user };
    await ladder.switchTo(join(dir, "ladder-attempts.jsonl"));
    uploaded = (await readJson(join(dir, "sync.json"), CursorSchema))?.uploaded ?? 0;
    connect();
    changed();
  }

  /** Back to solo play. The account's folder stays, so unsent attempts upload at next sign-in. */
  async function deactivate(): Promise<void> {
    if (!active) return;
    active = null;
    unsubscribe?.();
    unsubscribe = null;
    for (const timer of [retry, reauth, midnight]) if (timer) clearTimeout(timer);
    retry = reauth = midnight = null;
    const c = client;
    client = null;
    authenticated = false;
    connected = false;
    view = null;
    setPlayer(null);
    await c?.close();
    await ladder.switchTo(ladderPath());
    uploaded = 0;
    changed();
  }

  // Account switches run one after another, so a sign-out never interleaves with a sign-in.
  let transition: Promise<void> = Promise.resolve();
  function follow(): Promise<void> {
    transition = transition
      .then(async () => {
        const user = auth.user();
        if (user && auth.accountKey() !== active?.key) {
          await deactivate();
          await activate(user);
        } else if (!user && active) {
          await deactivate();
        }
        changed();
      })
      .catch((error: unknown) => console.error("Switching accounts failed:", error));
    return transition;
  }
  // Sign-in, sign-out, a session WorkOS ended, and a sign-in starting or ending.
  auth.onChange(() => void follow());
  await follow();
  // Attempts made before this version, or lost to a crash between the drill log and this one,
  // go to the log that is active now.
  await ladder.importDrills().catch((error: unknown) => {
    console.error("The drill log could not be read into the ladder log:", error);
  });
  ladder.onChange(() => {
    changed();
    void flush();
  });
  app.on("will-quit", () => {
    for (const timer of [retry, reauth, midnight]) if (timer) clearTimeout(timer);
    void client?.close();
  });

  /** A one-shot authenticated client that fails at once when offline, for invite and join. */
  async function oneShot(): Promise<ConvexHttpClient> {
    if (!url) throw new Error("offline: No sync server is configured in this build");
    if (!player) throw new Error("signed-out: Sign in first");
    const token = await auth.fetchToken({ forceRefreshToken: false });
    if (!token) throw new Error("offline: The session could not be refreshed");
    const http = new ConvexHttpClient(url);
    http.setAuth(token);
    return http;
  }

  const session: SyncSession = {
    client: () => (player ? client : null),
    player: () => player,
    onPlayerChange(listener) {
      playerListeners.add(listener);
      return () => playerListeners.delete(listener);
    },
    deviceId,
    accountDir: () => active?.dir ?? null,
  };

  return {
    session,
    handlers: {
      getLadder: snapshot,

      getRecallResult: (subconceptId) => ladder.recallResult(z.string().parse(subconceptId)),

      async signIn() {
        if (auth.user()) throw new Error("busy: Already signed in; sign out first");
        try {
          await auth.signIn();
          lastError = null;
          await follow();
        } catch (error) {
          lastError = error instanceof Error ? error.message : String(error);
          changed();
          throw error instanceof SignInError ? new Error(error.message) : error;
        }
      },

      async cancelSignIn() {
        auth.cancelSignIn();
      },

      async signOut() {
        await auth.signOut();
        await follow();
      },

      async updateAccount(next) {
        const parsed = IdentitySchema.parse(next);
        identity = parsed;
        await writeJson(identityPath, parsed);
        changed();
        if (!player) return;
        try {
          await (await oneShot()).mutation(api.players.update, parsed);
        } catch (error) {
          throw serverError(error);
        }
      },

      async createInvite() {
        try {
          return { code: await (await oneShot()).mutation(api.pairs.createInvite, {}) };
        } catch (error) {
          throw serverError(error);
        }
      },

      async joinPair(code) {
        try {
          await (await oneShot()).mutation(api.pairs.join, {
            code: z.string().trim().min(1).max(32).parse(code),
          });
        } catch (error) {
          throw serverError(error);
        }
      },
    },
  };
}
