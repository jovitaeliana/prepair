// Claude Code status: the short status text, the checklist rows, and what to do when it is not
// ready. Used by the sidebar, Settings, setup and the recall match.
import type { ClaudeStatus } from "../../../shared/ipc";
import { accountLabel } from "../claude";
import { Icon } from "./Icon";

/** "Claude Code ready", or what is wrong with it. */
export function claudeStatusText(status: ClaudeStatus | null): string {
  switch (status?.state) {
    case undefined:
      return "Checking Claude Code";
    case "ready":
      return "Claude Code ready";
    case "missing":
      return "Claude Code not found";
    case "folder_missing":
      return "Claude Code profile folder missing";
    case "logged_out":
      return "Claude Code signed out";
    case "outdated":
      return "Claude Code out of date";
    case "error":
      return "Claude Code not responding";
  }
}

export function Check({ ok }: { ok: boolean }) {
  return (
    <span className={ok ? "okc" : "okc no"}>
      <Icon name={ok ? "check" : "alert"} />
    </span>
  );
}

/** Found, version and sign-in as three checklist rows inside a panel. */
export function ClaudeChecks({ status }: { status: ClaudeStatus | null }) {
  if (!status) {
    return (
      <div className="kv">
        <span />
        <span className="muted">Checking</span>
      </div>
    );
  }
  const path = "path" in status ? status.path : null;
  const version = "version" in status ? status.version : null;
  return (
    <>
      <div className="kv">
        <Check ok={path !== null} />
        <span>Found</span>
        <span className="num span">{path ?? "Not found"}</span>
      </div>
      <div className="kv">
        <Check ok={status.state !== "outdated" && version !== null} />
        <span>Version</span>
        <span className="num span">
          {version ?? "Unknown"}
          {status.state === "outdated" ? `, needs ${status.minVersion}` : ""}
        </span>
      </div>
      <div className="kv">
        <Check ok={status.state === "ready"} />
        <span>{status.state === "ready" ? "Signed in" : "Not signed in"}</span>
        <span className="span">{status.state === "ready" ? accountLabel(status) : ""}</span>
      </div>
    </>
  );
}

/** What to do when Claude Code is not ready. Renders nothing when it is. */
export function ClaudeGuidance({ status }: { status: ClaudeStatus | null }) {
  switch (status?.state) {
    case undefined:
    case "ready":
      return null;
    case "missing":
      return (
        <div className="guide">
          <p>Claude Code was not found. Install it, then check again:</p>
          <pre className="cmd">curl -fsSL https://claude.ai/install.sh | bash</pre>
          <details>
            <summary>Searched</summary>
            <pre className="cmd">{status.searched.join("\n")}</pre>
          </details>
        </div>
      );
    case "folder_missing":
      return (
        <div className="guide">
          <p>
            The Claude Code profile folder {status.configDir} no longer exists. Choose another
            folder or use the default.
          </p>
        </div>
      );
    case "logged_out":
      return (
        <div className="guide">
          <p>
            Claude Code {status.version} at {status.path} is not signed in. Sign in with your Claude
            account, then check again:
          </p>
          <pre className="cmd">
            {status.configDir
              ? `CLAUDE_CONFIG_DIR="${status.configDir}" claude auth login`
              : "claude auth login"}
          </pre>
        </div>
      );
    case "outdated":
      return (
        <div className="guide">
          <p>
            Claude Code {status.version} at {status.path} is too old. prepair needs{" "}
            {status.minVersion} or later. Update it, then check again:
          </p>
          <pre className="cmd">claude update</pre>
        </div>
      );
    case "error":
      return (
        <div className="guide">
          <p>
            Claude Code at {status.path} did not respond as expected: {status.message}
          </p>
        </div>
      );
  }
}
