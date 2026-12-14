// A pool of Python interpreters, each a worker thread running Pyodide (worker.ts).
// Work runs in sessions: a sequence of jobs on one interpreter, such as every hidden test of one
// submission. A session that runs player code gets a fresh interpreter and discards it after, so
// nothing one submission does to Python can reach the next. That stays cheap because the pool
// boots Pyodide once, takes a memory snapshot with the harness loaded (optionally cached on disk
// under snapshotCacheDir), and starts every interpreter from it (about 50 to 120 ms instead of
// about a second), with a few kept booted as spares. The pool starts lazily on first warm() or
// session() call so reading the attempt log never boots Python.
// Every job has a deadline: the pool interrupts Python at the deadline and kills the thread if the
// interrupt does not end the job (a bare `except:` can swallow it). An interpreter that was
// interrupted, crashed or grew its memory past MEMORY_LIMIT is replaced. Sessions run in lanes:
// "graded" (marking) has `size` slots and "scratch" (the player's Run button) has its own one,
// so a run never waits behind marking or makes marking wait. A session can be cancelled, which
// kills its interpreter.
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { Worker } from "node:worker_threads";
import pyodidePkg from "pyodide/package.json";
import type { HarnessJob, PythonSources, WorkerInit, WorkerReply } from "./protocol";

/** How long an interrupted job has to stop before its thread is killed. */
const KILL_GRACE_MS = 1000;
/** An interpreter whose WebAssembly memory grew past this is replaced after its job. */
const MEMORY_LIMIT = 256 * 1024 * 1024;
/** Boot time allowed before a worker counts as failed. */
const BOOT_TIMEOUT_MS = 60_000;
/**
 * The worker thread's JavaScript stack. Every Python call runs on it as WebAssembly frames, and
 * Node's default of 4 MB overflows, killing the runtime, before Python's own stack check raises
 * RecursionError: at about 3,000 frames of recursion through `lru_cache` or `__eq__`. With 256 MB
 * Python's check always comes first. Node and Electron honour it; Bun ignores it.
 */
const STACK_MB = 256;
/** How often an interrupt is raised again while Python has not stopped. */
const INTERRUPT_REPEAT_MS = 100;
/** SIGINT, as Pyodide's interrupt buffer expects it. */
const SIGINT = 2;
const HASH_SEED = "1";
const SNAPSHOT_MAGIC = Buffer.from("PRSNAP01", "ascii");
const SNAPSHOT_DIGEST_BYTES = 32;
const SNAPSHOT_HEADER_BYTES = SNAPSHOT_MAGIC.length + SNAPSHOT_DIGEST_BYTES;
const SNAPSHOT_PREFIX = "pyodide-snapshot-";
const SNAPSHOT_SUFFIX = ".bin";

/** What one job came to. `timeout` means the deadline passed, whether or not Python stopped. */
export type JobOutcome = (
  | { status: "done"; result: unknown }
  /** `partial` is what the job reported after the interrupt, such as the output so far. */
  | { status: "timeout"; killed: boolean; partial: unknown }
  | { status: "crashed"; message: string }
  | { status: "harness"; message: string }
  /** The session was cancelled and its interpreter killed. */
  | { status: "cancelled" }
) & {
  /** From sending the job to its end, not counting the interpreter's boot. */
  ms: number;
};

/** Runs one job in the session's interpreter, replacing it first if the last job broke it. */
export type RunJob = (job: HarnessJob, timeoutMs: number) => Promise<JobOutcome>;

export type Lane = "graded" | "scratch";

export interface SessionOptions {
  /** Default "graded". */
  lane?: Lane;
  /** Aborting it kills the session's interpreter; jobs then end as "cancelled". */
  signal?: AbortSignal;
}

export interface PoolOptions {
  /** worker.ts under Bun or Node, or the bundled worker chunk under electron-vite. */
  workerPath: string | URL;
  python: PythonSources;
  /** Most graded sessions at once. The scratch lane has one more. */
  size: number;
  /** Booted interpreters kept waiting, so a session rarely waits for a boot. */
  spares: number;
  /** Optional folder for caching the Pyodide memory snapshot across launches. */
  snapshotCacheDir?: string | undefined;
}

interface LoadedSnapshot {
  buffer: SharedArrayBuffer | null;
  fromCache: boolean;
}

type Reply = WorkerReply | { type: "exit" };

