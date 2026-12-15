// Settings, over the app: sections on the left, the chosen section's rows on the right, each a
// name, an optional one-line description and its control. Opened from the sidebar's Settings
// entry; closed with Esc or the close button. Not shown during a recall match.
// - Profile: name and character (the one place to edit them: the account's when signed in, this
//   computer's own otherwise), the account and the pair, setup again, and versions.
// - LeetCode: the username, saved like name and character, and what LeetCode says about it.
// - Claude Code: its status and the configuration folder prepair runs it with.
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { ClaudeFolder, LeetcodeCheck } from "../../../shared/ipc";
import type { CharacterId, PlayerIdentity } from "../../../shared/view-models";
import { errorCode, openAccountSheet } from "../account";
import { characterArt, characterLabel } from "../art";
import { accountLabel, recheckClaude, useClaudeStatus } from "../claude";
import {
  contentVersion,
  saveIdentity,
  sessionBlocked,
  useAccountState,
  useIdentity,
  useLeetcode,
} from "../data";
import { dayMonth } from "../format";
import { closeSettings, openSettings, type SettingsSection, useSettings } from "../settings";
import { useAppShell } from "../shell";
import { openWhatsNew } from "../whats-new";
import { Check, ClaudeGuidance, claudeStatusText } from "./Claude";
import { Icon, type IconName } from "./Icon";

const SECTIONS: { id: SettingsSection; label: string; icon: IconName }[] = [
  { id: "profile", label: "Profile", icon: "profile" },
  { id: "leetcode", label: "LeetCode", icon: "code" },
  { id: "claude", label: "Claude Code", icon: "terminal" },
];

const CHARACTERS: CharacterId[] = ["crab", "turtle"];

/** One setting: its name (a label when `htmlFor` names the control), description and control. */
function Row({
  name,
  htmlFor,
  description,
  children,
}: {
  name: string;
  htmlFor?: string;
  description?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="srow">
      <div className="what">
        {htmlFor ? <label htmlFor={htmlFor}>{name}</label> : <b>{name}</b>}
        {description && <span>{description}</span>}
      </div>
      {children && <div className="ctl">{children}</div>}
    </div>
  );
}

/** The words for an error main threw while saving to the account or this computer. */
function saveError(e: unknown, what: string): string {
  const code = errorCode(e);
  if (code === "inactive")
    return "prepair is in use on another computer. Switch to this one first.";
  if (code === "offline") return `You are offline. Try again once you reconnect.`;
  if (code === "bad-input") return "Letters, digits, _, - and . only, up to 40.";
  return `${what} did not save. Try again.`;
}

function IdentityForm({ identity, signedIn }: { identity: PlayerIdentity; signedIn: boolean }) {
  const [name, setName] = useState(identity.name);
  const [character, setCharacter] = useState(identity.character);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const changed = name.trim() !== identity.name || character !== identity.character;
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        setSaving(true);
        setError(null);
        saveIdentity({ name: name.trim(), character }).then(
          () => setSaving(false),
          (err: unknown) => {
            setSaving(false);
            setError(saveError(err, "Your name"));
          },
        );
      }}
    >
      <Row
        name="Display name"
        htmlFor="settings-name"
        description={
          signedIn ? "Your account's, on every computer." : "This computer's, until you sign in."
        }
      >
        <input
          id="settings-name"
          maxLength={40}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </Row>
      <Row name="Character">
        <fieldset className="chars">
          <legend className="hidden">Character</legend>
          {CHARACTERS.map((c) => (
            <label key={c}>
              <input
                type="radio"
                name="settings-character"
                value={c}
                checked={c === character}
                onChange={() => setCharacter(c)}
              />
              <img src={characterArt[c]} alt="" />
              {characterLabel[c]}
            </label>
          ))}
        </fieldset>
      </Row>
      <div className="sact">
        {error && (
          <p className="err" role="alert">
            {error}
          </p>
        )}
        {!changed && !error && <span className="saved">Saved</span>}
        <button
          type="submit"
          className="btn sm primary"
          disabled={!changed || !name.trim() || saving}
        >
          Save profile
        </button>
      </div>
    </form>
  );
}

