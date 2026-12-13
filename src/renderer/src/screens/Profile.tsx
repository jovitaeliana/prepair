// Character and name, Claude Code status, the pair, and a way back into setup.
import { useState } from "react";
import { characterArt } from "../art";
import { accountLabel, recheckClaude, useClaudeStatus } from "../claude";
import { CharacterPicker } from "../components/CharacterPicker";
import { Check, ClaudeGuidance, claudeStatusText } from "../components/Claude";
import { History } from "../components/History";
import { useProfileMeta } from "../data";
import { dayMonth } from "../format";
import { type LocalProfile, saveProfile, useProfile } from "../profile";
import { useAppShell } from "../shell";

function ClaudePanel() {
  const claude = useClaudeStatus();
  const summary =
    claude?.state === "ready" ? (
      <>
        <span className="num">{claude.version}</span>, signed in
      </>
    ) : claude?.state === "logged_out" || claude?.state === "outdated" ? (
      <span className="num">{claude.version}</span>
    ) : (
      claudeStatusText(claude)
    );
  const path = claude && claude.state !== "missing" ? claude.path : null;
  return (
    <div className="panel">
      <div className="kv">
        <Check ok={claude?.state === "ready"} />
        <b>Claude Code</b>
        <span>{summary}</span>
        <button type="button" className="btn xs" onClick={recheckClaude} disabled={!claude}>
          Check again
        </button>
      </div>
      {path && (
        <div className="kv">
          <span />
          <span className="muted">Path</span>
          <span className="num span">{path}</span>
        </div>
      )}
      {claude?.state === "ready" && (
        <div className="kv">
          <span />
          <span className="muted">Account</span>
          <span className="span">{accountLabel(claude)}</span>
        </div>
      )}
      {claude && claude.state !== "ready" && (
        <div className="kv">
          <span />
          <div className="wide">
            <ClaudeGuidance status={claude} />
          </div>
        </div>
      )}
    </div>
  );
}

function ProfileForm({ profile }: { profile: LocalProfile }) {
  const [name, setName] = useState(profile.name);
  const [character, setCharacter] = useState(profile.character);
  const changed = name.trim() !== profile.name || character !== profile.character;
  return (
    <>
      <header className="page">
        <History />
        <h1>Profile</h1>
        <div className="end">
          {!changed && <span className="saved">Saved</span>}
          <button
            type="button"
            className="btn primary"
            disabled={!changed || !name.trim()}
            onClick={() => saveProfile({ ...profile, name: name.trim(), character })}
          >
            Save profile
          </button>
        </div>
      </header>
      <div className="field">
        <label htmlFor="profile-name">Display name</label>
        <input id="profile-name" value={name} onChange={(e) => setName(e.target.value)} />
      </div>
      <CharacterPicker value={character} onChange={setCharacter} />
    </>
  );
}

export function Profile() {
  const { go, matchSubconceptId } = useAppShell();
  const profile = useProfile();
  const meta = useProfileMeta();
  if (!profile) return null;
  return (
    <section className="screen">
      <ProfileForm profile={profile} />
      <div className="two even">
        <ClaudePanel />
        <div className="panel">
          <div className="kv">
            <img className="av" src={characterArt[meta.partner.character]} alt="" />
            <b>Partner</b>
            <span className="span">
              {meta.partner.name}, paired {dayMonth(meta.pairedAt)}
            </span>
          </div>
          <div className="kv">
            <span />
            <span className="muted">Pair code</span>
            <span className="num span">{meta.pairCode}</span>
          </div>
          <div className="kv">
            <span />
            <span className="muted">Content</span>
            <span className="num">{meta.contentVersion}</span>
            <button
              type="button"
              className="btn xs"
              disabled={matchSubconceptId !== null}
              title={matchSubconceptId ? "Finish the recall match first" : undefined}
              onClick={() => go({ screen: "setup" })}
            >
              Run setup again
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
