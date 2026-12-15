// The account sheet, opened from the player's own standing or "Add partner" in the left sidebar.
// Signed out it offers sign-in and says what it is for; the app is fully usable without it.
// Signed in it holds the account (sync of attempts and notes, notes to check, sign out) and, until
// paired, the invite and join tabs. Name and character are edited on Profile, signed in or not.

import { type ReactNode, useEffect, useState } from "react";
import { assistantPhase } from "../../../ai-host/phase";
import type { NotesSyncStatus, SyncStatus } from "../../../shared/ipc";
import {
  type AccountTab,
  closeAccountSheet,
  kb,
  openAccountSheet,
  pairError,
  signInError,
  useAccountSheet,
} from "../account";
import { useAssistantContext } from "../assistant";
import {
  sessionBlocked,
  useAccountState,
  useNotesSyncStatus,
  useShell,
  useSyncStatus,
} from "../data";
import { dayMonth } from "../format";
import type { Route } from "../routes";
import { useAppShell } from "../shell";
import { openNoteOnPage, pageKey } from "../sidebar";

const GOOGLE = (
  <svg viewBox="0 0 18 18" aria-hidden="true" className="g">
    <path
      fill="#4285F4"
      d="M17.6 9.2c0-.6-.1-1.2-.2-1.7H9v3.3h4.8a4.1 4.1 0 0 1-1.8 2.7v2.2h2.9c1.7-1.6 2.7-3.9 2.7-6.5z"
    />
    <path
      fill="#34A853"
      d="M9 18c2.4 0 4.5-.8 6-2.2l-2.9-2.2c-.8.5-1.8.9-3.1.9-2.4 0-4.4-1.6-5.1-3.8H.9v2.3A9 9 0 0 0 9 18z"
    />
    <path fill="#FBBC05" d="M3.9 10.7a5.4 5.4 0 0 1 0-3.4V5H.9a9 9 0 0 0 0 8z" />
    <path
      fill="#EA4335"
      d="M9 3.6c1.3 0 2.5.5 3.4 1.3l2.6-2.6A9 9 0 0 0 .9 5l3 2.3C4.6 5.2 6.6 3.6 9 3.6z"
    />
  </svg>
);

/** One row of the sheet: a label, its value, and an action at the end. */
function Row({
  label,
  children,
  action,
}: {
  label: string;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="kv">
      <span />
      <span className="muted">{label}</span>
      <span className={action ? undefined : "span"}>{children}</span>
      {action}
    </div>
  );
}

function attemptsText(sync: SyncStatus): string {
  if (!("pending" in sync)) return "";
  if (sync.error) return sync.error;
  if (sync.state === "offline")
    return sync.pending ? `Offline, ${sync.pending} waiting` : "Offline";
  if (sync.state === "syncing" || sync.pending) {
    return sync.pending ? `Syncing, ${sync.pending} waiting` : "Syncing";
  }
  return "Synced";
}

function notesText(notes: NotesSyncStatus | null): string {
  if (!notes || notes.state === "signed-out") return "";
  if (notes.state === "paused") {
    return "Paused on this computer: its notes folder belongs to another account. Your notes stay on your other computers.";
  }
  if (notes.error) return notes.error;
  if (notes.state === "offline")
    return notes.pending ? `Offline, ${notes.pending} waiting` : "Offline";
  if (notes.state === "syncing" || notes.pending) {
    return notes.pending ? `Syncing, ${notes.pending} waiting` : "Syncing";
  }
  return "Synced";
}

