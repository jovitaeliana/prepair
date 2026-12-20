// First-run setup, full window: Claude Code check, name and character, where pairing lives,
// placement.
// Also reachable from Settings. Finishing saves the name and character (the account's when signed
// in, this computer's otherwise, so a later first sign-in starts from them) and marks setup done.
// Skipping placement declines it in every track that offers it, for the account. A track whose
// placement is finished or declined offers a retake, which puts its first probe back on offer.
import { useState } from "react";
import { GAMES, PLACEMENT_TIERS } from "../../../shared/ladder";
import type { CharacterId, Tier, Track } from "../../../shared/view-models";
import { appIcon } from "../art";
import { recheckClaude, useClaudeStatus } from "../claude";
import { CharacterPicker } from "../components/CharacterPicker";
import { ClaudeChecks, ClaudeGuidance } from "../components/Claude";
import { Emblem } from "../components/Rank";
import {
  declinePlacement,
  retakePlacement,
  saveIdentity,
  startRankedGame,
  useAccountState,
  useRanked,
} from "../data";
import { errorMessage } from "../drill";
import { saveProfile } from "../profile";
import { rankLabel, tierLabel, trackLabel } from "../rank";
import { useAppShell } from "../shell";

const STEPS = ["Claude Code", "Character", "Pair", "Placement"] as const;

