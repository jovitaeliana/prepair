// Multi-device Markdown notes sync and read-only partner note access.
// Built on SyncSession (src/main/sync.ts): shares the single authenticated ConvexClient and
// `players.watchHead` subscription. Bookkeeping lives in accounts/<key>/notes-sync.json and
// userData/notes-owner.json, never inside the player's notes folder.
//
// Active session rule: the device the player is actively using is the only writer of a note.
// Other online devices follow live via watchHead -> notes.changes -> notes.getBodies. Returning
// to a device (window focus, OS wake, reconnect) pulls the latest before uploading anything.
// Offline divergence is handled safely with expectedRev + sibling conflict copies that sync to
// all of the player's devices. Untouched generated starter notes are never uploaded, and deleting
// a curriculum note resets it to the blank starter on other devices.
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join, posix } from "node:path";
import type { ConvexClient } from "convex/browser";
import type { FunctionReturnType } from "convex/server";
import { ConvexError } from "convex/values";
import { app, BrowserWindow, powerMonitor } from "electron";
import { z } from "zod";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import type { IpcHandlers, NotesSyncStatus, OversizedNote, PartnerLatestNote } from "../shared/ipc";
import {
  MAX_NOTE_BYTES,
  type NoteEntry,
  type NoteTree,
  parseProperties,
  playerText,
  playerWords,
  splitFrontmatter,
} from "../shared/notes";
import type { NotesBundle } from "./notes";
import type { SignedInPlayer, SyncSession } from "./sync";

type NotesSyncHandlers = Pick<
  IpcHandlers,
  "getNotesSyncStatus" | "listPartnerNotes" | "readPartnerNote" | "watchPartnerLatest"
>;

type UpsertBatchItem = {
  path: string;
  expectedRev: number;
  deleted: boolean;
  hash: string;
  words: number;
  title: string;
  subconceptId?: string;
  updatedAt: number;
  content?: string;
};

type ChangesRow = FunctionReturnType<typeof api.notes.changes>["items"][number];

const DEFAULT_DEBOUNCE_MS = 4_000;
const DEFAULT_MAX_WAIT_MS = 30_000;
const MAX_UPSERT_BATCH = 20;
const MAX_MULTI_BATCH_BYTES = 256 * 1024;
const GET_BODIES_BATCH = 25;
const RETRY_BASE_MS = 2_000;
const RETRY_MAX_MS = 30_000;

const CONFLICT_RE = /\.conflict-\d{4}-\d{2}-\d{2}-[a-z0-9]+(?:-\d+)?\.md$/i;

const TrackedNoteSchema = z.object({
  rev: z.number().int().min(0),
  hash: z.string(),
  deleted: z.boolean(),
  updatedBy: z.string(),
  mtimeNs: z.string(),
  size: z.string(),
  starter: z.boolean().optional(),
});

const NotesSyncStateSchema = z.object({
  version: z.literal(1),
  lastNotesTs: z.string(),
  files: z.record(z.string(), TrackedNoteSchema),
});

const NotesOwnerSchema = z.object({
  owners: z.record(z.string(), z.string()),
});

type NotesSyncState = z.infer<typeof NotesSyncStateSchema>;

/** Resolved commit timestamps arrive over the wire as Int64 (`bigint`), never as placeholders. */
function resolvedTs(value: bigint | object): bigint {
  return typeof value === "bigint" ? value : 0n;
}

const ServerErrorSchema = z.object({ code: z.string(), message: z.string() });
const PartnerPathSchema = z
  .string()
  .min(1)
  .max(1024)
  .refine((p) => p.toLowerCase().endsWith(".md"), "only .md notes");

function envMs(name: string, fallback: number): number {
  const raw = Number(process.env[name]);
  return Number.isFinite(raw) && raw >= 0 ? raw : fallback;
}

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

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

function parseBigInt(raw: string): bigint {
  try {
    return BigInt(raw);
  } catch {
    return 0n;
  }
}

function emptyState(): NotesSyncState {
  return { version: 1, lastNotesTs: "0", files: {} };
}

function titleOf(relPath: string, content: string): string {
  const { frontmatter, body } = splitFrontmatter(content);
  const fromProp = parseProperties(frontmatter)
    .find((p) => p.key === "title")
    ?.value.trim();
  if (fromProp) return fromProp.slice(0, 300);
  const h1 = /^#\s+(.+)$/m.exec(body)?.[1]?.trim();
  if (h1) return h1.slice(0, 300);
  const file = posix.basename(relPath);
  return file.replace(/\.md$/i, "").slice(0, 300);
}

