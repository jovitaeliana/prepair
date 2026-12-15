// Due work, opened from Today: next-day reimplementations and spaced reviews one after another,
// with the queue in the pane's rail. Each item is unlabelled, in an editor with example runs,
// and its marks, RR change and rank show inline once submitted.
import { useEffect, useState } from "react";
import type { DueResult } from "../../../shared/ipc";
import type { DueItem } from "../../../shared/view-models";
import { ItemBody, isStaged, Prompt, ScratchRun } from "../components/Drill";
import { type RailItem, RankedRail } from "../components/RankedRail";
import {
  closeDue,
  type DueSession,
  type DueWork,
  dueFile,
  runDue,
  setDueDraft,
  setDueFile,
  showDue,
  submitDue,
} from "../due";
import { minutesSeconds } from "../format";
import { rankLabel, tierLabel } from "../rank";

/** The rail's name for a due item. */
function railName(item: DueItem): string {
  return item.kind === "reimplement"
    ? "Reimplementation"
    : `Spaced review, ${tierLabel(item.fromTier)}`;
}

/** The work pane's title for a due item. */
function title(item: DueItem): string {
  return item.kind === "reimplement" ? `Reimplement ${item.problem}` : "Spaced review";
}

function note(item: DueItem): string {
  return item.kind === "reimplement"
    ? `From memory. Up to +${item.rrUpTo} RR.`
    : `Unlabelled, from a mastered ${tierLabel(item.fromTier)} subconcept. -${item.rrOnFail} RR on a fail.`;
}

/** "+8", "-8", "0". */
const signed = (n: number) => (n > 0 ? `+${n}` : String(n));

/** mm:ss since due work opened, once a second. */
function useElapsed(since: number): string {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return minutesSeconds(now - since);
}

/** What a submitted item did: RR, tests passed and the rank now. */
function Band({ result }: { result: DueResult }) {
  if (!result.recorded) {
    return (
      <div className="gb-band" data-testid="due-band" data-passed="unmarked">
        <span className="big warn">Not marked</span>
        <div>
          <b>Claude Code could not mark part of it.</b>
          <div className="sub">Nothing was recorded, and it stays due.</div>
        </div>
      </div>
    );
  }
  const tests = result.marks.code?.tests ?? [];
  const passedTests = tests.filter((t) => t.outcome === "passed").length;
  const rr = result.rrChange;
  return (
    <div
      className={result.passed ? "gb-band pass" : "gb-band fail"}
      data-testid="due-band"
      data-passed={result.passed}
    >
      <span className={`big num ${rr > 0 || (rr === 0 && result.passed) ? "plus" : "minus"}`}>
        {rr === 0 ? (result.passed ? "Pass" : "0 RR") : `${signed(rr)} RR`}
      </span>
      <div>
        <b>
          {tests.length > 0
            ? `${passedTests} of ${tests.length} hidden tests passed.`
            : result.passed
              ? "All right."
              : "Not all right."}
        </b>
        <div className="sub">
          {rankLabel(result.after)}, {result.after.rr} RR.
        </div>
      </div>
    </div>
  );
}

/** A due item's inputs, locked once submitted, with its marks once recorded. */
function body(id: string, work: DueWork) {
  if (!work.view || !work.draft) return null;
  return (
    <ItemBody
      view={work.view.item}
      draft={work.draft}
      set={(draft) => setDueDraft(id, draft)}
      locked={work.submitting || Boolean(work.result?.recorded)}
      result={work.result?.recorded ? work.result.marks : null}
      open={dueFile(work)}
      onOpen={(path) => setDueFile(id, path)}
    />
  );
}

