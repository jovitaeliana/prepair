// App-wide navigation and match state that screens read without prop drilling.
import { createContext, useContext } from "react";
import type { Navigate } from "./routes";

export interface AppShell {
  /** Opens a page as a new history entry. */
  go: Navigate;
  /** Changes the current history entry in place, such as the ladder's track. */
  replace: Navigate;
  back(): void;
  forward(): void;
  canBack: boolean;
  canForward: boolean;
  /** Starts a recall match, which covers the content pane and locks navigation until it ends. */
  startMatch(subconceptId: string): void;
}

export const AppShellContext = createContext<AppShell | null>(null);

export function useAppShell(): AppShell {
  const shell = useContext(AppShellContext);
  if (!shell) throw new Error("useAppShell outside AppShellContext");
  return shell;
}
