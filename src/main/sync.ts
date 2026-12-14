/// <reference types="vite/client" />
// Accounts, pairing and upload. The main process owns the Convex connection, so the device secret
// never reaches the renderer and the renderer's CSP stays 'self'.
// The local ladder log (src/main/ladder.ts) is the outbox: attempts are uploaded in log order, in
// batches, and a cursor file records how many the server has confirmed. The server skips an
// attempt it already has, so a crash between upload and cursor write, or a retried batch, never
// counts twice. With no account, no server or no network the app works solo from the local log.
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { ConvexClient, ConvexHttpClient } from "convex/browser";
import type { FunctionReturnType } from "convex/server";
import { ConvexError } from "convex/values";
import { app, BrowserWindow, safeStorage } from "electron";
import { z } from "zod";
import { api } from "../../convex/_generated/api";
import type { IpcHandlers, LadderSnapshot, SyncStatus } from "../shared/ipc";
import { type Attempt, loadLadder, playerStanding } from "../shared/ladder";
import type { CharacterId, PlayerIdentity, Track } from "../shared/view-models";
import type { Ladder } from "./ladder";

type SyncHandlers = Pick<
  IpcHandlers,
  | "getLadder"
  | "getRecallResult"
  | "createAccount"
  | "recoverAccount"
  | "updateAccount"
  | "createInvite"
  | "joinPair"
>;

type PairView = FunctionReturnType<typeof api.pairs.view>;

const KEYCHAIN_MISSING =
  "The system keychain is not available, so the account cannot be kept on this device";

/** Attempts per upload; the server takes at most 100. */
const BATCH = 50;
/** Wait before uploading again after the server refused a batch for a reason other than shape. */
const RETRY_MS = 30_000;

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

/** account.json: who this device plays as. The secret is encrypted with the OS keychain. */
const AccountFileSchema = z.object({
  v: z.literal(1),
  name: z.string(),
  character: CharacterSchema,
  secret: z.string(),
});

interface Account extends PlayerIdentity {
  secret: string;
}

/** sync.json: how many attempts at the start of the log the server has confirmed. */
const CursorSchema = z.object({ uploaded: z.number().int().min(0) });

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

/** 32 random bytes as hex. */
function randomHex(bytes: number): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(bytes))).toString("hex");
}

/** A recovery code a person can copy: 20 characters in groups of four. */
function recoveryCode(): string {
  const alphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  const chars = [...crypto.getRandomValues(new Uint8Array(20))].map(
    (b) => alphabet[b % alphabet.length],
  );
  return chars.join("").replace(/(.{4})(?!$)/g, "$1-");
}

async function readJson(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, "utf8"));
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
  const partner = view.members.find((m) => m.id !== view.me);
  if (!partner) return null;
  const rrToday: Record<Track, number> = { dsa: 0, "system-design": 0 };
  for (const { track, rr } of partner.rrSince) rrToday[track] = rr;
  const ladder = loadLadder(partner.ladder);
  return {
    partner: playerStanding(
      { name: partner.name, character: partner.character },
      ladder.ranks,
      ladder.mastered.length,
      rrToday,
    ),
    partnerActivity: view.activity
      .filter((a) => a.player === partner.id)
      .map((a) => ({ id: a.id, actor: "partner", at: a.at, event: a.event })),
    pairedAt: view.pairedAt,
    code: view.code,
  };
}

/**
 * Opens the account on this device, if any, starts uploading and watching the pair, and returns
 * the ladder and pair IPC handlers.
 */
