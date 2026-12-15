// Whether the Settings overlay is open, and on which section. Opened from the sidebar's Settings
// entry and from the account sheet's name row; closed with Esc or its close button.
import { useSyncExternalStore } from "react";

export type SettingsSection = "profile" | "leetcode" | "claude";

let open: SettingsSection | null = null;
const listeners = new Set<() => void>();

function set(next: SettingsSection | null): void {
  open = next;
  for (const listener of listeners) listener();
}

/** The section Settings is open on, or null while it is closed. */
export function useSettings(): SettingsSection | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => open,
  );
}

export function openSettings(section: SettingsSection = "profile"): void {
  set(section);
}

export function closeSettings(): void {
  set(null);
}
