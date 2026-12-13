// The app shell: first-run setup gate, the left sidebar (full or rail), the main pane with
// page history, and the recall match in a collapsible right panel.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Grade } from "../../ai-host/grade";
import type { RecallOutcome } from "../../shared/view-models";
import { recheckClaude } from "./claude";
import { Sidebar } from "./components/Sidebar";
import { recordRecallMatch } from "./data";
import { useProfile } from "./profile";
import { type Route, sameRoute, sidebarEntry } from "./routes";
import { Ladder } from "./screens/Ladder";
import { MatchPanel, MatchResult, type MatchResultView } from "./screens/Match";
import { Pair } from "./screens/Pair";
import { Profile } from "./screens/Profile";
import { Setup } from "./screens/Setup";
import { Subconcept } from "./screens/Subconcept";
import { Today } from "./screens/Today";
import { type AppShell, AppShellContext } from "./shell";

interface History {
  stack: Route[];
  index: number;
}

interface RunningMatch {
  /** Remounts the panel, and with it the match, for each new match. */
  key: number;
  subconceptId: string;
  /** Whether the sidebar was a rail before the match folded it, so the end can restore it. */
  railBefore: boolean;
}

export function App() {
  const profile = useProfile();
  const [history, setHistory] = useState<History>({ stack: [{ screen: "today" }], index: 0 });
  const [railed, setRailed] = useState(false);
  const [running, setRunning] = useState<RunningMatch | null>(null);
  const [panelOpen, setPanelOpen] = useState(true);
  const [result, setResult] = useState<MatchResultView | null>(null);
  const matches = useRef(0);
  const mainRef = useRef<HTMLElement>(null);
  const route = history.stack[history.index] ?? { screen: "today" };

  useEffect(recheckClaude, []);

  // Each new page starts at the top.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs on page change by design
  useEffect(() => {
    mainRef.current?.scrollTo(0, 0);
  }, [history]);

  const go = useCallback((next: Route) => {
    setHistory((h) => {
      const current = h.stack[h.index];
      if (current && sameRoute(current, next)) return h;
      const stack = [...h.stack.slice(0, h.index + 1), next];
      return { stack, index: stack.length - 1 };
    });
  }, []);
  const back = useCallback(
    () => setHistory((h) => ({ ...h, index: Math.max(0, h.index - 1) })),
    [],
  );
  const forward = useCallback(
    () => setHistory((h) => ({ ...h, index: Math.min(h.stack.length - 1, h.index + 1) })),
    [],
  );

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (!event.metaKey) return;
      if (event.key === "[") back();
      else if (event.key === "]") forward();
      else return;
      event.preventDefault();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [back, forward]);

  const startMatch = useCallback(
    (subconceptId: string) => {
      if (running) return;
      matches.current += 1;
      setRunning({ key: matches.current, subconceptId, railBefore: railed });
      setRailed(true);
      setPanelOpen(true);
    },
    [running, railed],
  );

  const endMatch = useCallback(() => {
    if (running) setRailed(running.railBefore);
    setRunning(null);
  }, [running]);

  const onGraded = useCallback(
    (grade: Grade, name: string) => {
      if (!running) return;
      const outcome: RecallOutcome = recordRecallMatch(running.subconceptId, grade);
      setResult({ subconceptId: running.subconceptId, name, grade, outcome });
      endMatch();
      go({ screen: "result" });
    },
    [running, endMatch, go],
  );

  const shell = useMemo<AppShell>(
    () => ({
      go,
      back,
      forward,
      canBack: history.index > 0,
      canForward: history.index < history.stack.length - 1,
      matchSubconceptId: running?.subconceptId ?? null,
      startMatch,
      matchPanelOpen: panelOpen,
      showMatchPanel: () => setPanelOpen(true),
    }),
    [go, back, forward, history, running, startMatch, panelOpen],
  );

  // Setup shows on first launch, and again when the player asks for it from Profile.
  const shown: Route = profile?.setupComplete ? route : { screen: "setup" };
  const entry = sidebarEntry(shown);
  const layout = !entry
    ? "app focus"
    : ["app", railed && "rail", running && (panelOpen ? "with-match" : "with-match closed")]
        .filter(Boolean)
        .join(" ");

  return (
    <AppShellContext.Provider value={shell}>
      <div className={layout}>
        {entry && (
          <Sidebar current={entry} go={go} collapsed={railed} onToggle={() => setRailed(!railed)} />
        )}
        <main ref={mainRef}>
          <Screen route={shown} result={result} />
        </main>
        {running && entry && (
          <MatchPanel
            key={running.key}
            subconceptId={running.subconceptId}
            open={panelOpen}
            onToggle={() => setPanelOpen(!panelOpen)}
            onGraded={onGraded}
            onClose={endMatch}
          />
        )}
      </div>
    </AppShellContext.Provider>
  );
}

function Screen({ route, result }: { route: Route; result: MatchResultView | null }) {
  switch (route.screen) {
    case "today":
      return <Today />;
    case "ladder":
      return <Ladder />;
    case "pair":
      return <Pair />;
    case "profile":
      return <Profile />;
    case "subconcept":
      return <Subconcept key={route.id} id={route.id} step={route.step} />;
    case "result":
      return result ? <MatchResult result={result} /> : <Today />;
    case "setup":
      return <Setup />;
  }
}
