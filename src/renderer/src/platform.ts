/** Shortcuts use Cmd on macOS and Ctrl on Windows. */
export const IS_MAC = navigator.platform.startsWith("Mac");

/** True when the platform's shortcut key is held without the other one. */
export function shortcutKey(event: { metaKey: boolean; ctrlKey: boolean }): boolean {
  return IS_MAC ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
}