/** Starts a worker and resolves with its first reply of one of `types`. */
function startWorker(
  options: PoolOptions,
  init: WorkerInit,
  types: readonly WorkerReply["type"][],
): { worker: Worker; first: Promise<WorkerReply> } {
  const worker = new Worker(options.workerPath, {
    workerData: init,
    resourceLimits: { stackSizeMb: STACK_MB },
  });
  worker.unref();
  const first = new Promise<WorkerReply>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error("The Python runtime took too long to start"));
      void worker.terminate();
    }, BOOT_TIMEOUT_MS);
    const onMessage = (reply: WorkerReply) => {
      if (reply.type === "failed") {
        clearTimeout(timer);
        reject(new Error(`The Python runtime failed to start: ${reply.message}`));
      } else if (types.includes(reply.type)) {
        clearTimeout(timer);
        worker.off("message", onMessage);
        resolve(reply);
      }
    };
    worker.on("message", onMessage);
    worker.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    worker.once("exit", () => {
      clearTimeout(timer);
      reject(new Error("The Python runtime stopped while starting"));
    });
  });
  return { worker, first };
}

/** Computes the cache filename for the current Pyodide, V8, harness and hash seed. */
function snapshotCachePath(cacheDir: string, python: PythonSources): string {
  const key = createHash("sha256")
    .update(pyodidePkg.version)
    .update("\0")
    .update(process.versions.v8 ?? "")
    .update("\0")
    .update(process.platform)
    .update("\0")
    .update(process.arch)
    .update("\0")
    .update(HASH_SEED)
    .update("\0")
    .update(python.pyrun)
    .update("\0")
    .update(python.harness)
    .digest("hex")
    .slice(0, 16);
  return join(cacheDir, `${SNAPSHOT_PREFIX}${key}${SNAPSHOT_SUFFIX}`);
}

/** Reads and checksum-verifies a cached snapshot, removing corrupt or truncated files. */
async function readCachedSnapshot(cachePath: string): Promise<SharedArrayBuffer | null> {
  let raw: Buffer;
  try {
    raw = await readFile(cachePath);
  } catch {
    return null;
  }
  if (raw.byteLength <= SNAPSHOT_HEADER_BYTES) {
    await rm(cachePath, { force: true }).catch(() => {});
    return null;
  }
  if (!raw.subarray(0, SNAPSHOT_MAGIC.length).equals(SNAPSHOT_MAGIC)) {
    await rm(cachePath, { force: true }).catch(() => {});
    return null;
  }
  const expected = raw.subarray(SNAPSHOT_MAGIC.length, SNAPSHOT_HEADER_BYTES);
  const payload = raw.subarray(SNAPSHOT_HEADER_BYTES);
  const actual = createHash("sha256").update(payload).digest();
  if (!actual.equals(expected)) {
    await rm(cachePath, { force: true }).catch(() => {});
    return null;
  }
  const shared = new SharedArrayBuffer(payload.byteLength);
  new Uint8Array(shared).set(payload);
  return shared;
}

/** Atomically writes the snapshot with its checksum and drops older cache files. */
async function writeCachedSnapshot(
  cacheDir: string,
  cachePath: string,
  shared: SharedArrayBuffer,
): Promise<void> {
  try {
    await mkdir(cacheDir, { recursive: true });
    const payload = Buffer.from(shared);
    const digest = createHash("sha256").update(payload).digest();
    const temp = join(cacheDir, `.${basename(cachePath)}.${randomUUID()}.tmp`);
    try {
      await writeFile(temp, [SNAPSHOT_MAGIC, digest, payload]);
      await rename(temp, cachePath);
    } finally {
      await rm(temp, { force: true }).catch(() => {});
    }
    const current = basename(cachePath);
    const entries = await readdir(cacheDir);
    await Promise.all(
      entries
        .filter(
          (name) =>
            name.startsWith(SNAPSHOT_PREFIX) && name.endsWith(SNAPSHOT_SUFFIX) && name !== current,
        )
        .map((name) => rm(join(cacheDir, name), { force: true }).catch(() => {})),
    );
  } catch {
    // Caching is best-effort; a failed cache write must not break execution.
  }
}

/** Boots Pyodide once with the harness loaded and returns its memory, shared, or null. */
async function makeSnapshot(options: PoolOptions): Promise<SharedArrayBuffer | null> {
  const init: WorkerInit = {
    mode: "snapshot",
    python: options.python,
    interrupt: new SharedArrayBuffer(1),
    hashSeed: HASH_SEED,
    snapshot: null,
  };
  const { worker, first } = startWorker(options, init, ["snapshot"]);
  try {
    const reply = await first;
    return reply.type === "snapshot" ? reply.snapshot : null;
  } catch {
    // Interpreters then boot the slow way, which still works.
    return null;
  } finally {
    void worker.terminate();
  }
}

