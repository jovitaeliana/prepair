// Claude Code detection, shared by the sidebar, Settings, setup and the recall match.
import { useSyncExternalStore } from "react";
import type { ClaudeStatus } from "../../shared/ipc";

/** null while a check is running. */
let status: ClaudeStatus | null = null;
let checks = 0;
const listeners = new Set<() => void>();

function set(next: ClaudeStatus | null): void {
  status = next;
  for (const listener of listeners) listener();
}

/** Looks for `claude` again. Only the latest check's result is kept. */
export function recheckClaude(): void {
  const check = ++checks;
  set(null);
  void window.prepair.detectClaude().then((result) => {
    if (check === checks) set(result);
  });
}

export function useClaudeStatus(): ClaudeStatus | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => status,
  );
}

/** "Claude account, Max plan" from what `claude auth status` reports. */
export function accountLabel(status: Extract<ClaudeStatus, { state: "ready" }>): string {
  const method = status.authMethod === "claude.ai" ? "Claude account" : status.authMethod;
  if (!status.subscriptionType) return method;
  const plan = status.subscriptionType;
  return `${method}, ${plan.charAt(0).toUpperCase()}${plan.slice(1)} plan`;
}