function ProfileSection() {
  const { go } = useAppShell();
  const identity = useIdentity();
  const { account, pair } = useAccountState();
  const [version, setVersion] = useState<string | null>(null);
  useEffect(() => {
    void window.prepair.getAppInfo().then((info) => setVersion(info.version));
  }, []);
  /** The account sheet replaces Settings. */
  const sheet = (tab: "account" | "invite") => {
    closeSettings();
    openAccountSheet(tab);
  };
  return (
    <>
      {/* A fresh form whenever the saved identity changes: another account signed in, or a rename
          made on another computer arriving live. */}
      <IdentityForm
        key={`${account?.email ?? ""}|${identity.name}|${identity.character}`}
        identity={identity}
        signedIn={account !== null}
      />
      <Row name="Account" description={account?.email ?? "Not signed in"}>
        <button type="button" className="btn xs" onClick={() => sheet("account")}>
          {account ? "Account" : "Sign in"}
        </button>
      </Row>
      <Row
        name="Partner"
        description={pair ? `${pair.partner.name}, paired ${dayMonth(pair.pairedAt)}` : "None yet"}
      >
        {!pair && (
          <button type="button" className="btn xs" onClick={() => sheet("invite")}>
            Add partner
          </button>
        )}
      </Row>
      <Row name="Setup" description="Claude Code, character, pairing and placement.">
        <button
          type="button"
          className="btn xs"
          onClick={() => {
            closeSettings();
            go({ screen: "setup" });
          }}
        >
          Run setup again
        </button>
      </Row>
      <Row name="What's new" description="The changes in each version.">
        <button
          type="button"
          className="btn xs"
          disabled={!version}
          onClick={() => {
            if (!version) return;
            closeSettings();
            openWhatsNew(version);
          }}
        >
          Open
        </button>
      </Row>
      <Row name="Version">
        <span className="val num">
          {version ? `app ${version}, ` : ""}content {contentVersion}
        </span>
      </Row>
    </>
  );
}

/** One line on what LeetCode said about the saved username. */
function checkLine(username: string, check: LeetcodeCheck): string {
  switch (check.state) {
    case "found": {
      const { all, easy, medium, hard } = check.solved;
      return `Found ${username}: ${all} solved, ${easy} easy, ${medium} medium, ${hard} hard.`;
    }
    case "not-found":
      return `LeetCode has no user ${username}.`;
    case "unreachable":
      return "Could not reach LeetCode. The name is saved.";
  }
}

function LeetcodeForm({ saved, signedIn }: { saved: string | null; signedIn: boolean }) {
  const [username, setUsername] = useState(saved ?? "");
  const [line, setLine] = useState<{ text: string; tone: "ok" | "warn" } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const changed = username.trim() !== (saved ?? "");
  // A name saved here or on another computer replaces what is typed; the line stays.
  useEffect(() => setUsername(saved ?? ""), [saved]);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const name = username.trim();
        setBusy(true);
        setError(null);
        setLine(name ? { text: "Checking LeetCode", tone: "ok" } : null);
        window.prepair.setLeetcode(name).then(
          (check) => {
            setBusy(false);
            setLine(
              check && {
                text: checkLine(name, check),
                tone: check.state === "found" ? "ok" : "warn",
              },
            );
          },
          (err: unknown) => {
            setBusy(false);
            setLine(null);
            setError(saveError(err, "The username"));
          },
        );
      }}
    >
      <Row
        name="LeetCode username"
        htmlFor="settings-leetcode"
        description={signedIn ? "Saved to your account." : "Kept on this computer."}
      >
        <input
          id="settings-leetcode"
          maxLength={40}
          spellCheck={false}
          autoComplete="off"
          value={username}
          onChange={(e) => setUsername(e.target.value)}
        />
        <button type="submit" className="btn sm primary" disabled={!changed || busy}>
          Save
        </button>
      </Row>
      {(line || error) && (
        <p
          className={error ? "err sline" : `sline ${line?.tone}`}
          role={error ? "alert" : "status"}
          data-testid="leetcode-line"
        >
          {error ?? line?.text}
        </p>
      )}
    </form>
  );
}

