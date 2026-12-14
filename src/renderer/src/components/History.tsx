import { IS_MAC } from "../platform";
import { useAppShell } from "../shell";
import { Icon } from "./Icon";

/** Back and forward through the pages of the main pane, as in a browser. Cmd+[ and Cmd+] too (Ctrl on Windows). */
export function History() {
  const { back, forward, canBack, canForward } = useAppShell();
  return (
    <span className="history">
      <button
        type="button"
        className="ibtn sm"
        aria-label="Previous page"
        title={IS_MAC ? "Back (⌘[)" : "Back (Ctrl [)"}
        disabled={!canBack}
        onClick={back}
      >
        <Icon name="left" />
      </button>
      <button
        type="button"
        className="ibtn sm"
        aria-label="Next page"
        title={IS_MAC ? "Forward (⌘])" : "Forward (Ctrl ])"}
        disabled={!canForward}
        onClick={forward}
      >
        <Icon name="right" />
      </button>
    </span>
  );
}
