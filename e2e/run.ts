// Runs the end-to-end suites: the CPU-bound drill suite and the network-bound AI host suite
// run side by side with buffered output so their logs never interleave, then the app suite
// rebuilds out/ and drives the Electron window, then the pair suite drives two windows against a
// local Convex backend, then the account suite drives the account screens against one, then the
// games suite plays ranked games against one. Fails if any suite fails.

interface SuiteResult {
  name: string;
  code: number;
  seconds: number;
  stdout: string;
  stderr: string;
}

async function runBuffered(name: string, script: string): Promise<SuiteResult> {
  const started = performance.now();
  const proc = Bun.spawn(["bun", "run", script], { stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { name, code, seconds: (performance.now() - started) / 1000, stdout, stderr };
}

function printBuffered(r: SuiteResult): void {
  const status = r.code === 0 ? "PASS" : `FAIL (exit ${r.code})`;
  console.log(`\n=== ${r.name} [${status}, ${r.seconds.toFixed(1)}s] ===`);
  if (r.stdout) process.stdout.write(r.stdout.endsWith("\n") ? r.stdout : `${r.stdout}\n`);
  if (r.stderr) process.stderr.write(r.stderr.endsWith("\n") ? r.stderr : `${r.stderr}\n`);
}

const totalStarted = performance.now();
console.log("Running test:e2e:drills and test:e2e:host in parallel...");
const parallelStarted = performance.now();
const [drills, host] = await Promise.all([
  runBuffered("test:e2e:drills", "test:e2e:drills"),
  runBuffered("test:e2e:host", "test:e2e:host"),
]);
const parallelSeconds = (performance.now() - parallelStarted) / 1000;

printBuffered(drills);
printBuffered(host);

if (drills.code !== 0 || host.code !== 0) {
  process.exit(drills.code !== 0 ? drills.code : host.code);
}

console.log("\n=== test:e2e:app ===");
const appStarted = performance.now();
const appProc = Bun.spawn(["bun", "run", "test:e2e:app"], {
  stdout: "inherit",
  stderr: "inherit",
});
const appCode = await appProc.exited;
const appSeconds = (performance.now() - appStarted) / 1000;

// Pair sync: two app instances against a local Convex backend. Also rebuilds out/, so it runs
// after the app suite rather than beside it.
console.log("\n=== test:e2e:pair ===");
const pairStarted = performance.now();
const pairProc = Bun.spawn(["bun", "run", "test:e2e:pair"], {
  stdout: "inherit",
  stderr: "inherit",
});
const pairCode = await pairProc.exited;
const pairSeconds = (performance.now() - pairStarted) / 1000;

// The account screens: also rebuilds out/, so it runs last.
console.log("\n=== test:e2e:account ===");
const accountStarted = performance.now();
const accountProc = Bun.spawn(["bun", "run", "test:e2e:account"], {
  stdout: "inherit",
  stderr: "inherit",
});
const accountCode = await accountProc.exited;
const accountSeconds = (performance.now() - accountStarted) / 1000;

// Ranked games, reviews and weekly drops: also rebuilds out/.
console.log("\n=== test:e2e:games ===");
const gamesStarted = performance.now();
const gamesProc = Bun.spawn(["bun", "run", "test:e2e:games"], {
  stdout: "inherit",
  stderr: "inherit",
});
const gamesCode = await gamesProc.exited;
const gamesSeconds = (performance.now() - gamesStarted) / 1000;
const totalSeconds = (performance.now() - totalStarted) / 1000;

console.log(
  `\nE2E summary: drills ${drills.seconds.toFixed(1)}s, host ${host.seconds.toFixed(1)}s (parallel ${parallelSeconds.toFixed(1)}s), app ${appSeconds.toFixed(1)}s, pair ${pairSeconds.toFixed(1)}s, account ${accountSeconds.toFixed(1)}s, games ${gamesSeconds.toFixed(1)}s, total ${totalSeconds.toFixed(1)}s`,
);
process.exit([appCode, pairCode, accountCode, gamesCode].find((code) => code !== 0) ?? 0);