export async function openSync(ladder: Ladder): Promise<SyncHandlers> {
  const userData = app.getPath("userData");
  const accountPath = join(userData, "account.json");
  const cursorPath = join(userData, "sync.json");
  const url = serverUrl();

  let account: Account | null = null;
  // Why an account saved on this device cannot be used, if it cannot. The app then stays solo
  // and says so, and only a recovery code (with a working keychain) replaces the account.
  let locked: string | null = null;
  const saved = AccountFileSchema.safeParse(await readJson(accountPath));
  if (saved.success) {
    if (!safeStorage.isEncryptionAvailable()) {
      locked = KEYCHAIN_MISSING;
    } else {
      try {
        const secret = safeStorage.decryptString(Buffer.from(saved.data.secret, "base64"));
        account = { name: saved.data.name, character: saved.data.character, secret };
      } catch (error) {
        console.error("The account on this device could not be unlocked:", error);
        locked = "The account on this device could not be unlocked";
      }
    }
  }
  let uploaded = CursorSchema.safeParse(await readJson(cursorPath)).data?.uploaded ?? 0;

  let client: ConvexClient | null = null;
  let view: PairView | null = null;
  let unsubscribe: (() => void) | null = null;
  let connected = false;
  let lastError: string | null = null;
  let midnight: NodeJS.Timeout | null = null;

  const http = () => {
    if (!url) throw new Error("No sync server is configured in this build");
    return new ConvexHttpClient(url);
  };

  async function snapshot(): Promise<LadderSnapshot> {
    const [mine, all] = await Promise.all([ladder.mine(), ladder.attempts()]);
    const pending = Math.max(0, all.length - uploaded);
    const sync: SyncStatus = locked
      ? { state: "locked", error: locked }
      : !account
        ? { state: "solo" }
        : {
            state: !connected ? "offline" : pending > 0 ? "syncing" : "synced",
            pending,
            error: lastError,
          };
    return {
      me: mine.standing,
      myActivity: mine.activity,
      account: account && { name: account.name, character: account.character },
      pair: pairOf(view),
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

  async function setUploaded(n: number): Promise<void> {
    uploaded = n;
    await writeJson(cursorPath, { uploaded });
    changed();
  }

  /** Uploads a batch; an attempt the server refuses as malformed is skipped, not retried forever. */
  async function submit(c: ConvexClient, secret: string, batch: Attempt[]): Promise<void> {
    try {
      await c.mutation(api.attempts.submit, { secret, attempts: batch });
    } catch (error) {
      if (errorCode(error) !== "bad-input" || batch.length === 1) {
        if (errorCode(error) === "bad-input") {
          console.error(`Attempt ${batch[0]?.id} was refused and is skipped:`, error);
          return;
        }
        throw error;
      }
      for (const one of batch) await submit(c, secret, [one]);
    }
  }

  let flushing = false;
  let again = false;
  let retry: NodeJS.Timeout | null = null;
  async function flush(): Promise<void> {
    const c = client;
    if (!c || !account) return;
    if (flushing) {
      again = true;
      return;
    }
    flushing = true;
    try {
      do {
        again = false;
        const all = await ladder.attempts();
        while (uploaded < all.length && client === c) {
          const batch = all.slice(uploaded, uploaded + BATCH);
          // Waits while offline: the client sends queued mutations when it reconnects.
          await submit(c, account.secret, batch);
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

  function watch(): void {
    if (!client || !account) return;
    unsubscribe?.();
    unsubscribe = client.onUpdate(
      api.pairs.view,
      { secret: account.secret, since: startOfToday() },
      (next) => {
        view = next;
        changed();
      },
      (error) => {
        lastError = serverError(error).message;
        changed();
      },
    );
    // RR today starts again at midnight.
    if (midnight) clearTimeout(midnight);
    midnight = setTimeout(watch, msToMidnight() + 1000);
  }

  function connect(): void {
    if (!url || !account || client) return;
    const c = new ConvexClient(url);
    client = c;
    c.subscribeToConnectionState((state) => {
      if (state.isWebSocketConnected === connected) return;
      connected = state.isWebSocketConnected;
      changed();
      if (connected) void flush();
    });
    watch();
    void flush();
  }

  async function saveAccount(next: Account): Promise<void> {
    if (!safeStorage.isEncryptionAvailable()) throw new Error(KEYCHAIN_MISSING);
    await writeJson(accountPath, {
      v: 1,
      name: next.name,
      character: next.character,
      secret: safeStorage.encryptString(next.secret).toString("base64"),
    });
    account = next;
    locked = null;
  }

  function requireAccount(): Account {
    if (!account) throw new Error("No account on this device");
    return account;
  }

  // Attempts made before this version, or lost to a crash between the drill log and this one.
  await ladder.importDrills().catch((error: unknown) => {
    console.error("The drill log could not be read into the ladder log:", error);
  });
  ladder.onChange(() => {
    changed();
    void flush();
  });
  connect();
  app.on("will-quit", () => {
    if (midnight) clearTimeout(midnight);
    if (retry) clearTimeout(retry);
    void client?.close();
  });

  return {
    getLadder: snapshot,

    getRecallResult: (subconceptId) => ladder.recallResult(z.string().parse(subconceptId)),

    async createAccount(identity) {
      const { name, character } = IdentitySchema.parse(identity);
      if (account || locked) throw new Error("This device already has an account");
      // Checked before the server makes an account this device could not keep.
      if (!safeStorage.isEncryptionAvailable()) throw new Error(KEYCHAIN_MISSING);
      const secret = randomHex(32);
      const code = recoveryCode();
      try {
        await http().mutation(api.accounts.create, {
          name,
          character,
          secret,
          recoveryCode: code,
        });
      } catch (error) {
        throw serverError(error);
      }
      await saveAccount({ name, character, secret });
      // Everything in the local log so far belongs to the new account.
      await setUploaded(0);
      connect();
      return { recoveryCode: code };
    },

    async recoverAccount(code) {
      const recovery = z.string().trim().min(1).max(64).parse(code);
      if (account) throw new Error("This device already has an account");
      if (!safeStorage.isEncryptionAvailable()) throw new Error(KEYCHAIN_MISSING);
      const secret = randomHex(32);
      try {
        const player = await http().mutation(api.accounts.recover, {
          recoveryCode: recovery,
          secret,
        });
        // Read the account's history back, then keep any local attempts it does not have.
        const history: Attempt[] = [];
        for (let after = 0; ; ) {
          const page = await http().query(api.attempts.mine, { secret, afterSeq: after });
          history.push(...page.attempts);
          after = page.lastSeq;
          if (page.done) break;
        }
        const known = new Set(history.map((a) => a.id));
        const local = (await ladder.attempts()).filter((a) => !known.has(a.id));
        await ladder.replace([...history, ...local]);
        await saveAccount({ name: player.name, character: player.character, secret });
        await setUploaded(history.length);
        connect();
        return { name: player.name, character: player.character };
      } catch (error) {
        throw serverError(error);
      }
    },

    async updateAccount(identity) {
      const next = IdentitySchema.parse(identity);
      if (!account) return;
      await saveAccount({ ...account, ...next });
      changed();
      try {
        await http().mutation(api.accounts.update, { secret: account.secret, ...next });
      } catch (error) {
        throw serverError(error);
      }
    },

    async createInvite() {
      const { secret } = requireAccount();
      try {
        return { code: await http().mutation(api.pairs.createInvite, { secret }) };
      } catch (error) {
        throw serverError(error);
      }
    },

    async joinPair(code) {
      const { secret } = requireAccount();
      try {
        await http().mutation(api.pairs.join, {
          secret,
          code: z.string().trim().min(1).max(32).parse(code),
        });
      } catch (error) {
        throw serverError(error);
      }
    },
  };
}
