// Character and name, Claude Code status, the pair, and a way back into setup. This is the one
// place to change name and character. Signed in it changes the account's, which the partner and
// the account's other computers see; signed out it changes this computer's own.
import { useState } from "react";
import type { PlayerIdentity } from "../../../shared/view-models";
import { errorCode, openAccountSheet } from "../account";
import { characterArt } from "../art";
import { accountLabel, recheckClaude, useClaudeStatus } from "../claude";
import { CharacterPicker } from "../components/CharacterPicker";
import { Check, ClaudeGuidance, claudeStatusText } from "../components/Claude";
import { History } from "../components/History";
import { contentVersion, saveIdentity, useAccountState, useIdentity } from "../data";
import { dayMonth } from "../format";
import { useProfile } from "../profile";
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

function saveError(e: unknown): string {
  const code = errorCode(e);
  if (code === "inactive")
    return "prepair is in use on another computer. Switch to this one first.";
  if (code === "offline") return "You are offline. Your name saves once you reconnect.";
  return "Your name did not save. Try again.";
}

function ProfileForm({ identity }: { identity: PlayerIdentity }) {
  const [name, setName] = useState(identity.name);
  const [character, setCharacter] = useState(identity.character);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const changed = name.trim() !== identity.name || character !== identity.character;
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
            disabled={!changed || !name.trim() || saving}
            onClick={() => {
              setSaving(true);
              setError(null);
              saveIdentity({ name: name.trim(), character }).then(
                () => setSaving(false),
                (e: unknown) => {
                  setSaving(false);
                  setError(saveError(e));
                },
              );
            }}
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
      {error && (
        <p className="err" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

export function Profile() {
  const { go } = useAppShell();
  const profile = useProfile();
  const identity = useIdentity();
  const { account, pair } = useAccountState();
  if (!profile) return null;
  return (
    <section className="screen">
      {/* A fresh form whenever the saved identity changes: another account signed in, or a rename
          made on another computer arriving live. */}
      <ProfileForm
        key={`${account?.email ?? ""}|${identity.name}|${identity.character}`}
        identity={identity}
      />
      <div className="two even">
        <ClaudePanel />
        <div className="panel">
          {pair ? (
            <div className="kv">
              <img className="av" src={characterArt[pair.partner.character]} alt="" />
              <b>Partner</b>
              <span className="span">
                {pair.partner.name}, paired {dayMonth(pair.pairedAt)}
              </span>
            </div>
          ) : (
            <div className="kv">
              <span />
              <b>Partner</b>
              <span className="muted">None yet</span>
              <button type="button" className="btn xs" onClick={() => openAccountSheet("invite")}>
                Add partner
              </button>
            </div>
          )}
          <div className="kv">
            <span />
            <span className="muted">Content</span>
            <span className="num">{contentVersion}</span>
            <button type="button" className="btn xs" onClick={() => go({ screen: "setup" })}>
              Run setup again
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
