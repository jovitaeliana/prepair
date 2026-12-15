// The ranked game a track offers now, as one line and at most one button: on Today's rank cards
// (the card's footer) and on the Ladder's current tier row. Everything comes from main's ranked
// status and the player's standing; the button starts the game, whose screen then covers the app.
import { useState } from "react";
import type { GameKind } from "../../../shared/ipc";
import { demoteCrossing } from "../../../shared/ladder";
import type { Track } from "../../../shared/view-models";
import { startRankedGame, useRanked, useShell } from "../data";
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
    };
  }
  if (promotion.state === "available") {
    return {
      text: `Promotion game, ${promotion.minutes} min`,
      tone: "go",
      start: { kind: "promotion", label: "Play" },
    };
  }
  const dropsTo = demoteCrossing(track, standing.rank);
  const canDrop = rankLabel(dropsTo) !== rankLabel(standing.rank);
  const drop =
    nextDropAt !== null && canDrop
      ? `Drops to ${rankLabel(dropsTo)} ${dateTime(nextDropAt)}`
      : null;
  if (drop && defence.state === "available") {
    return { text: drop, tone: "due", start: { kind: "defence", label: "Defend" } };
  }
  if (promotion.state === "cooling-down") {
    return { text: `Promotion game from ${dateTime(promotion.until)}`, tone: "wait", start: null };
  }
  if (drop && standing.defenceInDays !== null) {
    const opens = defence.state === "closed" && defence.opensAt !== null ? defence.opensAt : null;
    return {
      text: opens ? `${drop}. Defence from ${dateTime(opens)}` : drop,
      tone: "due",
      start: null,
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
  const [error, setError] = useState<string | null>(null);
  const start = offer.start;
  async function play(kind: GameKind) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await startRankedGame(track, kind);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className={className} data-testid={`offer-${track}`} data-tone={offer.tone}>
      {offer.tone === "wait" && <Icon name="lock" className="ic muted" />}
      <span
        className={error ? "sub minus" : offer.tone === "due" ? "sub warn" : "sub"}
        role={error ? "alert" : undefined}
      >
        {error ?? offer.text}
      </span>
      {start && (
        <button
          type="button"
          className={offer.tone === "go" ? "btn sm primary" : "btn sm"}
          disabled={busy}
          onClick={() => void play(start.kind)}
        >
          {start.label}
        </button>
      )}
    </div>
  );
}
