// One Python interpreter: a worker thread that runs Pyodide and harness jobs one at a time.
// The pool (pool.ts) starts one worker in "snapshot" mode to boot Pyodide with the harness loaded
// and hand back its memory, then starts every interpreter from that snapshot. Python can be
// stopped from outside without a message: the pool writes SIGINT into the shared interrupt
// buffer, and kills the thread when that is not enough.
import { parentPort, workerData } from "node:worker_threads";
import { loadPyodide, type PyodideAPI } from "pyodide";
import type { WorkerInit, WorkerReply, WorkerRequest } from "./protocol";

const init = workerData as WorkerInit;
const port = parentPort;
if (!port) throw new Error("worker.ts must run as a worker thread");

/** The Emscripten parts of Pyodide that the public API does not type. */
interface EmscriptenParts {
  SOCKFS: { createSocket: (...args: unknown[]) => unknown };
  FS: { ErrnoError: new (errno: number) => Error };
  ERRNO_CODES: Record<string, number>;
  HEAP8: Uint8Array;
}

function emscripten(pyodide: PyodideAPI): EmscriptenParts {
  const module: unknown = Reflect.get(pyodide, "_module");
  const ok =
    typeof module === "object" &&
    module !== null &&
    "SOCKFS" in module &&
    "FS" in module &&
    "ERRNO_CODES" in module &&
    "HEAP8" in module;
  if (!ok) throw new Error("Pyodide's Emscripten module has changed shape");
  return module as EmscriptenParts;
}

const quiet = { stdin: () => null, stdout: () => {}, stderr: () => {} };

/** Writes the harness and the checker's runner to /prepair and imports the harness. */
function loadHarness(pyodide: PyodideAPI): void {
  pyodide.FS.mkdirTree("/prepair");
  pyodide.FS.writeFile("/prepair/pyrun.py", init.python.pyrun);
  pyodide.FS.writeFile("/prepair/harness.py", init.python.harness);
  pyodide.runPython("import sys; sys.path.append('/prepair'); import harness");
}

/**
 * Closes the doors out of Python. It sees an in-memory file system only; sockets are refused at
 * Emscripten's socket layer, which every Python networking call goes through; stdin is empty, so
 * input() raises EOFError; the `js` and `pyodide_js` modules are unregistered, and Pyodide's own
 * Python packages, its bridges into this thread's JavaScript, can no longer be imported
 * (harness.block_runtime_modules). Done after a snapshot loads, since none of it is in memory.
 */
function closeDoors(pyodide: PyodideAPI): (job: string) => string {
  const interrupt = new Uint8Array(init.interrupt);
  const parts = emscripten(pyodide);
  const unreachable = parts.ERRNO_CODES.ENETUNREACH ?? 40;
  parts.SOCKFS.createSocket = () => {
    throw new parts.FS.ErrnoError(unreachable);
  };
  const handle: unknown = pyodide.runPython("import harness; harness.handle");
  if (typeof handle !== "function") throw new Error("harness.handle is not callable");
  pyodide.unregisterJsModule("js");
  pyodide.unregisterJsModule("pyodide_js");
  // `import __main__` must not lead to the harness either.
  pyodide.runPython(
    "harness.block_runtime_modules()\nfor _n in ('harness', 'sys', '_n'):\n    globals().pop(_n, None)",
  );
  return (job) => {
    // Set again before every job: in an interpreter started from a snapshot, the setting does
    // not survive the first job, and the next infinite loop could then not be interrupted.
    pyodide.setInterruptBuffer(interrupt);
    return String(handle(job));
  };
}

function reply(message: WorkerReply): void {
  port?.postMessage(message);
}

async function makeSnapshot(): Promise<void> {
  const pyodide = await loadPyodide({
    env: { PYTHONHASHSEED: init.hashSeed },
    _makeSnapshot: true,
    ...quiet,
  });
  loadHarness(pyodide);
  const bytes = pyodide.makeMemorySnapshot();
  const shared = new SharedArrayBuffer(bytes.length);
  new Uint8Array(shared).set(bytes);
  reply({ type: "snapshot", snapshot: shared });
}

async function serve(): Promise<void> {
  const started = performance.now();
  const pyodide = init.snapshot
    ? await loadPyodide({ _loadSnapshot: new Uint8Array(init.snapshot), ...quiet })
    : await loadPyodide({ env: { PYTHONHASHSEED: init.hashSeed }, ...quiet });
  if (!init.snapshot) loadHarness(pyodide);
  const handle = closeDoors(pyodide);
  const parts = emscripten(pyodide);
  reply({ type: "ready", bootMs: performance.now() - started });
  port?.on("message", (request: WorkerRequest) => {
    try {
      const result: unknown = JSON.parse(handle(JSON.stringify(request.job)));
      reply({ type: "result", id: request.id, result, memoryBytes: parts.HEAP8.length });
    } catch (error) {
      // Only a broken runtime gets here (the harness catches everything else), such as
      // Pyodide's fatal error after the WebAssembly stack overflows. The pool discards us.
      reply({ type: "crashed", id: request.id, message: String(error).split("\n")[0] ?? "" });
    }
  });
}

(init.mode === "snapshot" ? makeSnapshot() : serve()).catch((error: unknown) =>
  reply({ type: "failed", message: String(error) }),
);
