import type { PlayerStanding } from "../../../shared/view-models";
import { appIcon, characterArt } from "../art";
import { useClaudeStatus } from "../claude";
import { useShell } from "../data";
import { rankLabel } from "../rank";
import type { Navigate, SidebarScreen } from "../routes";
import { claudeStatusText } from "./Claude";
import { Icon } from "./Icon";
import { Emblem } from "./Rank";

const ENTRIES: { screen: SidebarScreen; label: string }[] = [
  { screen: "today", label: "Today" },
  { screen: "ladder", label: "Ladder" },
  { screen: "pair", label: "Pair" },
  { screen: "profile", label: "Profile" },
];

function Standing({ player, collapsed }: { player: PlayerStanding; collapsed: boolean }) {
  const dsa = player.tracks.dsa;
  const rank = dsa.state === "ranked" ? `${rankLabel(dsa.rank)}, ${dsa.rank.rr} RR` : "";
  if (collapsed) {
    return (
      <img
        className="av"
        src={characterArt[player.character]}
        alt={`${player.name}, ${rank}`}
        title={`${player.name}, ${rank}`}
      />
    );
  }
  return (
    <div className="pr">
      <img className="av" src={characterArt[player.character]} alt="" />
      <div>
        <b>{player.name}</b>
        {dsa.state === "ranked" && (
          <small>
            <Emblem rank={dsa.rank} size="small" />
            {rankLabel(dsa.rank)}
          </small>
        )}
      </div>
      {dsa.state === "ranked" && <span className="num">{dsa.rank.rr}</span>}
    </div>
  );
}

/**
 * The left sidebar. Collapsed, it is an icon rail; the toggle switches between the two.
 * Locked during a recall match: nothing in it can be used.
 */
export function Sidebar({
  current,
  go,
  collapsed,
  locked,
  onToggle,
}: {
  current: SidebarScreen;
  go: Navigate;
  collapsed: boolean;
  locked: boolean;
  onToggle: () => void;
}) {
  const { me, partner, dueCount } = useShell();
  const claude = useClaudeStatus();
  const dot = claude === null ? "dot" : claude.state === "ready" ? "dot ready" : "dot problem";
  const status = claudeStatusText(claude);
  return (
    <nav className={collapsed ? "side rail" : "side"} aria-label="Main">
      <div className="brand">
        <img src={appIcon} alt="" />
        {!collapsed && "prepair"}
        <button
          type="button"
          className="ibtn sm toggle"
          aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          aria-expanded={!collapsed}
          title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          disabled={locked}
          onClick={onToggle}
        >
          <Icon name="panelLeft" />
        </button>
      </div>
      {ENTRIES.map(({ screen, label }) => (
        <button
          key={screen}
          type="button"
          className="nav-item"
          aria-current={screen === current ? "page" : undefined}
          aria-label={collapsed ? label : undefined}
          title={locked ? "Locked during the recall match" : collapsed ? label : undefined}
          disabled={locked}
          onClick={() => go({ screen })}
        >
          <Icon name={screen} />
          {!collapsed && label}
          {screen === "today" && dueCount > 0 && (
            <span className="count">
              {dueCount}
              <span className="hidden"> due</span>
            </span>
          )}
        </button>
      ))}
      <div className="standings">
        <Standing player={me} collapsed={collapsed} />
        <Standing player={partner} collapsed={collapsed} />
        <div className="status" title={status}>
          <span className={dot} />
          {collapsed ? <span className="hidden">{status}</span> : status}
        </div>
      </div>
    </nav>
  );
}
