// App-wide navigation and match state that screens read without prop drilling.
import { createContext, useContext } from "react";
import type { Navigate } from "./routes";

export interface AppShell {
  go: Navigate;
  back(): void;
  forward(): void;
  canBack: boolean;
  canForward: boolean;
  /** The subconcept of the recall match running in the right panel, or null. */
  matchSubconceptId: string | null;
  /** Starts a recall match in the right panel. Ignored while one is running. */
  startMatch(subconceptId: string): void;
  matchPanelOpen: boolean;
  showMatchPanel(): void;
}

export const AppShellContext = createContext<AppShell | null>(null);

export function useAppShell(): AppShell {
  const shell = useContext(AppShellContext);
  if (!shell) throw new Error("useAppShell outside AppShellContext");
  return shell;
}
