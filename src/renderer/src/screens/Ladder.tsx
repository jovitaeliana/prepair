import { useState } from "react";
import {
  type LadderSubconcept,
  type LadderTier,
  type LadderView,
  LOOP_STEPS,
  type Rank,
  type Track,
} from "../../../shared/view-models";
import { characterArt } from "../art";
import { History } from "../components/History";
import { Icon } from "../components/Icon";
import { Emblem } from "../components/Rank";
import { useLadder } from "../data";
import { rankLabel, tierLabel, trackLabel } from "../rank";
import { useAppShell } from "../shell";

const TRACKS: Track[] = ["dsa", "system-design"];

/** Seven squares, one per loop step: done, current, or not yet. */
function StepDots({ subconcept }: { subconcept: LadderSubconcept }) {
  const { progress } = subconcept;
  if (progress.state === "new") return null;
  const current =
    progress.state === "mastered" ? LOOP_STEPS.length : LOOP_STEPS.indexOf(progress.step);
  return (
    <span className="st7" aria-hidden="true">
      {LOOP_STEPS.map((step, i) => (
        <i key={step} className={i < current ? "on" : i === current ? "now" : undefined} />
      ))}
    </span>
  );
}

function SubconceptChip({ subconcept }: { subconcept: LadderSubconcept }) {
  const { go } = useAppShell();
  const { progress } = subconcept;
  const className =
    progress.state === "new" ? "cl new" : progress.state === "in-progress" ? "cl cur" : "cl";
  if (!subconcept.open) {
    return (
      <div className={className}>
        <span>{subconcept.name}</span>
        <StepDots subconcept={subconcept} />
      </div>
    );
  }
  return (
    <button
      type="button"
      className={className}
      onClick={() => go({ screen: "subconcept", id: subconcept.id })}
    >
      <span>{subconcept.name}</span>
      <StepDots subconcept={subconcept} />
    </button>
  );
}

function TierBlock({
  tier,
  track,
  promotion,
}: {
  tier: LadderTier;
  track: Track;
  /** Set on the current tier: the promotion game shows above it. */
  promotion: LadderView["promotion"] | null;
}) {
  return (
    <>
      {promotion && (
        <div className="gate">
          <Icon name="lock" />
          <b>Promotion game</b>
          <span>
            Opens at {tierLabel(tier.tier)} 3, 100 RR. {promotion.minutes} min, unlabelled.
          </span>
          <span className="num">pass &gt; {promotion.passPercent}%</span>
        </div>
      )}
      <TierRow tier={tier} track={track} />
      {tier.patterns.length > 0 && (
        <div className="matrix">
          {tier.patterns.map((pattern) => (
            <div key={pattern.name} className="pat">
              <h3>{pattern.name}</h3>
              {pattern.subconcepts.map((subconcept) => (
                <SubconceptChip key={subconcept.id} subconcept={subconcept} />
              ))}
            </div>
          ))}
        </div>
      )}
    </>
  );
}

/** The emblem a tier row shows: a player's rank in it, else its top or bottom subtier. */
function tierEmblem(tier: LadderTier): Rank {
  const held = tier.players[0];
  if (held) return held.rank;
  return { tier: tier.tier, subtier: tier.state === "locked" ? 1 : 3 };
}

function TierRow({ tier, track }: { tier: LadderTier; track: Track }) {
  const right =
    tier.players.length > 0 ? (
      <span className="who">
        {tier.players.map((player) => (
          <span key={player.name} className="who">
            <img className="av" src={characterArt[player.character]} alt="" />
            {player.name}, {rankLabel(player.rank)}
          </span>
        ))}
      </span>
    ) : tier.state === "locked" ? (
      <span className="num muted">{tier.subconceptCount} subconcepts</span>
    ) : (
      <span className="num muted">{tier.state === "placed" ? "placed above" : "cleared"}</span>
    );
  const className =
    tier.state === "locked" ? "tier lock" : tier.state === "current" ? "tier cur" : "tier";
  return (
    <div className={className} data-track={track}>
      <Emblem rank={tierEmblem(tier)} />
      <b>{tierLabel(tier.tier)}</b>
      <span className="muted">{tier.blurb}</span>
      {right}
    </div>
  );
}

export function Ladder() {
  const [track, setTrack] = useState<Track>("dsa");
  const ladder = useLadder(track);
  const top = [...ladder.tiers].reverse();

  return (
    <section className="screen">
      <header className="page">
        <History />
        <h1>Ladder</h1>
        <div className="end">
          {TRACKS.map((t) => (
            <button
              key={t}
              type="button"
              className={t === track ? "btn sm primary" : "btn sm"}
              aria-pressed={t === track}
              onClick={() => setTrack(t)}
            >
              {trackLabel(t)}
            </button>
          ))}
        </div>
      </header>
      <div className="tower">
        {top.map((tier) => (
          <TierBlock
            key={tier.tier}
            tier={tier}
            track={track}
            promotion={tier.state === "current" ? ladder.promotion : null}
          />
        ))}
      </div>
    </section>
  );
}
