import type { Rank, TrackRank } from "../../../shared/view-models";
import { rankEmblem } from "../art";
import { rankLabel } from "../rank";

/** A rank emblem. Pass size "small" when it is drawn at 24 px or less. */
export function Emblem({
  rank,
  size = "full",
  className = "rk",
}: {
  rank: Rank;
  size?: "full" | "small";
  className?: string;
}) {
  return <img className={className} src={rankEmblem(rank, size)} alt={rankLabel(rank)} />;
}

/** The three subtier segments; the current one fills with RR. */
export function RrSegments({ rank, partner = false }: { rank: TrackRank; partner?: boolean }) {
  return (
    <div className={partner ? "segs partner" : "segs"} aria-hidden="true">
      {([1, 2, 3] as const).map((subtier) =>
        subtier < rank.subtier ? (
          <span key={subtier} className="done" />
        ) : subtier === rank.subtier ? (
          <span key={subtier}>
            <i style={{ width: `${rank.rr}%` }} />
          </span>
        ) : (
          <span key={subtier} />
        ),
      )}
    </div>
  );
}