function dateStamp(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function buildPartnerTree(rows: ReadonlyArray<{ path: string; words: number }>): NoteTree {
  interface MutableFolder {
    name: string;
    path: string;
    folders: Map<string, MutableFolder>;
    notes: Array<{ kind: "note"; name: string; path: string; words: number }>;
  }
  const root: MutableFolder = { name: "partner", path: "", folders: new Map(), notes: [] };
  for (const row of rows) {
    const parts = row.path.split("/");
    let dir = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const seg = parts[i] ?? "";
      const subPath = dir.path ? `${dir.path}/${seg}` : seg;
      let next = dir.folders.get(seg);
      if (!next) {
        next = { name: seg, path: subPath, folders: new Map(), notes: [] };
        dir.folders.set(seg, next);
      }
      dir = next;
    }
    const name = parts.at(-1) ?? row.path;
    dir.notes.push({ kind: "note", name, path: row.path, words: row.words });
  }
  const entryRank = (name: string, isFolder: boolean) =>
    name === "index.md" ? 0 : isFolder ? 1 : 2;
  const finalize = (folder: MutableFolder): NoteEntry[] => {
    const entries: NoteEntry[] = [];
    for (const sub of folder.folders.values()) {
      const children = finalize(sub);
      const notes = children.reduce(
        (n, c) => n + (c.kind === "folder" ? c.notes : c.name === "index.md" ? 0 : 1),
        0,
      );
      entries.push({ kind: "folder", name: sub.name, path: sub.path, notes, children });
    }
    for (const note of folder.notes) entries.push(note);
    return entries.sort(
      (a, b) =>
        entryRank(a.name, a.kind === "folder") - entryRank(b.name, b.kind === "folder") ||
        a.name.localeCompare(b.name),
    );
  };
  return { name: "partner", children: finalize(root) };
}

export interface NotesSync {
  handlers: NotesSyncHandlers;
  /** Called by `watchNotes` when an external editor modifies or deletes notes on disk. */
  onExternalChange(paths: string[] | null): void;
  /** Number of dirty notes currently waiting to upload (for handoff progress). */
  pendingCount(): number;
  /** Pulls latest remote notes to completion (used on session takeover). */
  pullNow(): Promise<void>;
  /** Flushes any debounced or in-flight note uploads right away (handoff, blur, quit). */
  flushNow(): Promise<void>;
  /** Sets whether this computer may queue new edits for upload (false while inactive). */
  setCanPush(check: (() => boolean) | null): void;
  /** Detaches listeners and timers on app quit. */
  close(): void;
}

