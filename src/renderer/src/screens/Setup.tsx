// First-run setup, full window: Claude Code check, name and character, pair code, placement.
// Also reachable from Profile. Finishing saves the profile and marks setup complete.
import { useState } from "react";
import type { CharacterId } from "../../../shared/view-models";
import { appIcon } from "../art";
import { recheckClaude, useClaudeStatus } from "../claude";
import { CharacterPicker } from "../components/CharacterPicker";
import { ClaudeChecks, ClaudeGuidance } from "../components/Claude";
import { Emblem } from "../components/Rank";
import { usePlacement, useProfileMeta } from "../data";
import { saveProfile, useProfile } from "../profile";
import { tierLabel, trackLabel } from "../rank";
import { useAppShell } from "../shell";

const STEPS = ["Claude Code", "Character", "Pair", "Placement"] as const;

export function Setup() {
  const { go } = useAppShell();
  const profile = useProfile();
  const claude = useClaudeStatus();
  const meta = useProfileMeta();
  const placement = usePlacement();
  const [step, setStep] = useState(0);
  const [name, setName] = useState(profile?.name ?? "");
  const [character, setCharacter] = useState<CharacterId>(profile?.character ?? "crab");
  const [partnerCode, setPartnerCode] = useState("");

  function finish() {
    saveProfile({ name: name.trim(), character, setupComplete: true });
    go({ screen: "today" });
  }

  const next = (
    <button type="button" className="btn primary big" onClick={() => setStep(step + 1)}>
      Next
    </button>
  );
  const first = placement.tiers[0];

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
              Send your code to your partner, or enter theirs. You both get the same content and see
              each other's rank.
            </p>
            <span className="code-in">{meta.pairCode}</span>
            <div className="field">
              <label htmlFor="setup-partner-code">Partner's code</label>
              <input
                id="setup-partner-code"
                placeholder="XXXX-XXXX"
                value={partnerCode}
                onChange={(e) => setPartnerCode(e.target.value)}
              />
            </div>
            {next}
          </div>
        )}

        {step === 3 && (
          <div className="step">
            <h1>Placement</h1>
            <p>
              Short probes, one per tier, starting at {first ? tierLabel(first) : ""}. About{" "}
              {placement.minutesEach} minutes each: two traces, three triggers, one easy. Pass one
              and the next follows.
            </p>
            <div className="placement">
              {placement.tiers.map((tier, i) => (
                <Emblem
                  key={tier}
                  rank={{ tier, subtier: 1 }}
                  className={i === 0 ? "rk" : i === 1 ? "rk dim" : "rk dimmer"}
                />
              ))}
            </div>
            <div className="row">
              {/* Placement games arrive with milestone 4. */}
              <button type="button" className="btn primary big" disabled title="Not built yet">
                Start {trackLabel(placement.track)} placement
              </button>
              <button type="button" className="btn big" onClick={finish}>
                Skip for now
              </button>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
