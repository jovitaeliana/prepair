// The subconcept page: all seven steps of the loop on one page, one panel at a time.
import { useState } from "react";
import {
  type ArraySetViz,
  LOOP_STEPS,
  type LoopStep,
  type SubconceptView,
} from "../../../shared/view-models";
import { characterArt } from "../art";
import { recheckClaude, useClaudeStatus } from "../claude";
import { ClaudeGuidance } from "../components/Claude";
import { History } from "../components/History";
import { Icon } from "../components/Icon";
import { useShell, useSubconcept } from "../data";
import { stepLabel, stepNumber } from "../format";
import { tierLabel, trackLabel } from "../rank";
import { useAppShell } from "../shell";

/** Text with `backtick` spans drawn as code. */
function Prose({ text }: { text: string }) {
  return (
    <>
      {text.split("`").map((part, i) =>
        i % 2 === 1 ? (
          // Segments never reorder, so the index is a stable key.
          // biome-ignore lint/suspicious/noArrayIndexKey: fixed split of static text
          <span key={i} className="num">
            {part}
          </span>
        ) : (
          part
        ),
      )}
    </>
  );
}

/** The step-through visualisation. The player moves it; nothing plays on its own. */
function StepThrough({ viz }: { viz: ArraySetViz }) {
  const [index, setIndex] = useState(0);
  const frame = viz.frames[index];
  if (!frame) return null;
  const last = viz.frames.length - 1;
  return (
    <>
      <div className="viz">
        <pre className="code">
          {viz.code.map((line, i) => (
            // Code lines never reorder; the line number is their identity.
            // biome-ignore lint/suspicious/noArrayIndexKey: fixed code listing
            <div key={`${i}-${line}`} className={i + 1 === frame.line ? "hl" : undefined}>
              <span className="ln">{i + 1}</span>
              {line}
            </div>
          ))}
        </pre>
        <div className="state">
          <span className="sub">{viz.arrayLabel}</span>
          <div className="cells">
            {viz.array.map((value, i) => (
              // Cells are array positions; the index is their identity.
              // biome-ignore lint/suspicious/noArrayIndexKey: fixed positions
              <span key={`${i}-${value}`} className={i === frame.pointer ? "p" : undefined}>
                {value}
              </span>
            ))}
          </div>
          <span className="sub">{viz.setLabel}</span>
          <div className="setrow">
            {frame.set.map((value) => (
              <b key={value} className={value === frame.hit ? "hit" : undefined}>
                {value}
              </b>
            ))}
          </div>
        </div>
      </div>
      <div className="stepbar">
        <button
          type="button"
          className="ibtn"
          aria-label="Back"
          disabled={index === 0}
          onClick={() => setIndex(index - 1)}
        >
          <Icon name="left" />
        </button>
        <button
          type="button"
          className="ibtn"
          aria-label="Forward"
          disabled={index === last}
          onClick={() => setIndex(index + 1)}
        >
          <Icon name="right" />
        </button>
        <span className="cap" aria-live="polite">
          {frame.caption}
        </span>
        <span className="num muted" data-testid="frame-counter">
          {index + 1} / {viz.frames.length}
        </span>
      </div>
    </>
  );
}