function SignIn({ tab }: { tab: AccountTab }) {
  const sync = useSyncStatus();
  const [error, setError] = useState<string | null>(null);
  const signingIn = sync?.state === "signing-in";
  const start = () => {
    setError(null);
    window.prepair.signIn().then(
      () => setError(null),
      (e: unknown) => setError(signInError(e)),
    );
  };
  const again = async () => {
    await window.prepair.cancelSignIn().catch(() => undefined);
    start();
  };
  if (signingIn) {
    return (
      <>
        <div className="body">
          <b>Continue with Google in your browser</b>
          <span className="muted">This closes by itself once you are signed in.</span>
        </div>
        <div className="foot">
          <button type="button" className="btn" onClick={() => void again()}>
            Open the page again
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => void window.prepair.cancelSignIn().catch(() => undefined)}
          >
            Cancel
          </button>
        </div>
      </>
    );
  }
  return (
    <>
      <div className="body">
        <b>{tab === "account" ? "Sign in" : "Sign in to pair"}</b>
        <span className="muted">
          Keeps your rank and notes on every computer, and lets you pair with a friend. Optional:
          prepair works fully without it.
        </span>
        <div>
          <button type="button" className="gbtn" onClick={start}>
            {GOOGLE}
            Sign in with Google
          </button>
        </div>
        {error && (
          <p className="err" role="alert">
            {error}
          </p>
        )}
      </div>
      <div className="foot">
        <button type="button" className="btn" onClick={closeAccountSheet}>
          Not now
        </button>
      </div>
    </>
  );
}

function AccountPane({ route }: { route: Route }) {
  const sync = useSyncStatus();
  const notes = useNotesSyncStatus();
  const { account, pair } = useAccountState();
  const { me } = useShell();
  const { go } = useAppShell();
  const context = useAssistantContext(route);
  const [leaving, setLeaving] = useState(false);
  const conflicts = notes && "conflicts" in notes ? notes.conflicts : [];
  const oversized = notes && "oversized" in notes ? notes.oversized : [];
  const waiting =
    (sync && "pending" in sync ? sync.pending : 0) +
    (notes && "pending" in notes ? notes.pending : 0);

  function open(path: string) {
    openNoteOnPage(pageKey(route), assistantPhase(context), path);
    closeAccountSheet();
  }

  return (
    <>
      <div className="body rows">
        <Row
          label="Name"
          action={
            <button
              type="button"
              className="btn xs"
              onClick={() => {
                closeAccountSheet();
                go({ screen: "profile" });
              }}
            >
              Edit
            </button>
          }
        >
          {me.name}
        </Row>
        <Row label="Signed in">{account?.email}</Row>
        {pair && (
          <Row label="Partner">
            {pair.partner.name}, paired {dayMonth(pair.pairedAt)}
          </Row>
        )}
        {sync && <Row label="Attempts">{attemptsText(sync)}</Row>}
        {notes && notes.state !== "signed-out" && (
          <Row label="Notes">
            <span className={notes.state === "paused" ? "pend" : undefined}>
              {notesText(notes)}
            </span>
          </Row>
        )}
        {conflicts.map((path) => (
          <Row
            key={path}
            label="Conflict copy"
            action={
              <button type="button" className="btn xs" onClick={() => open(path)}>
                Open
              </button>
            }
          >
            <span className="num path">{path}</span>
          </Row>
        ))}
        {oversized.map((note) => (
          <Row
            key={note.path}
            label="Not synced"
            action={
              <button type="button" className="btn xs" onClick={() => open(note.path)}>
                Open
              </button>
            }
          >
            <span className="num path">{note.path}</span>, {kb(note.bytes)}, over{" "}
            {kb(note.limitBytes)}
          </Row>
        ))}
        {leaving && (
          <p className="pend confirm-line">
            {waiting === 1 ? "1 change has" : `${waiting} changes have`} not uploaded. They upload
            the next time you sign in on this computer.
          </p>
        )}
      </div>
      <div className="foot">
        <button
          type="button"
          className="btn"
          onClick={() => {
            if (waiting > 0 && !leaving) {
              setLeaving(true);
              return;
            }
            void window.prepair.signOut();
            closeAccountSheet();
          }}
        >
          Sign out
        </button>
        <button type="button" className="btn primary" onClick={closeAccountSheet}>
          Done
        </button>
      </div>
    </>
  );
}

