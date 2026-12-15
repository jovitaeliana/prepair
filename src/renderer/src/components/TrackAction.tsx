// The ranked game a track offers now, as one line and at most one button: on Today's rank cards
// (the card's footer) and on the Ladder's current tier row. Everything comes from main's ranked
// status and the player's standing; the button starts the game, whose screen then covers the app.
// Placement also has a second button that declines it and keeps the rank held.
import { useRef, useState } from "react";
import type { GameKind } from "../../../shared/ipc";
import { demoteCrossing } from "../../../shared/ladder";
import type { Track } from "../../../shared/view-models";
import { declinePlacement, startRankedGame, useRanked, useShell } from "../data";
import { errorMessage } from "../drill";
import { dateTime } from "../format";
import { rankLabel, tierLabel } from "../rank";
import { Icon } from "./Icon";

export interface TrackOffer {
  text: string;
  /** "go": a game to play; "due": the weekly drop is near; "wait": nothing to play yet. */
  tone: "go" | "due" | "wait";
  /** The game the button starts, or null for a line alone. */
  start: { kind: GameKind; label: string } | null;
  /** Placement only: the label of the button that declines it, naming the rank kept. */
  keep: string | null;
}

/**
 * What the track offers, in order: placement while offered, the promotion game, the rank defence,
 * a promotion game cooling down, then a weekly drop that is near. Null when there is nothing.
 */
export function useTrackOffer(track: Track): TrackOffer | null {
  const ranked = useRanked()?.tracks[track];
  const standing = useShell().me.tracks[track];
  if (!ranked || standing.state !== "ranked") return null;
  const { placement, promotion, defence, nextDropAt } = ranked;
  if (placement) {
    return {
      text: `Placement, ${tierLabel(placement.tier)} probe, ${placement.minutes} min`,
      tone: "go",
      start: { kind: "placement", label: "Start" },
      keep: `Keep ${rankLabel(standing.rank)}`,
    };
  }
  if (promotion.state === "available") {
    return {
      text: `Promotion game, ${promotion.minutes} min`,
      tone: "go",
      start: { kind: "promotion", label: "Play" },
      keep: null,
    };
  }
  const dropsTo = demoteCrossing(track, standing.rank);
  const canDrop = rankLabel(dropsTo) !== rankLabel(standing.rank);
  const drop =
    nextDropAt !== null && canDrop
      ? `Drops to ${rankLabel(dropsTo)} ${dateTime(nextDropAt)}`
      : null;
  if (drop && defence.state === "available") {
    return { text: drop, tone: "due", start: { kind: "defence", label: "Defend" }, keep: null };
  }
  if (promotion.state === "cooling-down") {
    return {
      text: `Promotion game from ${dateTime(promotion.until)}`,
      tone: "wait",
      start: null,
      keep: null,
    };
  }
  if (drop && standing.defenceInDays !== null) {
    const opens = defence.state === "closed" && defence.opensAt !== null ? defence.opensAt : null;
    return {
      text: opens ? `${drop}. Defence from ${dateTime(opens)}` : drop,
      tone: "due",
      start: null,
      keep: null,
    };
  }
  return null;
}

/** The offer as a line and its button. `className` is the card footer's or the tier row's. */
export function TrackAction({
  track,
  offer,
  className,
}: {
  track: Track;
  offer: TrackOffer;
  className: string;
}) {
  const [busy, setBusy] = useState(false);
  // A ref as well, so a second click before the re-render does nothing.
  const acting = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const start = offer.start;
  async function act(action: () => Promise<void>) {
    if (acting.current) return;
    acting.current = true;
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      acting.current = false;
      setBusy(false);
    }
  }
  return (
    <div className={className} data-testid={`offer-${track}`} data-tone={offer.tone}>
      {offer.tone === "wait" && <Icon name="lock" className="ic muted" />}
      <span
        className={error ? "sub err" : offer.tone === "due" ? "sub warn" : "sub"}
        role={error ? "alert" : undefined}
      >
        {error ?? offer.text}
      </span>
      {start && (
        <button
          type="button"
          className={offer.tone === "go" ? "btn sm primary" : "btn sm"}
          disabled={busy}
          onClick={() => void act(() => startRankedGame(track, start.kind))}
        >
          {start.label}
        </button>
      )}
      {offer.keep && (
        <button
          type="button"
          className="btn sm"
          disabled={busy}
          onClick={() => void act(() => declinePlacement(track))}
        >
          {offer.keep}
        </button>
      )}
    </div>
  );
}