export function openNotesSync(bundle: NotesBundle, session: SyncSession): NotesSync {
  const userData = app.getPath("userData");
  const ownerFile = join(userData, "notes-owner.json");
  const debounceMs = envMs("PREPAIR_NOTES_DEBOUNCE_MS", DEFAULT_DEBOUNCE_MS);
  const maxWaitMs = envMs("PREPAIR_NOTES_MAX_WAIT_MS", DEFAULT_MAX_WAIT_MS);
  const deviceShort =
    session.deviceId
      .replace(/[^a-zA-Z0-9]/g, "")
      .slice(0, 6)
      .toLowerCase() || "device";

  let sessionEpoch = 0;
  let syncingEpoch: number | null = null;
  let syncAgain = false;
  let inFlightSync: Promise<void> | null = null;
  let canPushCheck: (() => boolean) | null = null;
  let activePlayer: SignedInPlayer | null = null;
  let activeDir: string | null = null;
  let pausedDifferentAccount = false;
  let state: NotesSyncState = emptyState();
  let localNotesTs = 0n;
  let serverNotesTs = 0n;
  let needPull = false;
  let needReconcile = false;
  let pushReady = false;
  let lastError: string | null = null;
  let retryAttempt = 0;
  let debounceTimer: NodeJS.Timeout | null = null;
  let maxWaitTimer: NodeJS.Timeout | null = null;
  let retryTimer: NodeJS.Timeout | null = null;

  /** Dirty paths awaiting upload, each with a monotonic version so concurrent edits are not lost. */
  const dirty = new Map<string, number>();
  let nextDirtyGen = 1;
  const oversized = new Map<string, OversizedNote>();

  let lastStatusJson: string | null = null;
  let partnerLatestWatchers = 0;
  let partnerLatestValue: PartnerLatestNote | null = null;
  let lastPartnerLatestJson: string | null = null;
  let unsubscribePartnerLatest: (() => void) | null = null;

  function clearTimers(): void {
    for (const t of [debounceTimer, maxWaitTimer, retryTimer]) if (t) clearTimeout(t);
    debounceTimer = maxWaitTimer = retryTimer = null;
  }

  function conflictPaths(): string[] {
    const found = new Set<string>();
    for (const [path, tracked] of Object.entries(state.files)) {
      if (!tracked.deleted && CONFLICT_RE.test(path)) found.add(path);
    }
    for (const path of dirty.keys()) {
      if (CONFLICT_RE.test(path)) found.add(path);
    }
    return [...found].sort();
  }

  function currentStatus(): NotesSyncStatus {
    if (!activePlayer) return { state: "signed-out" };
    if (pausedDifferentAccount) return { state: "paused", reason: "different-account" };
    const connected = session.connected() && session.client() !== null;
    const pending = dirty.size;
    const busy =
      pending > 0 ||
      needPull ||
      needReconcile ||
      serverNotesTs > localNotesTs ||
      syncingEpoch === sessionEpoch;
    return {
      state: !connected ? "offline" : busy ? "syncing" : "synced",
      pending,
      oversized: [...oversized.values()].sort((a, b) => a.path.localeCompare(b.path)),
      conflicts: conflictPaths(),
      error: lastError,
    };
  }

  let statusQueued = false;
  function broadcastStatus(): void {
    if (statusQueued) return;
    statusQueued = true;
    setImmediate(() => {
      statusQueued = false;
      const windows = BrowserWindow.getAllWindows();
      if (windows.length === 0) return;
      const status = currentStatus();
      const json = JSON.stringify(status);
      if (json === lastStatusJson) return;
      lastStatusJson = json;
      for (const window of windows) window.webContents.send("notesSyncStatusChanged", status);
    });
  }

  function broadcastPartnerLatest(next: PartnerLatestNote | null): void {
    partnerLatestValue = next;
    const json = JSON.stringify(next);
    if (json === lastPartnerLatestJson) return;
    lastPartnerLatestJson = json;
    for (const window of BrowserWindow.getAllWindows()) {
      window.webContents.send("partnerLatestChanged", next);
    }
  }

  function syncPartnerLatestSubscription(): void {
    unsubscribePartnerLatest?.();
    unsubscribePartnerLatest = null;
    const c = session.client();
    if (partnerLatestWatchers <= 0 || !c || !activePlayer) {
      broadcastPartnerLatest(null);
      return;
    }
    const epoch = sessionEpoch;
    unsubscribePartnerLatest = c.onUpdate(
      api.notes.partnerLatest,
      {},
      (row) => {
        if (epoch !== sessionEpoch) return;
        if (!row) {
          broadcastPartnerLatest(null);
          return;
        }
        const body = playerText(splitFrontmatter(row.content).body);
        broadcastPartnerLatest({
          path: row.path,
          title: row.title,
          subconceptId: row.subconceptId,
          words: row.words,
          updatedAt: row.updatedAt,
          body: body || splitFrontmatter(row.content).body.trim(),
        });
      },
      (error) => {
        if (epoch !== sessionEpoch) return;
        console.error("Partner latest notes subscription failed:", error);
      },
    );
  }

  async function saveState(dir: string, epoch: number): Promise<void> {
    if (epoch !== sessionEpoch) return;
    state.lastNotesTs = localNotesTs.toString();
    await writeJson(join(dir, "notes-sync.json"), state);
  }

  async function uniqueConflictPath(relPath: string): Promise<string> {
    const dir = posix.dirname(relPath);
    const stem = posix.basename(relPath).replace(/\.md$/i, "");
    const stamp = dateStamp();
    for (let n = 1; ; n++) {
      const suffix = n === 1 ? "" : `-${n}`;
      const name = `${stem}.conflict-${stamp}-${deviceShort}${suffix}.md`;
      const candidate = dir === "." ? name : `${dir}/${name}`;
      if ((await bundle.statNote(candidate)) === null) return candidate;
    }
  }

  function markDirty(relPath: string, immediate = false): void {
    if (!activePlayer || pausedDifferentAccount) return;
    dirty.set(relPath, nextDirtyGen++);
    broadcastStatus();
    if (immediate) {
      if (debounceTimer) clearTimeout(debounceTimer);
      if (maxWaitTimer) clearTimeout(maxWaitTimer);
      debounceTimer = maxWaitTimer = null;
      pushReady = true;
      void runSync();
      return;
    }
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      if (maxWaitTimer) {
        clearTimeout(maxWaitTimer);
        maxWaitTimer = null;
      }
      pushReady = true;
      void runSync();
    }, debounceMs);
    if (!maxWaitTimer) {
      maxWaitTimer = setTimeout(() => {
        maxWaitTimer = null;
        if (debounceTimer) {
          clearTimeout(debounceTimer);
          debounceTimer = null;
        }
        pushReady = true;
        void runSync();
      }, maxWaitMs);
    }
  }

  /** Active-session conflict guard: protects a newly pulled remote edit from a stale open tab. */
  bundle.setBeforeLocalWrite(async (relPath, content, expectedBase) => {
    if (!activePlayer || pausedDifferentAccount) return null;
    const tracked = state.files[relPath];
    if (!tracked || tracked.deleted || tracked.rev === 0) return null;
    if (tracked.updatedBy === session.deviceId) return null;
    const diskText = await bundle.read(relPath);
    if (diskText === null) return null;
    const diskHash = sha256(diskText);
    const baseHash = sha256(expectedBase);
    const nextHash = sha256(content);
    if (diskHash === tracked.hash && baseHash !== diskHash && nextHash !== diskHash) {
      const conflictPath = await uniqueConflictPath(relPath);
      await bundle.writeFromSync(conflictPath, content);
      markDirty(conflictPath, true);
      return { conflictPath };
    }
    return null;
  });

  /**
   * Stat-only walk of the notes folder to catch external edits, creates, deletes and renames made
   * while the app was closed or offline. Unchanged files cost one stat each and zero file reads.
   */
  async function reconcileDisk(epoch: number): Promise<void> {
    const onDisk = await bundle.walkFiles();
    if (epoch !== sessionEpoch) return;
    const seen = new Set<string>();
    let stateChanged = false;

    for (const file of onDisk) {
      seen.add(file.path);
      const tracked = state.files[file.path];
      const mtimeStr = file.mtimeNs.toString();
      const sizeStr = file.size.toString();
      if (tracked && tracked.mtimeNs === mtimeStr && tracked.size === sizeStr) {
        if (tracked.starter) continue;
        if (!tracked.deleted && file.size <= BigInt(MAX_NOTE_BYTES)) {
          oversized.delete(file.path);
          continue;
        }
      }
      if (file.size > BigInt(MAX_NOTE_BYTES)) {
        oversized.set(file.path, {
          path: file.path,
          bytes: Number(file.size),
          limitBytes: MAX_NOTE_BYTES,
        });
        dirty.delete(file.path);
        continue;
      }
      const text = await bundle.read(file.path);
      if (epoch !== sessionEpoch) return;
      if (text === null) continue;
      const bytes = Buffer.byteLength(text, "utf8");
      if (bytes > MAX_NOTE_BYTES) {
        oversized.set(file.path, { path: file.path, bytes, limitBytes: MAX_NOTE_BYTES });
        dirty.delete(file.path);
        continue;
      }
      oversized.delete(file.path);
      if (await bundle.isUntouchedStarter(file.path, text)) {
        if (epoch !== sessionEpoch) return;
        // Cache stat metadata so future startups skip reading untouched starter notes.
        state.files[file.path] = {
          rev: tracked?.rev ?? 0,
          hash: tracked?.hash ?? "",
          deleted: tracked?.deleted ?? false,
          updatedBy: tracked?.updatedBy ?? "",
          mtimeNs: mtimeStr,
          size: sizeStr,
          starter: true,
        };
        stateChanged = true;
        dirty.delete(file.path);
        continue;
      }
      const hash = sha256(text);
      if (tracked && !tracked.deleted && tracked.hash === hash) {
        tracked.mtimeNs = mtimeStr;
        tracked.size = sizeStr;
        delete tracked.starter;
        stateChanged = true;
        continue;
      }
      dirty.set(file.path, nextDirtyGen++);
      pushReady = true;
    }

    // Previously synced files missing from disk must propagate as soft-deletes.
    for (const [path, tracked] of Object.entries(state.files)) {
      if (seen.has(path)) continue;
      oversized.delete(path);
      if (!tracked.deleted && tracked.rev > 0) {
        dirty.set(path, nextDirtyGen++);
        pushReady = true;
      } else if (tracked.starter) {
        delete state.files[path];
        stateChanged = true;
      }
    }

    if (stateChanged && activeDir) await saveState(activeDir, epoch);
  }

  /** Pulls every metadata change after `localNotesTs`, fetches needed bodies, and applies safely. */
  async function pullChanges(c: ConvexClient, dir: string, epoch: number): Promise<void> {
    const stillValid = () => epoch === sessionEpoch && session.client() === c && activeDir === dir;
    await bundle.ready;
    if (!stillValid()) return;

    const changes: ChangesRow[] = [];
    let after = localNotesTs;
    let latestTs = localNotesTs;
    for (;;) {
      const page = await c.query(api.notes.changes, { afterTs: after, limit: 100 });
      if (!stillValid()) return;
      changes.push(...page.items);
      const nextTs = resolvedTs(page.nextTs);
      if (nextTs > latestTs) latestTs = nextTs;
      after = nextTs;
      if (page.done) break;
    }

    // Collapse multiple entries per path to the latest change (already ordered by updatedTs asc).
    const byPath = new Map<string, ChangesRow>();
    for (const row of changes) byPath.set(row.path, row);

    // Fetch only the bodies we actually need (skipping our own echoes and identical hashes).
    const bodyIdsNeeded: Id<"noteBodies">[] = [];
    const diskCache = new Map<string, { text: string | null; hash: string }>();
    for (const row of byPath.values()) {
      const tracked = state.files[row.path];
      if (
        row.updatedBy === session.deviceId &&
        tracked?.rev === row.rev &&
        tracked?.hash === row.hash &&
        tracked?.deleted === row.deleted
      ) {
        continue;
      }
      const text = await bundle.read(row.path);
      if (!stillValid()) return;
      const hash = text === null ? "" : sha256(text);
      diskCache.set(row.path, { text, hash });
      if (!row.deleted && row.bodyId && hash !== row.hash) {
        bodyIdsNeeded.push(row.bodyId);
      }
    }

    const bodies = new Map<string, string>();
    for (let i = 0; i < bodyIdsNeeded.length; i += GET_BODIES_BATCH) {
      const chunk = bodyIdsNeeded.slice(i, i + GET_BODIES_BATCH);
      const fetched = await c.query(api.notes.getBodies, { ids: chunk });
      if (!stillValid()) return;
      for (const doc of fetched) bodies.set(doc.id, doc.content);
    }

    for (const row of byPath.values()) {
      const tracked = state.files[row.path];
      if (
        row.updatedBy === session.deviceId &&
        tracked?.rev === row.rev &&
        tracked?.hash === row.hash &&
        tracked?.deleted === row.deleted
      ) {
        continue;
      }
      const cached = diskCache.get(row.path);
      const diskText = cached ? cached.text : await bundle.read(row.path);
      if (!stillValid()) return;
      const diskHash = cached ? cached.hash : diskText === null ? "" : sha256(diskText);

      if (row.deleted) {
        if (diskText === null) {
          state.files[row.path] = {
            rev: row.rev,
            hash: "",
            deleted: true,
            updatedBy: row.updatedBy,
            mtimeNs: "0",
            size: "0",
          };
          dirty.delete(row.path);
          oversized.delete(row.path);
          continue;
        }
        const untouched =
          diskHash === tracked?.hash || (await bundle.isUntouchedStarter(row.path, diskText));
        if (!stillValid()) return;
        if (untouched) {
          if (bundle.isGeneratedPath(row.path)) {
            const restored = await bundle.restoreStarter(row.path);
            if (!stillValid()) return;
            state.files[row.path] = {
              rev: row.rev,
              hash: "",
              deleted: true,
              updatedBy: row.updatedBy,
              mtimeNs: (restored?.mtimeNs ?? 0n).toString(),
              size: (restored?.size ?? 0n).toString(),
              starter: true,
            };
          } else {
            await bundle.deleteFromSync(row.path);
            if (!stillValid()) return;
            state.files[row.path] = {
              rev: row.rev,
              hash: "",
              deleted: true,
              updatedBy: row.updatedBy,
              mtimeNs: "0",
              size: "0",
            };
          }
          dirty.delete(row.path);
          oversized.delete(row.path);
        } else {
          // Local offline edit wins over a remote delete: bump rev so push resurrects it cleanly.
          state.files[row.path] = {
            rev: row.rev,
            hash: "",
            deleted: true,
            updatedBy: row.updatedBy,
            mtimeNs: "0",
            size: "0",
          };
          dirty.set(row.path, nextDirtyGen++);
          pushReady = true;
        }
        continue;
      }

      const remoteContent =
        diskHash === row.hash ? (diskText ?? "") : row.bodyId ? bodies.get(row.bodyId) : undefined;
      if (remoteContent === undefined) continue;

      // Check case-insensitive path collision on macOS/Windows before writing.
      const collision = await bundle.findCaseCollision(row.path);
      if (!stillValid()) return;
      if (collision) {
        const collisionText = await bundle.read(collision);
        if (!stillValid()) return;
        const collisionTracked = state.files[collision];
        if (
          collisionText !== null &&
          sha256(collisionText) !== row.hash &&
          sha256(collisionText) !== collisionTracked?.hash &&
          !(await bundle.isUntouchedStarter(collision, collisionText))
        ) {
          const conflictPath = await uniqueConflictPath(collision);
          await bundle.writeFromSync(conflictPath, collisionText);
          dirty.set(conflictPath, nextDirtyGen++);
          pushReady = true;
        }
        await bundle.deleteFromSync(collision);
        delete state.files[collision];
        dirty.delete(collision);
      }

      const safeToOverwrite =
        diskText === null ||
        diskHash === row.hash ||
        diskHash === tracked?.hash ||
        (await bundle.isUntouchedStarter(row.path, diskText));
      if (!stillValid()) return;

      if (safeToOverwrite) {
        let mtimeNs = 0n;
        let size = 0n;
        if (diskHash !== row.hash) {
          const written = await bundle.writeFromSync(row.path, remoteContent);
          if (!stillValid()) return;
          mtimeNs = written.mtimeNs;
          size = written.size;
        } else {
          const st = await bundle.statNote(row.path);
          mtimeNs = st?.mtimeNs ?? 0n;
          size = st?.size ?? 0n;
        }
        state.files[row.path] = {
          rev: row.rev,
          hash: row.hash,
          deleted: false,
          updatedBy: row.updatedBy,
          mtimeNs: mtimeNs.toString(),
          size: size.toString(),
        };
        dirty.delete(row.path);
        oversized.delete(row.path);
      } else {
        // Offline divergence: server copy wins canonical path; local draft saved as conflict copy.
        const conflictPath = await uniqueConflictPath(row.path);
        const written = await bundle.writeFromSync(row.path, remoteContent);
        if (!stillValid()) return;
        await bundle.writeFromSync(conflictPath, diskText);
        if (!stillValid()) return;
        state.files[row.path] = {
          rev: row.rev,
          hash: row.hash,
          deleted: false,
          updatedBy: row.updatedBy,
          mtimeNs: written.mtimeNs.toString(),
          size: written.size.toString(),
        };
        dirty.delete(row.path);
        oversized.delete(row.path);
        dirty.set(conflictPath, nextDirtyGen++);
        pushReady = true;
      }
    }

    localNotesTs = latestTs;
    if (latestTs > serverNotesTs) serverNotesTs = latestTs;
    needPull = false;
    await saveState(dir, epoch);
  }

  /** Uploads one byte- and count-bounded batch of dirty notes. Returns true if a batch was sent. */
  async function pushOneBatch(c: ConvexClient, dir: string, epoch: number): Promise<boolean> {
    const stillValid = () => epoch === sessionEpoch && session.client() === c && activeDir === dir;
    const batchItems: UpsertBatchItem[] = [];
    const batchMeta = new Map<
      string,
      { gen: number; mtimeNs: string; size: string; item: UpsertBatchItem }
    >();
    let batchBytes = 0;

    for (const [relPath, gen] of [...dirty.entries()]) {
      if (batchItems.length >= MAX_UPSERT_BATCH) break;
      const tracked = state.files[relPath];
      const info = await bundle.statNote(relPath);
      if (!stillValid()) return false;

      if (!info) {
        oversized.delete(relPath);
        if (tracked && !tracked.deleted && tracked.rev > 0) {
          const subconceptId = bundle.subconceptIdFor(relPath) ?? undefined;
          const item: UpsertBatchItem = {
            path: relPath,
            expectedRev: tracked.rev,
            deleted: true,
            hash: "",
            words: 0,
            title: titleOf(relPath, ""),
            ...(subconceptId !== undefined ? { subconceptId } : {}),
            updatedAt: Date.now(),
          };
          batchItems.push(item);
          batchMeta.set(relPath, { gen, mtimeNs: "0", size: "0", item });
        } else {
          if (dirty.get(relPath) === gen) dirty.delete(relPath);
        }
        continue;
      }

      if (info.size > BigInt(MAX_NOTE_BYTES)) {
        oversized.set(relPath, {
          path: relPath,
          bytes: Number(info.size),
          limitBytes: MAX_NOTE_BYTES,
        });
        if (dirty.get(relPath) === gen) dirty.delete(relPath);
        continue;
      }

      const text = await bundle.read(relPath);
      if (!stillValid()) return false;
      if (text === null) continue;
      const bytes = Buffer.byteLength(text, "utf8");
      if (bytes > MAX_NOTE_BYTES) {
        oversized.set(relPath, { path: relPath, bytes, limitBytes: MAX_NOTE_BYTES });
        if (dirty.get(relPath) === gen) dirty.delete(relPath);
        continue;
      }
      oversized.delete(relPath);

      const mtimeStr = info.mtimeNs.toString();
      const sizeStr = info.size.toString();
      if (await bundle.isUntouchedStarter(relPath, text)) {
        if (!stillValid()) return false;
        if (!tracked || tracked.rev === 0 || tracked.deleted) {
          state.files[relPath] = {
            rev: tracked?.rev ?? 0,
            hash: tracked?.hash ?? "",
            deleted: tracked?.deleted ?? false,
            updatedBy: tracked?.updatedBy ?? "",
            mtimeNs: mtimeStr,
            size: sizeStr,
            starter: true,
          };
          if (dirty.get(relPath) === gen) dirty.delete(relPath);
          continue;
        }
      }

      const hash = sha256(text);
      if (tracked && !tracked.deleted && tracked.hash === hash) {
        tracked.mtimeNs = mtimeStr;
        tracked.size = sizeStr;
        delete tracked.starter;
        if (dirty.get(relPath) === gen) dirty.delete(relPath);
        continue;
      }

      // Stop adding to this batch if it would exceed 256 KiB (always allowing a single note up to 512 KiB).
      if (batchItems.length > 0 && batchBytes + bytes > MAX_MULTI_BATCH_BYTES) break;

      const subconceptId = bundle.subconceptIdFor(relPath) ?? undefined;
      const item: UpsertBatchItem = {
        path: relPath,
        expectedRev: tracked?.rev ?? 0,
        deleted: false,
        hash,
        words: playerWords(splitFrontmatter(text).body),
        title: titleOf(relPath, text),
        ...(subconceptId !== undefined ? { subconceptId } : {}),
        updatedAt: Math.round(Number(info.mtimeNs / 1_000_000n)),
        content: text,
      };
      batchBytes += bytes;
      batchItems.push(item);
      batchMeta.set(relPath, { gen, mtimeNs: mtimeStr, size: sizeStr, item });
    }

    if (batchItems.length === 0) {
      await saveState(dir, epoch);
      return false;
    }

    let response: FunctionReturnType<typeof api.notes.upsertBatch>;
    try {
      response = await c.mutation(api.notes.upsertBatch, {
        deviceId: session.deviceId,
        items: batchItems,
      });
    } catch (error) {
      if (errorCode(error) === "bad-input" || errorCode(error) === "note-too-large") {
        // Drop offending paths from the outbox so they never loop forever.
        for (const [relPath, meta] of batchMeta) {
          if (dirty.get(relPath) === meta.gen) dirty.delete(relPath);
        }
        lastError = serverError(error).message;
        return false;
      }
      throw error;
    }
    if (!stillValid()) return false;

    let hadConflict = false;
    for (const res of response.results) {
      const meta = batchMeta.get(res.path);
      if (!meta) continue;
      if (res.status === "ok" || res.status === "noop") {
        if (meta.item.deleted) {
          state.files[res.path] = {
            rev: res.rev,
            hash: "",
            deleted: true,
            updatedBy: session.deviceId,
            mtimeNs: "0",
            size: "0",
          };
        } else {
          state.files[res.path] = {
            rev: res.rev,
            hash: meta.item.hash,
            deleted: false,
            updatedBy: session.deviceId,
            mtimeNs: meta.mtimeNs,
            size: meta.size,
          };
        }
        if (dirty.get(res.path) === meta.gen) dirty.delete(res.path);
      } else {
        hadConflict = true;
      }
    }

    const prevTs = resolvedTs(response.prevNotesTs);
    const nextTs = resolvedTs(response.notesTs);
    if (!hadConflict && prevTs === localNotesTs && nextTs > localNotesTs) {
      localNotesTs = nextTs;
      if (nextTs > serverNotesTs) serverNotesTs = nextTs;
    } else if (hadConflict || nextTs > localNotesTs) {
      needPull = true;
    }
    await saveState(dir, epoch);
    return true;
  }

  function runSync(): Promise<void> {
    const epoch = sessionEpoch;
    const c = session.client();
    const owner = activePlayer;
    const dir = activeDir;
    if (!c || !owner || !dir || pausedDifferentAccount || !session.connected()) {
      return Promise.resolve();
    }
    if (syncingEpoch === epoch) {
      syncAgain = true;
      return inFlightSync ?? Promise.resolve();
    }
    syncingEpoch = epoch;
    const stillValid = () =>
      epoch === sessionEpoch &&
      session.client() === c &&
      activePlayer === owner &&
      activeDir === dir &&
      !pausedDifferentAccount;

    broadcastStatus();
    const run = (async () => {
      try {
        do {
          syncAgain = false;
          while (stillValid() && session.connected()) {
            // 1. Always pull before pushing (takeover + multi-device convergence).
            if (needPull || serverNotesTs > localNotesTs) {
              await pullChanges(c, dir, epoch);
              continue;
            }
            // 2. Reconcile disk once after startup/reconnect to pick up offline/external edits.
            if (needReconcile) {
              await reconcileDisk(epoch);
              needReconcile = false;
              continue;
            }
            // 3. Push dirty notes once their debounce has elapsed or been flushed.
            if (dirty.size > 0 && pushReady) {
              const pushed = await pushOneBatch(c, dir, epoch);
              if (!pushed && dirty.size === 0) pushReady = false;
              continue;
            }
            break;
          }
        } while (syncAgain && stillValid() && session.connected());

        if (stillValid()) {
          lastError = null;
          retryAttempt = 0;
          if (retryTimer) {
            clearTimeout(retryTimer);
            retryTimer = null;
          }
        }
      } catch (error) {
        if (!stillValid()) return;
        lastError = serverError(error).message;
        console.error("Notes sync failed:", error);
        if (!retryTimer) {
          const delay = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** retryAttempt);
          retryAttempt += 1;
          retryTimer = setTimeout(() => {
            retryTimer = null;
            if (epoch === sessionEpoch) void runSync();
          }, delay);
        }
      } finally {
        if (syncingEpoch === epoch) {
          syncingEpoch = null;
          inFlightSync = null;
        }
        if (epoch === sessionEpoch) broadcastStatus();
      }
    })();
    inFlightSync = run;
    return run;
  }

  async function onPlayerChanged(next: SignedInPlayer | null): Promise<void> {
    sessionEpoch += 1;
    const epoch = sessionEpoch;
    syncingEpoch = null;
    syncAgain = false;
    inFlightSync = null;
    clearTimers();
    dirty.clear();
    oversized.clear();
    lastError = null;
    retryAttempt = 0;
    pushReady = false;
    activePlayer = next;
    activeDir = next ? session.accountDir() : null;
    pausedDifferentAccount = false;
    state = emptyState();
    localNotesTs = 0n;
    serverNotesTs = 0n;
    needPull = false;
    needReconcile = false;
    syncPartnerLatestSubscription();

    if (!next || !activeDir) {
      broadcastStatus();
      return;
    }

    // Shared-machine ownership rule: the first account to sign in claims this notes folder;
    // any other account signing in on the same folder pauses notes sync without touching disk.
    const ownerDoc = (await readJson(ownerFile, NotesOwnerSchema)) ?? { owners: {} };
    if (epoch !== sessionEpoch) return;
    const currentOwner = ownerDoc.owners[bundle.realRoot];
    if (!currentOwner) {
      ownerDoc.owners[bundle.realRoot] = next.accountKey;
      await writeJson(ownerFile, ownerDoc);
      if (epoch !== sessionEpoch) return;
    } else if (currentOwner !== next.accountKey) {
      pausedDifferentAccount = true;
      broadcastStatus();
      return;
    }

    state =
      (await readJson(join(activeDir, "notes-sync.json"), NotesSyncStateSchema)) ?? emptyState();
    if (epoch !== sessionEpoch) return;
    localNotesTs = parseBigInt(state.lastNotesTs);
    const headTs = session.head()?.notesTs;
    serverNotesTs = headTs !== undefined ? resolvedTs(headTs) : localNotesTs;
    needPull = true;
    needReconcile = true;
    broadcastStatus();
    void runSync();
  }

  const offPlayer = session.onPlayerChange((p) => void onPlayerChanged(p));
  const offHead = session.onHeadChange((head) => {
    if (!activePlayer || pausedDifferentAccount) return;
    const headTs = resolvedTs(head.notesTs);
    if (headTs > serverNotesTs) serverNotesTs = headTs;
    if (headTs > localNotesTs) {
      broadcastStatus();
      void runSync();
    }
  });
  const offConn = session.onConnectionChange((isConnected) => {
    if (!activePlayer) return;
    if (isConnected && !pausedDifferentAccount) {
      retryAttempt = 0;
      needPull = true;
      needReconcile = true;
      void runSync();
    }
    broadcastStatus();
  });
  const offLocalWrite = bundle.onLocalWrite((relPath) => {
    markDirty(relPath, false);
  });

  const onResume = () => {
    if (!activePlayer || pausedDifferentAccount) return;
    needPull = true;
    needReconcile = true;
    void runSync();
  };
  powerMonitor.on("resume", onResume);

  // If the player was already signed in before openNotesSync ran, activate right away.
  if (session.player()) void onPlayerChanged(session.player());

  return {
    onExternalChange(paths) {
      if (!activePlayer || pausedDifferentAccount) return;
      // An inactive computer never originates new pushes from external edits while passive.
      if (canPushCheck && !canPushCheck()) return;
      if (paths === null) {
        needReconcile = true;
        pushReady = true;
        void runSync();
        return;
      }
      for (const rel of paths) markDirty(rel, false);
    },

    pendingCount: () => dirty.size,

    async pullNow() {
      if (!activePlayer || pausedDifferentAccount) return;
      needPull = true;
      await runSync();
    },

    async flushNow() {
      if (!activePlayer || pausedDifferentAccount) return;
      if (debounceTimer) clearTimeout(debounceTimer);
      if (maxWaitTimer) clearTimeout(maxWaitTimer);
      debounceTimer = maxWaitTimer = null;
      if (dirty.size > 0) pushReady = true;
      if (dirty.size > 0 || inFlightSync) await runSync();
    },

    setCanPush(check) {
      canPushCheck = check;
    },

    close() {
      sessionEpoch += 1;
      clearTimers();
      unsubscribePartnerLatest?.();
      unsubscribePartnerLatest = null;
      offPlayer();
      offHead();
      offConn();
      offLocalWrite();
      powerMonitor.off("resume", onResume);
      bundle.setBeforeLocalWrite(null);
    },

    handlers: {
      getNotesSyncStatus: async () => currentStatus(),

      async listPartnerNotes() {
        const c = session.client();
        if (!c || !activePlayer) return null;
        try {
          const rows = await c.query(api.notes.partnerList, {});
          return buildPartnerTree(rows);
        } catch (error) {
          console.error("Listing partner notes failed:", error);
          return null;
        }
      },

      async readPartnerNote(path) {
        const clean = PartnerPathSchema.parse(path);
        const c = session.client();
        if (!c || !activePlayer) return null;
        try {
          const row = await c.query(api.notes.partnerRead, { path: clean });
          return row?.content ?? null;
        } catch (error) {
          console.error("Reading partner note failed:", error);
          return null;
        }
      },

      async watchPartnerLatest(active) {
        const on = z.boolean().parse(active);
        const prev = partnerLatestWatchers;
        partnerLatestWatchers = Math.max(0, partnerLatestWatchers + (on ? 1 : -1));
        if (
          (prev === 0 && partnerLatestWatchers > 0) ||
          (prev > 0 && partnerLatestWatchers === 0)
        ) {
          syncPartnerLatestSubscription();
        }
        return partnerLatestValue;
      },
    },
  };
}
