// Answers built from a content file's recorded answers: the right ones (recorded values, the
// reference solution, every phrase the judge looks for) and wrong ones that must lose marks.
// drills.test.ts plays them straight through the engine; app.e2e.mts runs this file under Bun,
// `bun e2e/answers.ts <subconcept id>...`, which prints one right and one wrong answer per item
// as JSON, and types them into the app window.
import { contentFiles, loadContent } from "../scripts/content/load";
import {
  type ContentItem,
  contentItems,
  decidingPhrases,
  triggerOptions,
} from "../src/drill-host/items";
import type { Answer } from "../src/drill-host/types";

export const WRONG_TEXT = "I do not know.";

/** Output typed with what a text box hides: spaces at line ends, blank lines around it. */
export const looseOutput = (stdout: string) =>
  `\n${stdout
    .split("\n")
    .map((l) => (l === "" ? l : `${l}  `))
    .join("\n")}\n\n`;

/** An exact cell as people also type it: "1 460" for "1,460", "Q,T,P" for "Q, T, P". */
export const looseCell = (cell: string) =>
  cell.replace(/(\d),(?=\d{3}(?!\d))/g, "$1 ").replace(/,\s+/g, ",");

/** True when recorded output relies on whitespace the engine's comparison ignores. */
export const whitespaceMatters = (stdout: string) =>
  /[ \t]$/m.test(stdout) || /^\n/.test(stdout) || /\n\n$/.test(stdout);

export function recordedAnswers(item: ContentItem): Answer[] {
  switch (item.kind) {
    case "trace": {
      const typed = (loose: boolean) =>
        item.checkpoints.map((c) => {
          const check = c.check;
          if (check.kind === "stdout") return loose ? looseOutput(check.expected) : check.expected;
          if (check.kind === "value") return check.expected;
          if (check.kind === "runs") return String(check.expected);
          if (check.kind === "raises") {
            return check.line === undefined
              ? check.exception
              : `${check.exception}, line ${check.line}`;
          }
          return c.answer;
        });
      const loose = item.checkpoints.some((c) => c.check.kind === "stdout");
      return [
        { kind: "trace", checkpoints: typed(false) },
        ...(loose ? [{ kind: "trace" as const, checkpoints: typed(true) }] : []),
      ];
    }
    case "predict": {
      const followUps = item.followUps.map((f) =>
        f.asks === "outcome"
          ? f.expected
          : {
              kind: "edit" as const,
              ...(f.file ? { file: f.file } : {}),
              line: f.line,
              replacement: f.replacement,
            },
      );
      return [
        { kind: "predict", outcome: item.expected, followUps },
        {
          kind: "predict",
          outcome: { ...item.expected, stdout: looseOutput(item.expected.stdout) },
          followUps,
        },
      ];
    }
    case "code":
      return [item.reference, ...item.alsoAccepted].map((program) => ({ kind: "code", program }));
    case "trigger":
      return [
        {
          kind: "trigger",
          statements: item.statements.map((st) => {
            const phrases = decidingPhrases(st);
            return { choice: st.answer, words: phrases.length > 0 ? phrases.join("; ") : st.why };
          }),
        },
      ];
    case "table": {
      const exact = new Set(
        item.table.columns.filter((c) => c.marking === "exact").map((c) => c.id),
      );
      const loose = item.table.rows.map((r) =>
        Object.fromEntries(
          Object.entries(r.cells).map(([id, cell]) => [id, exact.has(id) ? looseCell(cell) : cell]),
        ),
      );
      return [
        { kind: "table", rows: item.table.rows.map((r) => ({ ...r.cells })) },
        ...(exact.size > 0 ? [{ kind: "table" as const, rows: loose }] : []),
      ];
    }
    case "multipleChoice":
      return [
        {
          kind: "multipleChoice",
          option: item.question.options.find((o) => o.correct)?.text ?? "",
        },
      ];
    case "form":
      return [
        {
          kind: "form",
          fields: Object.fromEntries(
            item.form.fields.map((f, i) => [f.id, i === 0 ? item.looksFor.join("\n") : ""]),
          ),
        },
      ];
    case "written":
      return [{ kind: "written", text: item.looksFor.join("\n") }];
  }
}