/** Loads the snapshot from disk if cached and valid, else builds and caches it. */
async function loadOrMakeSnapshot(options: PoolOptions): Promise<LoadedSnapshot> {
  const cacheDir = options.snapshotCacheDir;
  const cachePath = cacheDir ? snapshotCachePath(cacheDir, options.python) : null;
  if (cachePath) {
    const cached = await readCachedSnapshot(cachePath);
    if (cached) return { buffer: cached, fromCache: true };
  }
  const fresh = await makeSnapshot(options);
  if (fresh && cacheDir && cachePath) {
    void writeCachedSnapshot(cacheDir, cachePath, fresh);
  }
  return { buffer: fresh, fromCache: false };
}

class Interpreter {
  readonly interrupt = new SharedArrayBuffer(1);
  readonly ready: Promise<void>;
  /** False once the interpreter must not run another job. */
  usable = true;
  private worker: Worker | null = null;
  private nextId = 0;
  private pending: ((reply: Reply) => void) | null = null;

  constructor(
    options: PoolOptions,
    snapshot: Promise<LoadedSnapshot>,
    onCacheRejected: () => Promise<LoadedSnapshot>,
  ) {
    this.ready = snapshot.then((loaded) =>
      this.startWithFallback(options, loaded, onCacheRejected),
    );
    // Rejections reach whoever awaits `ready`; this only stops Node reporting them twice.
    this.ready.catch(() => {
      this.usable = false;
    });
  }

  private async startWithFallback(
    options: PoolOptions,
    loaded: LoadedSnapshot,
    onCacheRejected: () => Promise<LoadedSnapshot>,
  ): Promise<void> {
    try {
      await this.start(options, loaded.buffer);
    } catch (error) {
      if (!loaded.fromCache || !this.usable) throw error;
      // The cached snapshot did not load cleanly in this runtime: rebuild once and retry.
      const rebuilt = await onCacheRejected();
      await this.start(options, rebuilt.buffer);
    }
  }

  private async start(options: PoolOptions, snapshot: SharedArrayBuffer | null): Promise<void> {
    if (!this.usable) throw new Error("The interpreter was discarded before it started");
    const init: WorkerInit = {
      mode: "interpreter",
      python: options.python,
      interrupt: this.interrupt,
      hashSeed: HASH_SEED,
      snapshot,
    };
    const { worker, first } = startWorker(options, init, ["ready"]);
    this.worker = worker;
    worker.on("message", (reply: WorkerReply) => {
      if (reply.type === "result" || reply.type === "crashed") this.pending?.(reply);
    });
    worker.on("error", () => this.pending?.({ type: "exit" }));
    worker.on("exit", () => {
      this.usable = false;
      this.pending?.({ type: "exit" });
    });
    await first;
  }

  async run(job: HarnessJob, timeoutMs: number): Promise<JobOutcome> {
    await this.ready;
    const worker = this.worker;
    if (!worker || !this.usable)
      return { status: "crashed", message: "The interpreter is gone", ms: 0 };
    const flag = new Uint8Array(this.interrupt);
    Atomics.store(flag, 0, 0);
    const id = this.nextId++;
    const started = performance.now();
    let fired = false;
    let killed = false;
    const reply = await new Promise<Reply>((resolve) => {
      let repeat: ReturnType<typeof setInterval> | undefined;
      const interruptTimer = setTimeout(() => {
        fired = true;
        // Pyodide now and then drops an interrupt; raising it again until Python stops costs
        // nothing and saves the output a kill would lose.
        Atomics.store(flag, 0, SIGINT);
        repeat = setInterval(() => Atomics.store(flag, 0, SIGINT), INTERRUPT_REPEAT_MS);
      }, timeoutMs);
      const killTimer = setTimeout(() => {
        killed = true;
        void this.kill();
      }, timeoutMs + KILL_GRACE_MS);
      this.pending = (r) => {
        clearTimeout(interruptTimer);
        clearInterval(repeat);
        clearTimeout(killTimer);
        this.pending = null;
        resolve(r);
      };
      worker.postMessage({ id, job });
    });
    const ms = performance.now() - started;
    if (fired) {
      // A pending interrupt could land in the next job, so this interpreter is done.
      this.usable = false;
      return {
        status: "timeout",
        killed,
        partial: reply.type === "result" ? reply.result : null,
        ms,
      };
    }
    if (reply.type === "exit") {
      this.usable = false;
      return { status: "crashed", message: "The Python runtime stopped", ms };
    }
    if (reply.type === "crashed") {
      this.usable = false;
      return { status: "crashed", message: reply.message, ms };
    }
    if (reply.type !== "result") return { status: "crashed", message: "Unexpected reply", ms };
    if (reply.memoryBytes > MEMORY_LIMIT) this.usable = false;
    const result = reply.result;
    if (typeof result === "object" && result !== null && "harnessError" in result) {
      this.usable = false;
      return { status: "harness", message: String(result.harnessError), ms };
    }
    return { status: "done", result, ms };
  }

  async kill(): Promise<void> {
    this.usable = false;
    await this.worker?.terminate();
  }
}