function wordCount(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

function NotesPanel({ view }: { view: SubconceptView }) {
  const { me, partner } = useShell();
  // Notes are not stored anywhere until there is a backend.
  const [mine, setMine] = useState(view.notes.mine);
  const theirs = view.notes.partner;
  return (
    <div className="panel notes">
      <div className="pane">
        <header>
          <img className="av" src={characterArt[me.character]} alt="" />
          Your notes<span className="num">{wordCount(mine)} words</span>
        </header>
        <textarea aria-label="Your notes" value={mine} onChange={(e) => setMine(e.target.value)} />
      </div>
      <div className="pane">
        <header>
          <img className="av" src={characterArt[partner.character]} alt="" />
          {partner.name}'s notes<span>Read only</span>
        </header>
        {theirs.state === "written" ? (
          <div className="body">{theirs.body}</div>
        ) : (
          <div className="empty">
            <img src={characterArt[partner.character]} alt="" />
            {partner.name} has not reached {tierLabel(theirs.tier)} yet.
          </div>
        )}
      </div>
    </div>
  );
}

function RecallPanel({ view }: { view: SubconceptView }) {
  const claude = useClaudeStatus();
  const ready = claude?.state === "ready";
  const { matchSubconceptId, startMatch, matchPanelOpen, showMatchPanel } = useAppShell();
  const here = matchSubconceptId === view.id;
  return (
    <div className="panel recall">
      <div>
        <h2>Recall match</h2>
        <p>
          One question at a time, closed book. The examiner has your notes and the rubric; you see
          neither. Pass it to unlock the LeetCode links.
        </p>
        {here ? (
          <div className="row">
            <span className="running">Match running in the panel on the right.</span>
            {!matchPanelOpen && (
              <button type="button" className="btn" onClick={showMatchPanel}>
                Show match
              </button>
            )}
          </div>
        ) : (
          <div className="row">
            <button
              type="button"
              className="btn primary big"
              disabled={!ready || matchSubconceptId !== null}
              onClick={() => startMatch(view.id)}
            >
              Start recall match
            </button>
            <span className="num muted">up to +{view.recall.rrUpTo} RR</span>
          </div>
        )}
        {claude && !ready && (
          <>
            <ClaudeGuidance status={claude} />
            <div>
              <button type="button" className="btn xs" onClick={recheckClaude}>
                Check again
              </button>
            </div>
          </>
        )}
      </div>
      <div>
        <span className="sub">Subskill levels</span>
        {view.recall.subskills.map((subskill) => (
          <div key={subskill.title} className="lvrow">
            <span>{subskill.title}</span>
            <span className="lv" role="img" aria-label={`Level ${subskill.level} of 5`}>
              {[1, 2, 3, 4, 5].map((n) => (
                <i key={n} className={n <= subskill.level ? "on" : undefined} />
              ))}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

function StepPanel({ view, step }: { view: SubconceptView; step: LoopStep }) {
  switch (step) {
    case "primer":
      return (
        <div className="panel">
          <div className="primer-text">
            <Prose text={view.primer.text} />
          </div>
          <StepThrough viz={view.primer.viz} />
        </div>
      );
    case "drills":
      return (
        <div className="panel">
          <table className="table">
            <thead>
              <tr>
                <th>Drill</th>
                <th>Kind</th>
                <th className="r">Score</th>
              </tr>
            </thead>
            <tbody>
              {view.drills.map((drill) => (
                <tr key={drill.id}>
                  <td>{drill.prompt}</td>
                  <td>{drill.kind}</td>
                  <td className="r num">
                    {drill.score.got}/{drill.score.of}
                    {drill.score.unit ? ` ${drill.score.unit}` : ""}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case "notes":
      return <NotesPanel view={view} />;
    case "recall":
      return <RecallPanel view={view} />;
    case "leetcode":
      return (
        <div className="panel">
          <table className="table">
            <thead>
              <tr>
                <th>Problem</th>
                <th className="r">Set</th>
              </tr>
            </thead>
            <tbody>
              {view.leetcode.map((problem) => (
                <tr key={problem.number}>
                  <td>
                    <a href={problem.url} target="_blank" rel="noreferrer">
                      <span className="num muted">{problem.number}</span>
                      {problem.title}
                      <Icon name="external" className="ic muted" />
                    </a>
                  </td>
                  <td className="r muted">{problem.difficulty}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case "reimplement":
    case "review":
      return (
        <div className="panel primer-text muted">
          {stepLabel(step)} arrives with the LeetCode step in milestone 3.
        </div>
      );
  }
}

export function Subconcept({ id, step }: { id: string; step: LoopStep | undefined }) {
  const { go, matchSubconceptId } = useAppShell();
  const view = useSubconcept(id);
  const current = view?.current ?? "primer";
  const currentIndex = current === "mastered" ? LOOP_STEPS.length : LOOP_STEPS.indexOf(current);
  // A requested step opens only once it is unlocked.
  const [selected, setSelected] = useState<LoopStep>(
    step && LOOP_STEPS.indexOf(step) <= currentIndex
      ? step
      : current === "mastered"
        ? "primer"
        : current,
  );
  // Closed book: your notes, and your partner's beside them, are locked while this subconcept's
  // recall match runs.
  const notesLocked = matchSubconceptId === id;
  const shownStep = selected === "notes" && notesLocked ? "recall" : selected;

  if (!view) {
    return (
      <section className="screen">
        <header className="page">
          <History />
          <h1>Not written yet</h1>
        </header>
      </section>
    );
  }

  return (
    <section className="screen">
      <header className="page">
        <History />
        <h1>{view.name}</h1>
        <span className="crumb">
          <button type="button" onClick={() => go({ screen: "ladder" })}>
            Ladder
          </button>
          , {trackLabel(view.track)}, {tierLabel(view.tier)}, {view.pattern}
        </span>
      </header>
      <div className="track7" role="tablist" aria-label="Steps">
        <div className="fill" style={{ width: `calc(100% / 7 * ${Math.min(currentIndex, 6)})` }} />
        {LOOP_STEPS.map((s, i) => {
          const state = i < currentIndex ? "done" : i === currentIndex ? "now" : "locked";
          const closedBook = s === "notes" && notesLocked;
          return (
            <button
              key={s}
              type="button"
              role="tab"
              className={state === "locked" ? "st" : `st ${state}`}
              aria-selected={s === shownStep}
              disabled={state === "locked" || closedBook}
              title={closedBook ? "Locked during the recall match" : undefined}
              onClick={() => setSelected(s)}
            >
              <span className="n">
                {closedBook ? (
                  <Icon name="lock" />
                ) : state === "done" ? (
                  <Icon name="check" />
                ) : (
                  stepNumber(s)
                )}
              </span>
              {stepLabel(s)}
            </button>
          );
        })}
      </div>
      <StepPanel view={view} step={shownStep} />
    </section>
  );
}
