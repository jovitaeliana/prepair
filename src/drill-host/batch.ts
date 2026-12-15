// Marking several answers at once with at most one judge request: ranked games (src/main/games.ts)
// mark every part when the game ends, and the judge is asked once per game. Each item is marked
// by markItem as usual; its judged parts wait until every item has either finished or asked, and
// then all waiting parts go to the judge together.
import type { Subconcept } from "../content/schema";
import type { ContentItem } from "./items";
import { type Marked, markItem, type VerdictCache } from "./mark";
import type { PythonPool } from "./pool";
import type { Answer, AnswerJudge, JudgeRequest, JudgeVerdict } from "./types";

/** One answer to mark against its item. The item may be made up, such as an oral defence. */
export interface BatchEntry {
  subconcept: Subconcept;
  item: ContentItem;
  answer: Answer;
}

/** How long one item's judged parts may wait for the others: past it they come back unmarked. */
const WAIT_MS = 10 * 60_000;

interface Waiting {
  request: JudgeRequest;
  resolve: (verdicts: JudgeVerdict[]) => void;
  reject: (error: unknown) => void;
}

/**
 * Marks every entry, in order. Judged parts of all entries go to `judge` in one request, which
 * has `judgeTimeoutMs` to answer before they come back unmarked; with no judge they are unmarked.
 */
export async function markBatch(
  pool: PythonPool,
  judge: AnswerJudge | null,
  judgeTimeoutMs: number,
  verdicts: VerdictCache,
  entries: readonly BatchEntry[],
): Promise<Marked[]> {
  const waiting: Waiting[] = [];
  let settled = 0;
  let fired = false;
  let release = () => {};
  const collected = new Promise<void>((resolve) => {
    release = resolve;
  });
  const arrive = () => {
    settled += 1;
    if (settled === entries.length) release();
  };
  if (entries.length === 0) release();
  const marks = entries.map((entry) => {
    let asked = false;
    const collect: AnswerJudge = {
      judge(request, signal) {
        // markItem asks at most once per item; anything later goes straight through.
        if (fired || asked || !judge) {
          return judge ? judge.judge(request, signal) : Promise.reject(new Error("No judge"));
        }
        asked = true;
        const promise = new Promise<JudgeVerdict[]>((resolve, reject) =>
          waiting.push({ request, resolve, reject }),
        );
        arrive();
        return promise;
      },
    };
    const ctx = {
      pool,
      judge: judge ? collect : null,
      judgeTimeoutMs: WAIT_MS,
      verdicts,
      subconcept: entry.subconcept,
    };
    return markItem(ctx, entry.item, entry.answer).finally(() => {
      if (!asked) arrive();
    });
  });
  await collected;
  fired = true;
  if (judge && waiting.length > 0) await judgeTogether(judge, judgeTimeoutMs, waiting);
  return Promise.all(marks);
}

/**
 * One judge request for every waiting item. Each part's question gets its item's title (and its
 * prompt when the part does not already open with it), and large batches get proportionally more
 * time than a single item, capped at 3x `timeoutMs`.
 */
async function judgeTogether(
  judge: AnswerJudge,
  timeoutMs: number,
  waiting: readonly Waiting[],
): Promise<void> {
  const first = waiting[0]?.request;
  if (!first) return;
  const request: JudgeRequest =
    waiting.length === 1
      ? first
      : {
          subconcept: { ...first.subconcept, name: "an unlabelled ranked game" },
          item: {
            title: "Several items",
            prompt: ["Each part's question starts with the item it belongs to."],
          },
          parts: waiting.flatMap((w, k) => {
            const itemPrompt = w.request.item.prompt.join("\n");
            return w.request.parts.map((p) => ({
              ...p,
              id: `${k}.${p.id}`,
              question: (itemPrompt && !p.question.startsWith(itemPrompt)
                ? [`Item: ${w.request.item.title}`, itemPrompt, "", p.question]
                : [`Item: ${w.request.item.title}`, p.question]
              ).join("\n"),
            }));
          }),
        };
  const extraParts = Math.max(0, request.parts.length - 4);
  const scale =
    waiting.length > 1 || extraParts > 0 ? Math.min(3, 1 + Math.ceil(extraParts / 8) * 0.5) : 1;
  const batchTimeoutMs = Math.round(timeoutMs * scale);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), batchTimeoutMs);
  try {
    const verdicts = await Promise.race([
      judge.judge(request, controller.signal),
      new Promise<never>((_, reject) =>
        controller.signal.addEventListener("abort", () =>
          reject(new Error("The judge did not answer in time")),
        ),
      ),
    ]);
    if (waiting.length === 1) {
      waiting[0]?.resolve(verdicts);
      return;
    }
    const byId = new Map(verdicts.map((v) => [v.id, v]));
    for (const [k, w] of waiting.entries()) {
      w.resolve(
        w.request.parts.flatMap((p) => {
          const v = byId.get(`${k}.${p.id}`);
          return v ? [{ ...v, id: p.id }] : [];
        }),
      );
    }
  } catch (error) {
    for (const w of waiting) w.reject(error);
  } finally {
    clearTimeout(timer);
  }
}
