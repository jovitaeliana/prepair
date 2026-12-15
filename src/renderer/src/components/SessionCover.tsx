// The active-computer cover: one signed-in account is in use on one computer at a time. It covers
// the window while another computer holds the session (with "Use this computer"), while this one
// saves and hands over, and while it takes over. The app stays mounted underneath and inert, so an
// open drill, a match or a note keeps its state through a switch away and back. Main refuses
// writes in the same states (src/main/session.ts), and `sessionBlocked()` stops key shortcuts.
// "checking" (a short probe of the other computer at sign-in or launch) blocks input from the
// start, like main, but shows nothing for its first second so a quick probe never flashes.

import { useEffect, useRef, useState } from "react";
import { errorCode } from "../account";
import { type BlockingSession, sessionBlocks, useSessionStatus } from "../data";

/** How long a "checking" probe stays invisible before it says what it is doing. */
const QUIET_CHECK_MS = 1_000;

function count(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

function pendingLine(attempts: number, notes: number): string {
  const parts = [
    attempts > 0 ? count(attempts, "attempt", "attempts") : null,
    notes > 0 ? count(notes, "note", "notes") : null,
  ].filter((part) => part !== null);
  return parts.length > 0 ? `Saving ${parts.join(" and ")}` : "Saving your work";
}

function takeOverError(e: unknown): string {
  return errorCode(e) === "offline"
    ? "You are offline. Reconnect to switch."
    : "The switch did not start. Try again.";
}

function Content({ status }: { status: BlockingSession }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const action = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const inactive = status.state === "inactive";

  // Focus moves into the cover: to its one action, or to the cover itself.
  useEffect(() => {
    (inactive ? action.current : box.current)?.focus();
  }, [inactive]);

  const title =
    status.state === "inactive"
      ? `prepair is active on ${status.activeDevice.name}`
      : status.state === "handing-off"
        ? `Moving to ${status.toDevice.name}`
        : status.state === "taking-over"
          ? "Switching to this computer"
          : `Checking for prepair on ${status.otherDevice.name}`;
  const line =
    status.state === "inactive"
      ? "Switching saves your work there first."
      : status.state === "handing-off"
        ? pendingLine(status.pendingAttempts, status.pendingNotes)
        : status.state === "taking-over"
          ? status.phase === "waiting"
            ? `Waiting for ${status.fromDevice.name} to save your work`
            : `Getting the latest from ${status.fromDevice.name}`
          : null;

  function takeOver() {
    setBusy(true);
    setError(null);
    window.prepair.takeOverSession().then(
      () => setBusy(false),
      (e: unknown) => {
        setBusy(false);
        setError(takeOverError(e));
      },
    );
  }

  return (
    <div
      ref={box}
      className="sheet cover"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="session-title"
      tabIndex={-1}
      data-testid="session-cover"
      data-state={status.state}
    >
      <div className="body">
        <b id="session-title">{title}</b>
        {line && <span className="muted">{line}</span>}
        {error && (
          <p className="err" role="alert">
            {error}
          </p>
        )}
      </div>
      {inactive && (
        <div className="foot">
          <button
            ref={action}
            type="button"
            className="btn primary"
            disabled={busy}
            onClick={takeOver}
          >
            Use this computer
          </button>
        </div>
      )}
    </div>
  );
}

/** The cover, over everything, whenever main blocks writes on this computer. */
export function SessionCover() {
  const status = useSessionStatus();
  const checking = status?.state === "checking";
  const [loud, setLoud] = useState(false);
  useEffect(() => {
    setLoud(false);
    if (!checking) return;
    const timer = setTimeout(() => setLoud(true), QUIET_CHECK_MS);
    return () => clearTimeout(timer);
  }, [checking]);
  if (!sessionBlocks(status)) return null;
  // A quiet check still blocks clicks, but draws nothing.
  if (checking && !loud) return <div className="coverbg quiet" data-testid="session-quiet" />;
  return (
    <div className="coverbg">
      <Content key={status.state} status={status} />
    </div>
  );
}