/** Due work, covering the pane until the player leaves it. */
export function DueScreen({ session }: { session: DueSession }) {
  const elapsed = useElapsed(session.startedAt);
  const item = session.queue[session.at];
  const work = item ? session.work[item.id] : undefined;
  const next = session.queue[session.at + 1];
  const done = Boolean(work?.result?.recorded);

  const items = session.queue.map((due, i): RailItem => {
    const result = session.work[due.id]?.result;
    return {
      key: due.id,
      group: "Due today",
      n: i + 1,
      name: railName(due),
      state: i === session.at ? "now" : result?.recorded ? "done" : "later",
      ...(result?.recorded
        ? {
            end: (
              <span
                className={`num ${result.rrChange < 0 ? "minus" : result.rrChange > 0 ? "plus" : "muted"}`}
              >
                {signed(result.rrChange)}
              </span>
            ),
          }
        : {}),
    };
  });
  const reimplement = session.queue.find((d) => d.kind === "reimplement");
  const review = session.queue.find((d) => d.kind === "review");
  const stakes: [string, string][] = [];
  if (reimplement?.kind === "reimplement") {
    stakes.push(["Reimplementation", `up to +${reimplement.rrUpTo}`]);
  }
  if (review?.kind === "review") stakes.push(["Each review", `-${review.rrOnFail} on fail`]);

  const action = done ? (
    next ? (
      <button type="button" className="btn primary" onClick={() => showDue(session.at + 1)}>
        Next: {railName(next).charAt(0).toLowerCase()}
        {railName(next).slice(1)}
      </button>
    ) : (
      <button type="button" className="btn primary" onClick={closeDue}>
        Done
      </button>
    )
  ) : (
    <button
      type="button"
      className="btn primary"
      disabled={!work?.view || work.submitting}
      onClick={() => item && void submitDue(item.id)}
    >
      {work?.submitting ? "Marking" : "Submit"}
    </button>
  );

  return (
    <div className="gb" data-testid="due" data-at={session.at}>
      <RankedRail
        title="Due work"
        crumb={`${session.queue.length} ${session.queue.length === 1 ? "item" : "items"}`}
        clock={elapsed}
        clockNote="elapsed"
        bar={null}
        items={items}
        stakes={stakes}
      >
        <button type="button" className="btn sm" onClick={closeDue}>
          Leave
        </button>
      </RankedRail>
      <div className="gb-work">
        <header className="gb-wh">
          <b>{item ? title(item) : ""}</b>
          <span className="sub">{done ? "Done" : item ? note(item) : ""}</span>
          <div className="end">
            {work?.error && (
              <span className="minus" role="alert">
                {work.error}
              </span>
            )}
            {work?.error && !done && next && (
              <button type="button" className="btn" onClick={() => showDue(session.at + 1)}>
                Skip
              </button>
            )}
            {action}
          </div>
        </header>
        <div className="gb-wb">
          {item && work?.view && work.draft && (
            <div className="ws" key={item.id}>
              {work.result && <Band result={work.result} />}
              {work.view.item.kind === "code" ? (
                <div className="gb-split">
                  <div className="drill ws">
                    <Prompt view={work.view.item} />
                    <p className="sub">
                      {work.view.item.tests} hidden{" "}
                      {work.view.item.tests === 1 ? "test runs" : "tests run"} on submit.
                    </p>
                  </div>
                  <div className="drill ws" data-testid="due-item" data-kind="code">
                    {body(item.id, work)}
                    {!done && (
                      <div className="row">
                        <button
                          type="button"
                          className="btn sm"
                          disabled={work.run?.state === "running" || work.submitting}
                          onClick={() => void runDue(item.id)}
                        >
                          Run
                        </button>
                        <span className="sub">Ungraded.</span>
                      </div>
                    )}
                    {work.run && <ScratchRun run={work.run} />}
                  </div>
                </div>
              ) : (
                <div
                  className={isStaged(work.view.item) ? "drill ws staged" : "drill ws"}
                  data-testid="due-item"
                  data-kind={work.view.item.kind}
                >
                  {body(item.id, work)}
                </div>
              )}
            </div>
          )}
          {item && work && !work.view && !work.error && <p className="muted">Loading</p>}
        </div>
      </div>
    </div>
  );
}