function InvitePane() {
  const [code, setCode] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const make = () => {
    setError(null);
    window.prepair.createInvite().then(
      (made) => setCode(made.code),
      (e: unknown) => setError(pairError(e)),
    );
  };
  return (
    <>
      <div className="body">
        <b>Your invite</b>
        <span className="muted">
          Single use. Send it to your partner; they enter it under Join.
        </span>
        {code ? (
          <div className="codebox">
            <span className="code-in sm" data-testid="invite-code">
              {code}
            </span>
            <button
              type="button"
              className="btn sm"
              onClick={() =>
                void navigator.clipboard.writeText(code).then(
                  () => setCopied(true),
                  () => undefined,
                )
              }
            >
              {copied ? "Copied" : "Copy"}
            </button>
          </div>
        ) : (
          <div>
            <button type="button" className="btn" onClick={make}>
              Make an invite
            </button>
          </div>
        )}
        {error && (
          <p className="err" role="alert">
            {error}
          </p>
        )}
      </div>
      <div className="foot">
        <button type="button" className="btn primary" onClick={closeAccountSheet}>
          Done
        </button>
      </div>
    </>
  );
}

function JoinPane() {
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [joining, setJoining] = useState(false);
  const join = () => {
    setError(null);
    setJoining(true);
    window.prepair.joinPair(code).then(
      () => {
        setJoining(false);
        openAccountSheet("account");
      },
      (e: unknown) => {
        setJoining(false);
        setError(pairError(e));
      },
    );
  };
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        join();
      }}
    >
      <div className="body">
        <div className="field wide">
          <label htmlFor="join-code">Partner's code</label>
          <input
            id="join-code"
            className="num"
            placeholder="XXXX-XXXX"
            value={code}
            onChange={(e) => {
              setCode(e.target.value);
              setError(null);
            }}
          />
        </div>
        {error && (
          <p className="err" role="alert">
            {error}
          </p>
        )}
      </div>
      <div className="foot">
        <button type="button" className="btn" onClick={closeAccountSheet}>
          Close
        </button>
        <button type="submit" className="btn primary" disabled={!code.trim() || joining}>
          Join
        </button>
      </div>
    </form>
  );
}

const TAB_LABELS: Record<AccountTab, string> = {
  account: "Account",
  invite: "Invite",
  join: "Join",
};

function Sheet({ tab, route }: { tab: AccountTab; route: Route }) {
  const sync = useSyncStatus();
  const { account, pair } = useAccountState();
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape" && !sessionBlocked()) closeAccountSheet();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const signedIn = account !== null && sync !== null && "pending" in sync;
  const tabs: AccountTab[] = pair ? ["account"] : ["account", "invite", "join"];
  const shown = signedIn && tabs.includes(tab) ? tab : "account";
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the backdrop closes on click; Escape too
    <div
      className="sheetbg"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) closeAccountSheet();
      }}
    >
      <div className="sheet" role="dialog" aria-modal="true" aria-label="Account">
        {signedIn ? (
          <>
            <div className="tabsrow" role="tablist">
              {tabs.map((t) => (
                <button
                  key={t}
                  type="button"
                  role="tab"
                  aria-selected={t === shown}
                  onClick={() => openAccountSheet(t)}
                >
                  {TAB_LABELS[t]}
                </button>
              ))}
            </div>
            {shown === "account" && <AccountPane route={route} />}
            {shown === "invite" && <InvitePane />}
            {shown === "join" && <JoinPane />}
          </>
        ) : (
          <SignIn tab={tab} />
        )}
      </div>
    </div>
  );
}

/** The account sheet over the app while it is open. */
export function AccountSheet({ route }: { route: Route }) {
  const tab = useAccountSheet();
  return tab ? <Sheet tab={tab} route={route} /> : null;
}
