// Agreement between the engine's Python and the Python the content was checked with. The checker
// ran every program on the author's python3; this runs each trace and predict program inside the
// engine's Pyodide, with the checker's own probes (pyrun.run_job), and reports every recorded
// value the run does not reproduce. Code items need no extra step: marking their reference
// solutions already runs them here. Used by e2e/drills.test.ts, not by the app.
import type { Subconcept } from "../content/schema";
import type { ContentItem } from "./items";
import { contentItems } from "./items";
import { applyEdit, files, outcomeMatches, RUN_MS, runProgram } from "./mark";
import type { PythonPool } from "./pool";
import type { Probe } from "./protocol";
import type { ItemRef } from "./types";

export interface Disagreement {
  ref: ItemRef;
  field: string;
  message: string;
}

interface TraceReply {
  stdout: string;
  exception: { type: string; message: string; file: string | null; line: number | null } | null;
  probes: ({ ok: boolean; actual: string } | { ok: false; message: string })[];
}

function stdoutEqual(a: string, b: string): boolean {
  return a.replace(/\n$/, "") === b.replace(/\n$/, "");
}

async function verifyTrace(pool: PythonPool, item: Extract<ContentItem, { kind: "trace" }>) {
  const out: Disagreement[] = [];
  const fail = (field: string, message: string) => out.push({ ref: item.ref, field, message });
  const probes: Probe[] = [];
  const probeOf = new Map<number, number>();
  item.checkpoints.forEach((c, i) => {
    const check = c.check;
    if (check.kind === "value") {
      probeOf.set(i, probes.length);
      probes.push({
        expr: check.expr,
        expected: check.expected,
        ...(check.at ? { at: check.at } : {}),
      });
    } else if (check.kind === "runs") {
      probeOf.set(i, probes.length);
      probes.push({
        expr: "None",
        expected: String(check.expected),
        at: {
          file: check.file,
          line: check.line,
          when: check.when,
          hit: "count",
          moment: "before",
        },
      });
    }
  });
  const job = {
    kind: "trace" as const,
    files: files(item.program, "main.py"),
    entry: "main.py",
    probes,
  };
  const outcome = await pool.session("content", (run) => run(job, RUN_MS * 2));
  if (outcome.status !== "done") {
    fail(
      "program",
      `the run ended with ${outcome.status}${"message" in outcome ? `: ${outcome.message}` : ""}`,
    );
    return out;
  }
  const result = outcome.result as TraceReply;
  let explained = false;
  item.checkpoints.forEach((c, i) => {
    const field = `checkpoints[${i}]`;
    const check = c.check;
    if (check.kind === "stdout" && !stdoutEqual(result.stdout, check.expected)) {
      fail(
        field,
        `prints ${JSON.stringify(result.stdout)}, recorded ${JSON.stringify(check.expected)}`,
      );
    } else if (check.kind === "raises") {
      explained = true;
      const e = result.exception;
      const where =
        (check.file ?? "main.py") === e?.file &&
        (check.line === undefined || check.line === e.line);
      if (e?.type !== check.exception || !where) {
        fail(field, `ends with ${e ? `${e.type} on line ${e.line} of ${e.file}` : "no exception"}`);
      }
    } else if (check.kind === "value" || check.kind === "runs") {
      const probe = result.probes[probeOf.get(i) ?? -1];
      if (!probe) fail(field, "no probe result");
      else if ("message" in probe) fail(field, probe.message);
      else if (!probe.ok) {
        fail(
          field,
          check.kind === "runs"
            ? `line ${check.line} runs ${probe.actual} times, recorded ${check.expected}`
            : `${check.expr} is ${probe.actual}, recorded ${check.expected}`,
        );
      }
    }
  });
  if (result.exception && !explained) {
    fail("program", `raises ${result.exception.type}: ${result.exception.message}`);
  }
  return out;
}

async function verifyPredict(pool: PythonPool, item: Extract<ContentItem, { kind: "predict" }>) {
  const out: Disagreement[] = [];
  const program = files(item.program, "main.py");
  await pool.session("content", async (run) => {
    // Edit follow-ups are already executed in Pyodide when marking their recorded answers.
    const runs = [
      { field: "expected", program, expected: item.expected },
      ...item.followUps.flatMap((f, i) =>
        f.asks === "outcome"
          ? [
              {
                field: `followUps[${i}].expected`,
                program: applyEdit(program, f),
                expected: f.expected,
              },
            ]
          : [],
      ),
    ];
    for (const r of runs) {
      if (!r.program) {
        out.push({
          ref: item.ref,
          field: r.field,
          message: "the edit names no line of the program",
        });
        continue;
      }
      const got = await runProgram(run, r.program);
      const ok =
        !got.timedOut &&
        got.crashed === null &&
        outcomeMatches({ stdout: got.stdout, exception: got.error?.type ?? null }, r.expected);
      if (!ok) {
        const what = got.timedOut
          ? "did not finish"
          : got.crashed
            ? `crashed: ${got.crashed}`
            : `prints ${JSON.stringify(got.stdout)}${got.error ? ` and raises ${got.error.type}` : ""}`;
        out.push({ ref: item.ref, field: r.field, message: what });
      }
    }
  });
  return out;
}

/** Every recorded run value of the subconcept that the engine's Python does not reproduce. */
export async function verifyContent(pool: PythonPool, s: Subconcept): Promise<Disagreement[]> {
  const found = await Promise.all(
    contentItems(s).map((item) =>
      item.kind === "trace"
        ? verifyTrace(pool, item)
        : item.kind === "predict"
          ? verifyPredict(pool, item)
          : Promise.resolve([]),
    ),
  );
  return found.flat();
}