function LeetcodeSection() {
  const saved = useLeetcode();
  const { account } = useAccountState();
  return <LeetcodeForm key={account?.email ?? ""} saved={saved} signedIn={account !== null} />;
}

function folderError(e: unknown): string {
  return errorCode(e) === "not-found"
    ? "That folder does not exist."
    : "The folder did not change. Try again.";
}

function ClaudeSection() {
  const claude = useClaudeStatus();
  const [folder, setFolder] = useState<ClaudeFolder | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    void window.prepair.getClaudeFolder().then(setFolder);
  }, []);
  /** Saves the folder change, then checks Claude Code in it at once. */
  const change = (next: Promise<ClaudeFolder>) => {
    setError(null);
    next.then(
      (saved) => {
        setFolder(saved);
        recheckClaude();
      },
      (e: unknown) => setError(folderError(e)),
    );
  };
  const path = claude && "path" in claude ? claude.path : null;
  const version = claude && "version" in claude ? claude.version : null;
  return (
    <>
      <Row name="Status">
        <Check ok={claude?.state === "ready"} />
        <span className="val" data-testid="claude-state">
          {claudeStatusText(claude)}
        </span>
        <button type="button" className="btn xs" disabled={!claude} onClick={recheckClaude}>
          Recheck
        </button>
      </Row>
      {version && (
        <Row name="Version">
          <span className="val num">{version}</span>
        </Row>
      )}
      {path && (
        <Row name="Path">
          <span className="val num">{path}</span>
        </Row>
      )}
      <Row name="Signed in as">
        <span className="val" data-testid="claude-account">
          {claude?.state === "ready"
            ? [claude.email, accountLabel(claude)].filter(Boolean).join(", ")
            : claude
              ? "Not signed in"
              : "Checking"}
        </span>
      </Row>
      <Row
        name="Profile folder"
        description={
          folder?.configDir
            ? "Used from the next Claude Code session."
            : "Claude Code's default. Used from the next session."
        }
      >
        <span className="val num" data-testid="claude-folder">
          {folder ? (folder.configDir ?? folder.defaultDir) : ""}
        </span>
        <button
          type="button"
          className="btn xs"
          onClick={() => change(window.prepair.chooseClaudeFolder())}
        >
          Choose
        </button>
        <button
          type="button"
          className="btn xs"
          disabled={!folder?.configDir}
          onClick={() => change(window.prepair.resetClaudeFolder())}
        >
          Use default
        </button>
      </Row>
      {error && (
        <p className="err sline" role="alert">
          {error}
        </p>
      )}
      {claude && claude.state !== "ready" && (
        <div className="sguide">
          <ClaudeGuidance status={claude} />
        </div>
      )}
    </>
  );
}

function Overlay({ section }: { section: SettingsSection }) {
  const dialog = useRef<HTMLDivElement>(null);
  useEffect(() => {
    dialog.current?.focus();
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape" && !sessionBlocked()) closeSettings();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const label = SECTIONS.find((s) => s.id === section)?.label ?? "";
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the backdrop closes on click; Escape too
    <div
      className="sheetbg"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) closeSettings();
      }}
    >
      <div
        ref={dialog}
        className="settings"
        role="dialog"
        aria-modal="true"
        aria-label="Settings"
        tabIndex={-1}
      >
        <nav aria-label="Settings sections">
          {SECTIONS.map((s) => (
            <button
              key={s.id}
              type="button"
              className="nav-item"
              aria-current={s.id === section ? "page" : undefined}
              onClick={() => openSettings(s.id)}
            >
              <Icon name={s.icon} />
              {s.label}
            </button>
          ))}
        </nav>
        <div className="pane">
          <header>
            <h2>{label}</h2>
            <button
              type="button"
              className="ibtn sm"
              aria-label="Close settings"
              title="Close (Esc)"
              onClick={closeSettings}
            >
              <Icon name="close" />
            </button>
          </header>
          {section === "profile" && <ProfileSection />}
          {section === "leetcode" && <LeetcodeSection />}
          {section === "claude" && <ClaudeSection />}
        </div>
      </div>
    </div>
  );
}

/** Settings over the app while it is open. */
export function Settings() {
  const section = useSettings();
  return section ? <Overlay section={section} /> : null;
}
