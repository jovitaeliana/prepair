// First-run setup, full window: Claude Code check, name and character, where pairing lives,
// placement.
// Also reachable from Settings. Finishing saves the name and character (the account's when signed
// in, this computer's otherwise, so a later first sign-in starts from them) and marks setup done.
import { useState } from "react";
import type { CharacterId } from "../../../shared/view-models";
import { appIcon } from "../art";
import { recheckClaude, useClaudeStatus } from "../claude";
import { CharacterPicker } from "../components/CharacterPicker";
import { ClaudeChecks, ClaudeGuidance } from "../components/Claude";
import { Emblem } from "../components/Rank";
import { saveIdentity, useAccountState, usePlacement } from "../data";
import { saveProfile } from "../profile";
import { tierLabel, trackLabel } from "../rank";
import { useAppShell } from "../shell";

const STEPS = ["Claude Code", "Character", "Pair", "Placement"] as const;

export function Setup() {
  const { go } = useAppShell();
  const { account, local } = useAccountState();
  const saved = account ?? local;
  const claude = useClaudeStatus();
  const placement = usePlacement();
  const [step, setStep] = useState(0);
  const [name, setName] = useState(saved?.name ?? "");
  const [character, setCharacter] = useState<CharacterId>(saved?.character ?? "crab");

  function finish() {
    saveIdentity({ name: name.trim(), character }).catch((e: unknown) =>
      console.error("The name from setup did not save:", e),
    );
    saveProfile({ setupComplete: true });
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
