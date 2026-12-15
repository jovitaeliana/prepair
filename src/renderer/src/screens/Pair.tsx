// The two players side by side per track and overall, activity, and the partner's latest notes.
// Before pairing the partner's side is an empty slot that says what pairing gives and opens the
// account sheet on sign-in, invite or join.
import type { ReactNode } from "react";
import type { PlayerStanding, Rank, TrackStanding } from "../../../shared/view-models";
import { openAccountSheet } from "../account";
import { characterArt } from "../art";
import { History } from "../components/History";
import { Emblem } from "../components/Rank";
import { useAccountState, usePair } from "../data";
import { activityRr, activityText, ago } from "../format";
import { compareRanks, rankLabel } from "../rank";

const Ahead = () => <span className="lead">Ahead</span>;
const None = () => <div className="muted">-</div>;

/** One side of a rank row. The local player's side reads right to left, towards the middle. */
function RankCell({
  rank,
  rr,
  left,
  ahead,
}: {
  rank: Rank;
  rr?: number;
  left: boolean;
  ahead: boolean;
}) {
  const text = (
    <div>
      <b>{rankLabel(rank)}</b>
      {rr !== undefined && <div className="num muted">{rr} RR</div>}
    </div>
  );
  const emblem = <Emblem rank={rank} />;
  return left ? (
    <div>
      {ahead && <Ahead />}
      {text}
      {emblem}
    </div>
  ) : (
    <div>
      {emblem}
      {text}
      {ahead && <Ahead />}
    </div>
  );
}

function TrackRow({
  label,
  me,
  partner,
}: {
  label: string;
  me: TrackStanding;
  partner: TrackStanding | undefined;
}) {
  const both = me.state === "ranked" && partner?.state === "ranked";
  const side = (
    standing: TrackStanding | undefined,
    other: TrackStanding | undefined,
    left: boolean,
  ): ReactNode =>
    !standing ? (
      <None />
    ) : standing.state === "ranked" ? (
      <RankCell
        rank={standing.rank}
        rr={standing.rank.rr}
        left={left}
        ahead={both && other?.state === "ranked" && compareRanks(standing.rank, other.rank) > 0}
      />
    ) : (
      <div className="muted">Opens at {rankLabel(standing.opensAt)} DSA</div>
    );
  return (
    <div className="vrow">
      {side(me, partner, true)}
      <div>{label}</div>
      {side(partner, me, false)}
    </div>
  );
}

function StatRow({
  label,
  me,
  partner,
  unit,
}: {
  label: string;
  me: number;
  partner: number | undefined;
  unit?: string;
}) {
  const fmt = (n: number) => (unit ? `${n} ${unit}` : String(n));
  return (
    <div className="vrow">
      <div>
        {partner !== undefined && me > partner && <Ahead />}
        <span className="num">{fmt(me)}</span>
      </div>
      <div>{label}</div>
      {partner === undefined ? (
        <None />
      ) : (
        <div>
          <span className="num">{fmt(partner)}</span>
          {partner > me && <Ahead />}
        </div>
      )}
    </div>
  );
}

function Head({ player }: { player: PlayerStanding }) {
  return (
    <div className="vh">
      <img className="av" src={characterArt[player.character]} alt="" />
      <b>{player.name}</b>
    </div>
  );
}

/** The partner's place before pairing: what it gives, and the way in. */
function Slot() {
  const { account } = useAccountState();
  return (
    <div className="vh slot">
      <b>No partner yet</b>
      <span className="muted">
        Pair with a friend to see each other's rank, activity and notes.
      </span>
      {account ? (
        <div className="row">
          <button type="button" className="btn sm" onClick={() => openAccountSheet("invite")}>
            Invite
          </button>
          <button type="button" className="btn sm" onClick={() => openAccountSheet("join")}>
            Join
          </button>
        </div>
      ) : (
        <div className="row">
          <button type="button" className="btn sm" onClick={() => openAccountSheet("invite")}>
            Sign in to pair
          </button>
        </div>
      )}
    </div>
  );
}

export function Pair() {
  const { me, partner, activity, partnerNotes } = usePair();
  const overallCompare = partner ? compareRanks(me.overall.rank, partner.overall.rank) : 0;
  return (
    <section className="screen">
      <header className="page">
        <History />
        <h1>Pair</h1>
      </header>
      <div className="versus">
        <Head player={me} />
        <div className="vs">vs</div>
        {partner ? <Head player={partner} /> : <Slot />}
        <TrackRow label="DSA" me={me.tracks.dsa} partner={partner?.tracks.dsa} />
        <TrackRow
          label="System design"
          me={me.tracks["system-design"]}
          partner={partner?.tracks["system-design"]}
        />
        <div className="vrow">
          <RankCell rank={me.overall.rank} left ahead={overallCompare > 0} />
          <div>Overall</div>
          {partner ? (
            <RankCell rank={partner.overall.rank} left={false} ahead={overallCompare < 0} />
          ) : (
            <None />
          )}
        </div>
        <StatRow
          label="Subconcepts mastered"
          me={me.subconceptsMastered}
          partner={partner?.subconceptsMastered}
        />
        <StatRow
          label="Review streak"
          me={me.reviewStreakDays}
          partner={partner?.reviewStreakDays}
          unit="days"
        />
      </div>
      <div className="two even">
        <div className="panel feed">
          <h2>Activity</h2>
          {activity.length === 0 && <p className="muted">Nothing yet.</p>}
          <ul className="list">
            {activity.map((item) => {
              const player = item.actor === "me" ? me : partner;
              if (!player) return null;
              const rr = activityRr(item.event);
              return (
                <li key={item.id}>
                  <div className="who">
                    <img className="av" src={characterArt[player.character]} alt="" />
                    {activityText(item.event, item.actor === "me" ? "You" : player.name)}
                  </div>
                  <span className={rr ? "num plus" : "num muted"}>
                    {rr === null ? "" : rr > 0 ? `+${rr}` : rr}
                  </span>
                  <span className="num muted">{ago(item.at)}</span>
                </li>
              );
            })}
          </ul>
        </div>
        {partner && partnerNotes && (
          <div className="panel feed notes-card">
            <h2>
              {partner.name}'s notes: {partnerNotes.subconcept}
            </h2>
            <div className="body">{partnerNotes.body}</div>
          </div>
        )}
      </div>
    </section>
  );
}