/** Answers that must lose marks: `every` means every part must be wrong. */
export function wrongAnswers(
  item: ContentItem,
): { answer: Answer; every: boolean; label: string }[] {
  switch (item.kind) {
    case "trace":
      return [
        {
          label: "a wrong value for every checkpoint",
          every: true,
          answer: {
            kind: "trace",
            checkpoints: item.checkpoints.map((c) => {
              const check = c.check;
              if (check.kind === "stdout") return `${check.expected}prepair wrong\n`;
              if (check.kind === "value") return "'prepair wrong'";
              if (check.kind === "runs") return String(check.expected + 1);
              if (check.kind === "raises") return "PrepairWrongError";
              return WRONG_TEXT;
            }),
          },
        },
      ];
    case "predict":
      return [
        {
          label: "a wrong outcome and wrong edits",
          every: true,
          answer: {
            kind: "predict",
            outcome:
              item.expected.kind === "prints"
                ? { kind: "raises", exception: "PrepairWrongError", stdout: item.expected.stdout }
                : { kind: "prints", stdout: item.expected.stdout },
            followUps: item.followUps.map((f) =>
              f.asks === "outcome"
                ? f.expected.kind === "prints"
                  ? { kind: "raises", exception: "PrepairWrongError", stdout: f.expected.stdout }
                  : { kind: "prints", stdout: f.expected.stdout }
                : {
                    kind: "edit",
                    ...(f.file ? { file: f.file } : {}),
                    line: f.line,
                    replacement: 'raise RuntimeError("prepair wrong")',
                  },
            ),
          },
        },
      ];
    case "code":
      return [
        { label: "the starter", every: false, answer: { kind: "code", program: item.starter } },
        ...item.wrong.map((w, i) => ({
          label: `wrong[${i}]: ${w.why}`,
          every: false,
          answer: { kind: "code" as const, program: w.code },
        })),
      ];
    case "trigger": {
      const options = triggerOptions(item.statements);
      return [
        {
          label: "another option and other words for every statement",
          every: true,
          answer: {
            kind: "trigger",
            statements: item.statements.map((st) => ({
              choice: options.find((o) => o !== st.answer) ?? "",
              words: "xylophone quartz",
            })),
          },
        },
      ];
    }
    case "table":
      return [
        {
          label: "a wrong value in every cell",
          every: true,
          answer: {
            kind: "table",
            rows: item.table.rows.map((row) =>
              Object.fromEntries(
                item.table.columns.map((c) => {
                  if (c.marking === "choice") {
                    const accepted = [row.cells[c.id], ...(row.accept[c.id] ?? [])];
                    return [c.id, c.options.find((o) => !accepted.includes(o)) ?? ""];
                  }
                  return [c.id, c.marking === "exact" ? "prepair wrong" : WRONG_TEXT];
                }),
              ),
            ),
          },
        },
      ];
    case "multipleChoice":
      return [
        {
          label: "a distractor",
          every: true,
          answer: {
            kind: "multipleChoice",
            option: item.question.options.find((o) => !o.correct)?.text ?? "",
          },
        },
      ];
    case "form":
      return [
        {
          label: "an empty response",
          every: true,
          answer: {
            kind: "form",
            fields: Object.fromEntries(item.form.fields.map((f) => [f.id, WRONG_TEXT])),
          },
        },
      ];
    case "written":
      return [
        { label: "a wrong answer", every: true, answer: { kind: "written", text: WRONG_TEXT } },
      ];
  }
}

/** One right and one wrong answer per item, keyed "section/id"; for code, a wrong solution. */
export type PlayedAnswers = Record<string, { kind: Answer["kind"]; right: Answer; wrong: Answer }>;

if (import.meta.main) {
  const ids = new Set(process.argv.slice(2));
  const out: Record<string, PlayedAnswers> = {};
  for (const file of await contentFiles([])) {
    const loaded = await loadContent(file);
    if (!loaded.ok || !ids.has(loaded.subconcept.id)) continue;
    out[loaded.subconcept.id] = Object.fromEntries(
      contentItems(loaded.subconcept).flatMap((item) => {
        const right = recordedAnswers(item)[0];
        const wrong = wrongAnswers(item).at(-1)?.answer;
        return right && wrong
          ? [[`${item.ref.section}/${item.ref.id}`, { kind: right.kind, right, wrong }]]
          : [];
      }),
    );
  }
  process.stdout.write(JSON.stringify(out));
}