export class PythonPool {
  private snapshot: Promise<LoadedSnapshot> | null = null;
  private rebuilt: Promise<LoadedSnapshot> | null = null;
  /** Booted and never used. */
  private readonly idle: Interpreter[] = [];
  /** Used by content sessions only, so still clean enough for another content session. */
  private readonly warmInterpreters: Interpreter[] = [];
  private readonly lanes: Record<Lane, { limit: number; active: number; waiting: (() => void)[] }>;
  private closed = false;

  constructor(private readonly options: PoolOptions) {
    this.lanes = {
      graded: { limit: options.size, active: 0, waiting: [] },
      scratch: { limit: 1, active: 0, waiting: [] },
    };
  }

  private ensureSnapshot(): Promise<LoadedSnapshot> {
    this.snapshot ??= loadOrMakeSnapshot(this.options);
    return this.snapshot;
  }

  /** Drops an unusable disk snapshot and rebuilds it once for all waiting interpreters. */
  private rebuildSnapshot(): Promise<LoadedSnapshot> {
    if (!this.rebuilt) {
      const cacheDir = this.options.snapshotCacheDir;
      const cachePath = cacheDir ? snapshotCachePath(cacheDir, this.options.python) : null;
      this.rebuilt = (async (): Promise<LoadedSnapshot> => {
        if (cachePath) await rm(cachePath, { force: true }).catch(() => {});
        const fresh = await makeSnapshot(this.options);
        if (fresh && cacheDir && cachePath) {
          void writeCachedSnapshot(cacheDir, cachePath, fresh);
        }
        return { buffer: fresh, fromCache: false };
      })();
      this.snapshot = this.rebuilt;
    }
    return this.rebuilt;
  }

  /** Starts loading the snapshot and spare interpreters ahead of the first Python run. */
  warm(): void {
    if (this.closed) return;
    this.ensureSnapshot();
    this.topUp();
  }

  /** Keeps `spares` booted interpreters waiting. */
  private topUp(): void {
    while (!this.closed && this.idle.length < this.options.spares) {
      const fresh = new Interpreter(this.options, this.ensureSnapshot(), () =>
        this.rebuildSnapshot(),
      );
      this.idle.push(fresh);
      fresh.ready.catch(() => {
        const at = this.idle.indexOf(fresh);
        if (at >= 0) this.idle.splice(at, 1);
      });
    }
  }

  private take(trust: "player" | "content"): Interpreter {
    const found =
      (trust === "content" ? this.warmInterpreters.shift() : undefined) ??
      this.idle.shift() ??
      new Interpreter(this.options, this.ensureSnapshot(), () => this.rebuildSnapshot());
    this.topUp();
    return found;
  }

  /** Waits for a slot in the lane. A released slot passes straight to a waiter. */
  private async acquire(lane: Lane): Promise<void> {
    const l = this.lanes[lane];
    if (l.active < l.limit) {
      l.active += 1;
      return;
    }
    await new Promise<void>((resolve) => l.waiting.push(resolve));
  }

  private release(lane: Lane): void {
    const l = this.lanes[lane];
    const next = l.waiting.shift();
    if (next) next();
    else l.active -= 1;
  }

  /**
   * Runs `work` with one interpreter. `player` sessions run code the player wrote and always
   * get a fresh interpreter, which is discarded afterwards; `content` sessions run only content
   * from the repository and may reuse one.
   */
  async session<T>(
    trust: "player" | "content",
    work: (run: RunJob) => Promise<T>,
    options: SessionOptions = {},
  ): Promise<T> {
    if (this.closed) throw new Error("The Python pool is closed");
    const { lane = "graded", signal } = options;
    await this.acquire(lane);
    let current = this.take(trust);
    const cancel = () => void current.kill();
    signal?.addEventListener("abort", cancel);
    try {
      return await work(async (job, timeoutMs) => {
        if (signal?.aborted) return { status: "cancelled", ms: 0 };
        if (!current.usable) {
          void current.kill();
          current = this.take(trust);
        }
        try {
          const outcome = await current.run(job, timeoutMs);
          return signal?.aborted ? { status: "cancelled", ms: outcome.ms } : outcome;
        } catch (error) {
          // A cancel that lands while the interpreter boots fails its boot.
          if (signal?.aborted) return { status: "cancelled", ms: 0 };
          throw error;
        }
      });
    } finally {
      signal?.removeEventListener("abort", cancel);
      if (trust === "player" || !current.usable || this.closed || this.warmInterpreters.length >= 1)
        void current.kill();
      else this.warmInterpreters.push(current);
      this.release(lane);
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    await Promise.all(
      [...this.idle.splice(0), ...this.warmInterpreters.splice(0)].map((i) => i.kill()),
    );
  }
}
