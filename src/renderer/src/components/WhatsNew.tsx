// The What's new walkthrough (state in ../whats-new.ts): one change per step, with Back and Next,
// closed with Done, Esc, its close button or the backdrop. A step's action closes it and goes
// there; a placement action shows only while a track offers placement.
import { useEffect, useRef, useState } from "react";
import type { WhatsNewAction } from "../../../shared/whats-new";
import { sessionBlocked, startRankedGame, useRanked } from "../data";
import { errorMessage } from "../drill";
import { openSettings } from "../settings";
import { useAppShell } from "../shell";
import { closeWhatsNew, type WhatsNew as Walk } from "../whats-new";
import { Icon } from "./Icon";

export function WhatsNew({ walk }: { walk: Walk }) {
  const { go } = useAppShell();
  const ranked = useRanked();
  const [index, setIndex] = useState(walk.start);
  const [error, setError] = useState<string | null>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const step = walk.steps[index];
  const last = index === walk.steps.length - 1;
  const placing = (["dsa", "system-design"] as const).find((t) => ranked?.tracks[t].placement);

  useEffect(() => {
    dialog.current?.focus();
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape" && !sessionBlocked()) closeWhatsNew();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  async function act(action: WhatsNewAction) {
    setError(null);
    switch (action.kind) {
      case "placement":
        if (!placing) return;
        try {
          await startRankedGame(placing, "placement");
          closeWhatsNew();
        } catch (e) {
          setError(errorMessage(e));
        }
        return;
      case "settings":
        closeWhatsNew();
        openSettings(action.section);
        return;
      case "page":
        closeWhatsNew();
        go({ screen: action.screen });
    }
  }

  if (!step) return null;
  const action = step.action?.kind === "placement" && !placing ? undefined : step.action;
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the backdrop closes on click; Escape too
    <div
      className="sheetbg"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) closeWhatsNew();
      }}
    >
      <div
        ref={dialog}
        className="whatsnew"
        role="dialog"
        aria-modal="true"
        aria-label="What's new"
        tabIndex={-1}
        data-testid="whats-new"
        data-step={index}
      >
        <header>
          <h2>What's new in {step.version}</h2>
          <span className="sub num">
            {index + 1} of {walk.steps.length}
          </span>
          <button
            type="button"
            className="ibtn sm"
            aria-label="Close what's new"
            title="Close (Esc)"
            onClick={closeWhatsNew}
          >
            <Icon name="close" />
          </button>
        </header>
        <h3>{step.title}</h3>
        <p>{step.body}</p>
        {action && (
          <div className="row">
            <button type="button" className="btn sm" onClick={() => void act(action)}>
              {action.label}
            </button>
            {error && (
              <span className="minus" role="alert">
                {error}
              </span>
            )}
          </div>
        )}
        <footer>
          <button
            type="button"
            className="btn"
            disabled={index === 0}
            onClick={() => setIndex(index - 1)}
          >
            Back
          </button>
          <button
            type="button"
            className="btn primary"
            onClick={() => (last ? closeWhatsNew() : setIndex(index + 1))}
          >
            {last ? "Done" : "Next"}
          </button>
        </footer>
      </div>
    </div>
  );
}