export function Setup() {
  const { go } = useAppShell();
  const { account, local } = useAccountState();
  const saved = account ?? local;
  const claude = useClaudeStatus();
  const ranked = useRanked();
  const [step, setStep] = useState(0);
  const [track, setTrack] = useState<Track>("dsa");
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState(saved?.name ?? "");
  const [character, setCharacter] = useState<CharacterId>(saved?.character ?? "crab");

  function finish() {
    saveIdentity({ name: name.trim(), character }).catch((e: unknown) =>
      console.error("The name from setup did not save:", e),
    );
    saveProfile({ setupComplete: true });
    go({ screen: "today" });
  }

  /** Starts the track's placement probe, or declines placement everywhere; then setup is done. */
  async function settle(action: () => Promise<unknown>) {
    if (starting) return;
    setStarting(true);
    setError(null);
    try {
      await action();
      finish();
    } catch (e) {
      setError(errorMessage(e));
      setStarting(false);
    }
  }

  /** Puts the track's placement back on offer and shows it; setup stays open. */
  async function retake(t: Track) {
    if (starting) return;
    setStarting(true);
    setError(null);
    try {
      await retakePlacement(t);
      setTrack(t);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setStarting(false);
    }
  }

  const next = (
    <button type="button" className="btn primary big" onClick={() => setStep(step + 1)}>
      Next
    </button>
  );
  // Placement per track while main offers it; a track it is not offered in starts where it is.
  const tracks = ["dsa", "system-design"] as const;
  const offered = tracks.filter((t) => ranked?.tracks[t].placement);
  const retakable = tracks.filter((t) => ranked?.tracks[t].placementRetake);
  const shownTrack = offered.includes(track) ? track : (offered[0] ?? "dsa");
  const placement = ranked?.tracks[shownTrack].placement ?? null;
  const parts = GAMES.placement;
  const partCount = parts.trace + parts.trigger + parts.coding;
  /** Where passing a probe leads: the next probe's tier, or the probe's own at the top. */
  const passTo = (tier: Tier) => {
    const order = PLACEMENT_TIERS[shownTrack];
    return order[order.indexOf(tier) + 1] ?? tier;
  };

  return (
    <section className="screen full">
      <div className="wiz">
        <img src={appIcon} alt="prepair" />
        <div className="dots">
          {STEPS.map((label, i) => (
            <button
              key={label}
              type="button"
              aria-label={label}
              className={i < step ? "done" : undefined}
              aria-current={i === step ? "step" : undefined}
              // Steps after the name are reachable only once a name is set.
              disabled={i > 1 && !name.trim()}
              onClick={() => setStep(i)}
            />
          ))}
        </div>

        {step === 0 && (
          <div className="step">
            <h1>Claude Code</h1>
            <p>The examiner runs on your own Claude Code install and subscription.</p>
            <div className="panel">
              <ClaudeChecks status={claude} />
            </div>
            <ClaudeGuidance status={claude} />
            <div className="row">
              {claude?.state !== "ready" && (
                <button
                  type="button"
                  className="btn big"
                  onClick={recheckClaude}
                  disabled={!claude}
                >
                  Check again
                </button>
              )}
              {next}
            </div>
          </div>
        )}

        {step === 1 && (
          <div className="step">
            <h1>Pick a character</h1>
            <p>Your partner sees it beside your rank.</p>
            <CharacterPicker value={character} onChange={setCharacter} />
            <div className="field">
              <label htmlFor="setup-name">Display name</label>
              <input id="setup-name" value={name} onChange={(e) => setName(e.target.value)} />
            </div>
            <button
              type="button"
              className="btn primary big"
              disabled={!name.trim()}
              onClick={() => setStep(2)}
            >
              Next
            </button>
          </div>
        )}

        {step === 2 && (
          <div className="step">
            <h1>Pair with a friend</h1>
            <p>
              Paired, you see each other's rank, activity and notes. It needs a Google sign-in and
              can wait: use Add partner in the sidebar whenever you like.
            </p>
            {next}
          </div>
        )}

        {step === 3 && (
          <div className="step">
            <h1>Placement</h1>
            <p>
              Each probe takes about {placement?.minutes ?? parts.minutes} minutes. Pass one and the
              next one follows. The result replaces your rank.
            </p>
            {offered.length > 1 && (
              <div className="row">
                {offered.map((t) => (
                  <button
                    key={t}
                    type="button"
                    className={t === shownTrack ? "btn sm primary" : "btn sm"}
                    aria-pressed={t === shownTrack}
                    onClick={() => setTrack(t)}
                  >
                    {trackLabel(t)}
                  </button>
                ))}
              </div>
            )}
            {placement ? (
              <div className="panel probes" data-testid="placement-probes">
                {placement.probes.slice(0, 3).map((tier, i) => (
                  <div key={tier} className={i === 0 ? "r" : "r later"}>
                    <Emblem rank={{ tier, subtier: 1 }} />
                    <div>
                      <b>{tierLabel(tier)} probe</b>
                      <div className="sub">
                        {i === 0
                          ? `${partCount} parts, ${placement.minutes} min`
                          : `After a ${tierLabel(placement.probes[i - 1] ?? tier)} pass`}
                      </div>
                    </div>
                    <span className="sub">
                      Pass: {rankLabel({ tier: passTo(tier), subtier: 1 })}
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <p className="muted">No placement on offer.</p>
            )}
            {retakable.length > 0 && (
              <div className="row">
                {retakable.map((t) => (
                  <button
                    key={t}
                    type="button"
                    className="btn sm"
                    disabled={starting}
                    onClick={() => void retake(t)}
                  >
                    Retake {trackLabel(t)} placement
                  </button>
                ))}
              </div>
            )}
            {error && (
              <p className="minus" role="alert">
                {error}
              </p>
            )}
            <div className="row">
              {placement ? (
                <button
                  type="button"
                  className="btn big"
                  disabled={starting}
                  onClick={() => void settle(() => Promise.all(offered.map(declinePlacement)))}
                >
                  Skip placement
                </button>
              ) : (
                <button type="button" className="btn big" onClick={finish}>
                  Done
                </button>
              )}
              {placement && (
                <button
                  type="button"
                  className="btn primary big"
                  disabled={starting}
                  onClick={() => void settle(() => startRankedGame(shownTrack, "placement"))}
                >
                  Start {trackLabel(shownTrack)} placement
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
