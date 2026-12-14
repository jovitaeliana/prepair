// Runs jobs in scripts/content/pyrun.py, one isolated python3 process each, a few at a time.
import { mkdtempSync, rmSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import type { Binding } from "../../src/content/schema";

const RUNNER = join(import.meta.dir, "pyrun.py");
const JOB_SECONDS = 20;

export interface PyFile {
  path: string;
  code: string;
}

export interface Probe {
  expr: string;
  expected: string;
  at?: {
    file?: string | undefined;
    line: number;
    when?: string | undefined;
    /** "count" gives the number of hits, which may be 0. */
    hit?: number | "last" | "all" | "deepest" | "count" | undefined;
    moment: "before" | "after";
  };
}

export type Job =
  | { kind: "run"; files: PyFile[]; entry: string; probes: Probe[] }
  | {
      kind: "tests";
      files: PyFile[];
      single: boolean;
      /** Stop at the first failing test: enough for a solution that must fail. */
      stopAtFailure: boolean;
      forbidden: string[];
      tests: ({ setup?: string | undefined; call: string } & (
        | { expected: string }
        | { raises: string }
      ))[];
    }
  | {
      kind: "steps";
      code: string;
      setup?: string | undefined;
      call?: string | undefined;
      bind: Binding[];
      mode: "all" | "selected" | "draft";
      want?: {
        line: number;
        event?: "call" | undefined;
        when?: string | undefined;
        ask?: { expr: string; expected: string };
        result?: { expr: string };
      }[];
    }
  | { kind: "eval"; exprs: string[] };

const RunResult = z.object({
  stdout: z.string(),
  exception: z
    .object({
      type: z.string(),
      message: z.string(),
      file: z.string().nullable(),
      line: z.number().nullable(),
    })
    .nullable(),
  probes: z.array(
    z.union([
      z.object({ ok: z.boolean(), actual: z.string() }),
      z.object({ ok: z.literal(false), message: z.string() }),
    ]),
  ),
});

const TestsResult = z.object({
  tests: z.array(z.object({ ok: z.boolean(), detail: z.string() })),
  /** The forbidden names and keywords the solution uses. */
  forbidden: z.array(z.string()),
});

const EvalResult = z.object({
  results: z.array(z.object({ value: z.number().nullable(), repr: z.string() })),
});

/** A view's state as derived from a run: the shape depends on the binding, so it stays loose. */
const Derived = z.record(z.string(), z.unknown()).nullable();

export const RealStep = z.object({
  line: z.number(),
  event: z.literal("call").optional(),
  stack: z.array(z.object({ function: z.string(), line: z.number() })),
  views: z.array(Derived),
  returns: z.unknown().optional(),
  raises: z.string().optional(),
  ask: z.object({ ok: z.boolean(), actual: z.string() }).optional(),
  result: z.object({ value: z.unknown() }).optional(),
  /** Drafts only: what the step changed, for the caption. */
  hint: z.string().optional(),
});

const StepsResult = z.object({
  steps: z.array(RealStep),
  stdout: z.string(),
  exception: z.string().nullable(),
  error: z.string().nullable().optional(),
});

export type RunResult = z.infer<typeof RunResult>;
export type TestsResult = z.infer<typeof TestsResult>;
export type RealStep = z.infer<typeof RealStep>;
export type StepsResult = z.infer<typeof StepsResult>;

const limit = Math.max(2, availableParallelism());
let running = 0;
const waiting: (() => void)[] = [];

async function slot<T>(work: () => Promise<T>): Promise<T> {
  if (running >= limit) await new Promise<void>((resolve) => waiting.push(resolve));
  running += 1;
  try {
    return await work();
  } finally {
    running -= 1;
    waiting.shift()?.();
  }
}

/**
 * Runs one job in its own python3 process and directory. The environment holds only PATH and
 * PYTHONHASHSEED, so string hashing, and with it set order, is fixed by the seed. `-s -P` keep
 * the user's site-packages and the runner's own directory off the import path; `-I` would do
 * that too, but it also ignores PYTHONHASHSEED. The directory is removed here, even when the
 * job is killed for running too long.
 */
async function spawnJob(job: Job, seed: number): Promise<unknown> {
  return slot(async () => {
    const dir = mkdtempSync(join(tmpdir(), "prepair-check-"));
    try {
      const proc = Bun.spawn(["python3", "-s", "-P", RUNNER, dir], {
        stdin: new Blob([JSON.stringify(job)]),
        stdout: "pipe",
        stderr: "pipe",
        env: { PATH: process.env.PATH ?? "", PYTHONHASHSEED: String(seed) },
      });
      const timer = setTimeout(() => proc.kill("SIGKILL"), JOB_SECONDS * 1000);
      const [out, err, code] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited,
      ]);
      clearTimeout(timer);
      if (code !== 0) {
        const reason = proc.signalCode ? `was stopped after ${JOB_SECONDS} seconds` : "failed";
        throw new Error(`the Python run ${reason}: ${err.trim().split("\n").at(-1) ?? ""}`);
      }
      return JSON.parse(out);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

/** The two string-hashing seeds a job runs under when its result must not depend on set order. */
export const SEEDS = [1, 2] as const;

/** Runs a program with string hashing seeded, so set order is the same for the same seed. */
export async function run(job: Extract<Job, { kind: "run" }>, seed: number): Promise<RunResult> {
  return RunResult.parse(await spawnJob(job, seed));
}

export async function tests(
  job: Extract<Job, { kind: "tests" }>,
  seed: number,
): Promise<TestsResult> {
  return TestsResult.parse(await spawnJob(job, seed));
}

export async function steps(
  job: Extract<Job, { kind: "steps" }>,
  seed: number,
): Promise<StepsResult> {
  return StepsResult.parse(await spawnJob(job, seed));
}

/** Evaluates standalone Python expressions: a number, or null and the repr when not one. */
export async function evaluate(exprs: string[]): Promise<z.infer<typeof EvalResult>["results"]> {
  if (exprs.length === 0) return [];
  return EvalResult.parse(await spawnJob({ kind: "eval", exprs }, 1)).results;
}
