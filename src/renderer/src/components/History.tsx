import { useAppShell } from "../shell";
import { Icon } from "./Icon";

/** Back and forward through the pages of the main pane, as in a browser. Cmd+[ and Cmd+] too. */
export function History() {
  const { back, forward, canBack, canForward } = useAppShell();
  return (
    <span className="history">
      <button
        type="button"
        className="ibtn sm"
        aria-label="Previous page"
        title="Back (⌘[)"
        disabled={!canBack}
        onClick={back}
      >
        <Icon name="left" />
      </button>
      <button
        type="button"
        className="ibtn sm"
        aria-label="Next page"
        title="Forward (⌘])"
        disabled={!canForward}
        onClick={forward}
      >
        <Icon name="right" />
      </button>
    </span>
  );
}
