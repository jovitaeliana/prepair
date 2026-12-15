// Explicit active-computer session manager (one active computer per signed-in account).
// Uses zero idle heartbeats: a lone active computer makes zero Convex calls while open.
// When a second computer connects, it sends a short liveness probe; a live holder acknowledges
// right away, while a crashed or sleeping holder times out and yields automatically.
// Switching active computers runs a graceful handoff: the previous computer blocks new input,
// allows a brief grace window for an already-typed note debounce to save to disk, flushes pending
// attempts and dirty notes, and releases; the new computer pulls attempts and notes before
// becoming active. If the previous computer stalls or drops offline, the new one takes over
// after the handoff timeout.
import type { ConvexClient } from "convex/browser";
import type { FunctionReturnType } from "convex/server";
import { ConvexError } from "convex/values";
import { BrowserWindow, powerMonitor } from "electron";
import { z } from "zod";
import { api } from "../../convex/_generated/api";
import type { IpcHandlers, SessionDevice, SessionStatus } from "../shared/ipc";
import type { SignedInPlayer, SyncSession } from "./sync";

type SessionHandlers = Pick<IpcHandlers, "getSessionStatus" | "takeOverSession">;
type RemoteSession = NonNullable<FunctionReturnType<typeof api.sessions.watch>>;

const DEFAULT_PROBE_TIMEOUT_MS = 2_500;
const DEFAULT_HANDOFF_TIMEOUT_MS = 6_000;
/** Grace window on handoff start so Note.tsx's 500 ms save debounce lands before flushing. */
const DEFAULT_EDITOR_GRACE_MS = 700;
const QUIT_RELEASE_TIMEOUT_MS = 2_500;
const SIGN_OUT_RELEASE_TIMEOUT_MS = 2_000;

const ServerErrorSchema = z.object({ code: z.string(), message: z.string() });

function envMs(name: string, fallback: number): number {
  const raw = Number(process.env[name]);
  return Number.isFinite(raw) && raw >= 0 ? raw : fallback;
}

function serverError(error: unknown): Error {
  if (error instanceof ConvexError) {
    const data = ServerErrorSchema.safeParse(error.data);
    if (data.success) return new Error(`${data.data.code}: ${data.data.message}`);
  }
  return error instanceof Error ? error : new Error(String(error));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function withTimeout<T>(task: Promise<T>, ms: number): Promise<T | undefined> {
  return Promise.race([task, sleep(ms).then(() => undefined)]);
}

export interface SessionHooks {
  pendingAttempts(): Promise<number>;
  pendingNotes(): number;
  flushAttempts(): Promise<void>;
  pullAttempts(): Promise<void>;
  flushNotes(): Promise<void>;
  pullNotes(): Promise<void>;
}

export interface SessionManager {
  handlers: SessionHandlers;
  status(): SessionStatus;
  /** True when solo, or when this computer is the active signed-in computer. */
  canWrite(): boolean;
  /** True when `canWrite()`, or during the brief handoff editor-debounce grace window. */
  canWriteNote(): boolean;
  /** Throws `inactive: ...` if this computer is blocked from recording writes. */
  assertCanWrite(): void;
  /** Waits for the initial sign-in `sessions.enter` check to finish, then calls `assertCanWrite()`. */
  assertCanWriteWhenReady(): Promise<void>;
  /** Throws `inactive: ...` if this computer is blocked from writing notes. */
  assertCanWriteNote(): void;
  /** True when signed in and connected so normal quit should flush and release. */
  needsReleaseOnQuit(): boolean;
  /** Flushes and releases the active claim cleanly before sign-out closes the Convex client. */
  releaseBeforeSignOut(): Promise<void>;
  /** Flushes and releases on normal app quit, bounded so quit never hangs. */
  releaseOnQuit(): Promise<void>;
  /** Re-checks active ownership after OS wake. */
  onResume(): void;
  /** Subscribe to session state changes inside main (e.g. notes-sync passive/active mode). */
  onChange(listener: (status: SessionStatus) => void): () => void;
  close(): void;
}

export function openSessionManager(session: SyncSession, hooks: SessionHooks): SessionManager {
  const probeTimeoutMs = envMs("PREPAIR_SESSION_PROBE_MS", DEFAULT_PROBE_TIMEOUT_MS);
  const handoffTimeoutMs = envMs("PREPAIR_SESSION_HANDOFF_MS", DEFAULT_HANDOFF_TIMEOUT_MS);
  const editorGraceMs = envMs("PREPAIR_SESSION_FLUSH_GRACE_MS", DEFAULT_EDITOR_GRACE_MS);

  const self: SessionDevice = { id: session.deviceId, name: session.deviceName };

  let sessionEpoch = 0;
  let activePlayer: SignedInPlayer | null = null;
  let unsubscribe: (() => void) | null = null;
  let latestRemote: RemoteSession | null = null;
  let current: SessionStatus = { state: "solo" };
  let lastBroadcastJson: string | null = null;
  const listeners = new Set<(status: SessionStatus) => void>();

  /** Remembered active peer so going offline after losing the session never re-enables writes. */
  let knownOtherActive: SessionDevice | null = null;
  /** Server epoch for which this computer has already completed takeover pull and become active. */
  let activatedEpoch: number | null = null;
  /** True during the brief window after handoff starts while Note.tsx flushes its 500 ms debounce. */
  let inEditorGrace = false;

  let pendingProbe: { id: string; otherDevice: SessionDevice; sentAt: number } | null = null;
  let probeTimer: NodeJS.Timeout | null = null;

  let pendingHandoff: { id: string; fromDevice: SessionDevice; requestedAt: number } | null = null;
  let handoffTimer: NodeJS.Timeout | null = null;

  let lastAckedProbeId: string | null = null;
  let activeHandoffOutId: string | null = null;
  let pullingForEpoch: number | null = null;
  /** True while the first sessions.enter after sign-in is in flight (blocks writes without flashing checking). */
  let enteringInitial = false;
  let enteringWaiters: (() => void)[] = [];

  function finishInitialEnter(): void {
    if (!enteringInitial) return;
    enteringInitial = false;
    const waiters = enteringWaiters;
    enteringWaiters = [];
    for (const resolve of waiters) resolve();
  }

  function clearTimers(): void {
    if (probeTimer) clearTimeout(probeTimer);
    if (handoffTimer) clearTimeout(handoffTimer);
    probeTimer = handoffTimer = null;
  }

  function setStatus(next: SessionStatus): void {
    const json = JSON.stringify(next);
    current = next;
    if (json === lastBroadcastJson) return;
    lastBroadcastJson = json;
    for (const listener of listeners) listener(next);
    for (const window of BrowserWindow.getAllWindows()) {
      window.webContents.send("sessionStatusChanged", next);
    }
  }

  function inactiveReason(): string {
    switch (current.state) {
      case "inactive":
        return `inactive: Active on ${current.activeDevice.name}`;
      case "checking":
        return `inactive: Checking if ${current.otherDevice.name} is still active`;
      case "handing-off":
        return `inactive: Handing off to ${current.toDevice.name}`;
      case "taking-over":
        return `inactive: Taking over from ${current.fromDevice.name}`;
      default:
        return "inactive: This computer is not the active session";
    }
  }

  function armProbeTimer(c: ConvexClient, epoch: number, probeId: string, sentAt: number): void {
    if (probeTimer) clearTimeout(probeTimer);
    const remaining = Math.max(0, probeTimeoutMs - (Date.now() - sentAt)) + 50;
    probeTimer = setTimeout(() => {
      probeTimer = null;
      if (epoch !== sessionEpoch || session.client() !== c || pendingProbe?.id !== probeId) return;
      void c
        .mutation(api.sessions.claimAfterProbe, {
          deviceId: self.id,
          deviceName: self.name,
          probeId,
          probeTimeoutMs,
        })
        .then((res) => {
          if (epoch !== sessionEpoch || session.client() !== c) return;
          if (res.claimed) {
            pendingProbe = null;
            void completeActivation(c, epoch, res.epoch, null);
          } else if (latestRemote?.activeDeviceId && latestRemote.activeDeviceId !== self.id) {
            pendingProbe = null;
            const other: SessionDevice = {
              id: latestRemote.activeDeviceId,
              name: latestRemote.activeDeviceName ?? "another computer",
            };
            knownOtherActive = other;
            setStatus({ state: "inactive", device: self, activeDevice: other });
          }
        })
        .catch((error: unknown) => {
          if (epoch !== sessionEpoch) return;
          console.error("Claiming session after probe failed:", error);
        });
    }, remaining);
  }

  function armHandoffTimer(
    c: ConvexClient,
    epoch: number,
    handoffId: string,
    requestedAt: number,
  ): void {
    if (handoffTimer) clearTimeout(handoffTimer);
    const remaining = Math.max(0, handoffTimeoutMs - (Date.now() - requestedAt)) + 50;
    handoffTimer = setTimeout(() => {
      handoffTimer = null;
      if (epoch !== sessionEpoch || session.client() !== c || pendingHandoff?.id !== handoffId) {
        return;
      }
      void c
        .mutation(api.sessions.completeTakeover, {
          deviceId: self.id,
          handoffId,
          handoffTimeoutMs,
        })
        .then((res) => {
          if (epoch !== sessionEpoch || session.client() !== c) return;
          if (res.claimed) {
            const fromDevice = pendingHandoff?.fromDevice ?? null;
            pendingHandoff = null;
            void completeActivation(c, epoch, res.epoch, fromDevice);
          }
        })
        .catch((error: unknown) => {
          if (epoch !== sessionEpoch) return;
          console.error("Completing takeover after timeout failed:", error);
        });
    }, remaining);
  }

  /**
   * Pulls the latest attempts and notes before turning `active` after a takeover or crash claim.
   * When `fromDevice` is non-null, reports `taking-over / syncing` during the pull.
   */
  async function completeActivation(
    c: ConvexClient,
    epoch: number,
    serverEpoch: number,
    fromDevice: SessionDevice | null,
  ): Promise<void> {
    if (epoch !== sessionEpoch || session.client() !== c) return;
    if (activatedEpoch === serverEpoch && current.state === "active") return;
    if (pullingForEpoch === serverEpoch) return;
    pullingForEpoch = serverEpoch;
    if (fromDevice) {
      setStatus({ state: "taking-over", device: self, fromDevice, phase: "syncing" });
    }
    try {
      await Promise.all([
        hooks
          .pullAttempts()
          .catch((e: unknown) => console.error("Takeover attempt pull failed:", e)),
        hooks.pullNotes().catch((e: unknown) => console.error("Takeover notes pull failed:", e)),
      ]);
    } finally {
      if (pullingForEpoch === serverEpoch) pullingForEpoch = null;
    }
    if (epoch !== sessionEpoch || session.client() !== c) return;
    // Check that another computer did not take over or start a handoff while we were pulling.
    if (latestRemote && latestRemote.activeDeviceId !== self.id) {
      applyRemote(c, epoch, latestRemote);
      return;
    }
    if (latestRemote?.handoff && latestRemote.handoff.fromDeviceId === self.id) {
      applyRemote(c, epoch, latestRemote);
      return;
    }
    knownOtherActive = null;
    pendingHandoff = null;
    pendingProbe = null;
    activatedEpoch = serverEpoch;
    setStatus({ state: "active", device: self });
  }

  /** Runs graceful handoff on the previous active computer: grace window -> flush -> release. */
  async function runHandoffOut(
    c: ConvexClient,
    epoch: number,
    handoff: NonNullable<RemoteSession["handoff"]>,
  ): Promise<void> {
    if (activeHandoffOutId === handoff.id) return;
    activeHandoffOutId = handoff.id;
    const toDevice: SessionDevice = { id: handoff.toDeviceId, name: handoff.toDeviceName };
    knownOtherActive = toDevice;
    inEditorGrace = true;

    const stillHandingOff = () =>
      epoch === sessionEpoch &&
      session.client() === c &&
      activeHandoffOutId === handoff.id &&
      latestRemote?.handoff?.id === handoff.id;

    const reportProgress = async () => {
      const pendingAttempts = await hooks.pendingAttempts().catch(() => 0);
      if (!stillHandingOff()) return;
      setStatus({
        state: "handing-off",
        device: self,
        toDevice,
        pendingAttempts,
        pendingNotes: hooks.pendingNotes(),
      });
    };

    try {
      await reportProgress();
      // Allow any already-typed 500 ms note editor debounce to finish writing to disk.
      if (editorGraceMs > 0) await sleep(editorGraceMs);
      inEditorGrace = false;
      if (!stillHandingOff()) return;

      await reportProgress();
      // Bound flush time inside the handoff window so we still release cleanly if possible.
      const flushBudget = Math.max(500, handoffTimeoutMs - editorGraceMs - 300);
      await withTimeout(
        Promise.all([
          hooks
            .flushAttempts()
            .catch((e: unknown) => console.error("Handoff attempt flush failed:", e)),
          hooks.flushNotes().catch((e: unknown) => console.error("Handoff notes flush failed:", e)),
        ]),
        flushBudget,
      );
      if (!stillHandingOff()) return;

      await reportProgress();
      if (session.connected() && stillHandingOff()) {
        await c.mutation(api.sessions.releaseHandoff, {
          deviceId: self.id,
          handoffId: handoff.id,
        });
      }
    } catch (error) {
      if (epoch === sessionEpoch) console.error("Releasing session handoff failed:", error);
    } finally {
      inEditorGrace = false;
      if (activeHandoffOutId === handoff.id) activeHandoffOutId = null;
    }
  }

  /** Calls `sessions.enter` on sign-in, reconnect, wake, or when an active peer quits. */
  let enteringEpoch: number | null = null;
  async function enterSession(c: ConvexClient, epoch: number): Promise<void> {
    if (epoch !== sessionEpoch || session.client() !== c || !session.connected()) return;
    if (enteringEpoch === epoch) return;
    enteringEpoch = epoch;
    try {
      const res = await c.mutation(api.sessions.enter, {
        deviceId: self.id,
        deviceName: self.name,
        probeTimeoutMs,
      });
      if (epoch !== sessionEpoch || session.client() !== c) return;
      if (res.status === "active") {
        pendingProbe = null;
        pendingHandoff = null;
        clearTimers();
        knownOtherActive = null;
        // If we already owned this epoch locally, stay active; otherwise activate cleanly.
        if (activatedEpoch !== res.epoch) {
          await completeActivation(c, epoch, res.epoch, null);
        } else {
          setStatus({ state: "active", device: self });
        }
        finishInitialEnter();
      } else if (res.status === "taking-over") {
        const fromDevice: SessionDevice = { id: res.fromDeviceId, name: res.fromDeviceName };
        knownOtherActive = fromDevice;
        pendingHandoff = { id: res.handoffId, fromDevice, requestedAt: res.requestedAt };
        setStatus({ state: "taking-over", device: self, fromDevice, phase: "waiting" });
        armHandoffTimer(c, epoch, res.handoffId, res.requestedAt);
        finishInitialEnter();
      } else {
        const otherDevice: SessionDevice = { id: res.activeDeviceId, name: res.activeDeviceName };
        knownOtherActive = otherDevice;
        // If the active computer already answered this probe before enter resolved, skip checking.
        if (
          latestRemote &&
          latestRemote.activeDeviceId === res.activeDeviceId &&
          latestRemote.probe === null &&
          latestRemote.lastAliveAt >= res.sentAt
        ) {
          pendingProbe = null;
          setStatus({ state: "inactive", device: self, activeDevice: otherDevice });
          finishInitialEnter();
          return;
        }
        pendingProbe = { id: res.probeId, otherDevice, sentAt: res.sentAt };
        setStatus({ state: "checking", otherDevice });
        armProbeTimer(c, epoch, res.probeId, res.sentAt);
        finishInitialEnter();
      }
    } catch (error) {
      if (epoch === sessionEpoch) console.error("Entering session failed:", error);
      finishInitialEnter();
    } finally {
      if (enteringEpoch === epoch) enteringEpoch = null;
    }
  }

  function applyRemote(c: ConvexClient, epoch: number, remote: RemoteSession): void {
    if (epoch !== sessionEpoch || session.client() !== c) return;
    latestRemote = remote;

    // 1. Server says WE are active.
    if (remote.activeDeviceId === self.id) {
      pendingProbe = null;
      if (probeTimer) {
        clearTimeout(probeTimer);
        probeTimer = null;
      }
      if (handoffTimer) {
        clearTimeout(handoffTimer);
        handoffTimer = null;
      }

      // Another computer requested takeover from us.
      if (remote.handoff && remote.handoff.fromDeviceId === self.id) {
        void runHandoffOut(c, epoch, remote.handoff);
        return;
      }

      // Any outgoing handoff was cancelled (e.g. target signed out); return to normal active state.
      activeHandoffOutId = null;
      inEditorGrace = false;

      // Another computer sent a liveness probe; answer right away.
      if (remote.probe && remote.probe.id !== lastAckedProbeId) {
        lastAckedProbeId = remote.probe.id;
        void c
          .mutation(api.sessions.ackProbe, { deviceId: self.id, probeId: remote.probe.id })
          .catch((error: unknown) => {
            if (epoch === sessionEpoch) console.error("Probe ack failed:", error);
          });
      }

      const fromDevice = pendingHandoff?.fromDevice ?? null;
      pendingHandoff = null;
      if (activatedEpoch !== remote.epoch || fromDevice !== null) {
        void completeActivation(c, epoch, remote.epoch, fromDevice);
      } else if (current.state !== "active") {
        knownOtherActive = null;
        setStatus({ state: "active", device: self });
      }
      return;
    }

    // 2. No computer holds the session (previous active computer quit or signed out cleanly).
    if (remote.activeDeviceId === null) {
      pendingProbe = null;
      pendingHandoff = null;
      clearTimers();
      if (session.connected()) void enterSession(c, epoch);
      return;
    }

    // 3. Another computer holds the session.
    const other: SessionDevice = {
      id: remote.activeDeviceId,
      name: remote.activeDeviceName ?? "another computer",
    };
    knownOtherActive = other;
    inEditorGrace = false;
    activeHandoffOutId = null;

    if (remote.handoff && remote.handoff.toDeviceId === self.id) {
      pendingProbe = null;
      if (probeTimer) {
        clearTimeout(probeTimer);
        probeTimer = null;
      }
      pendingHandoff = {
        id: remote.handoff.id,
        fromDevice: other,
        requestedAt: remote.handoff.requestedAt,
      };
      setStatus({ state: "taking-over", device: self, fromDevice: other, phase: "waiting" });
      armHandoffTimer(c, epoch, remote.handoff.id, remote.handoff.requestedAt);
      return;
    }

    // Wait for our initial enter() probe before flashing inactive so crashed peers stay silent.
    if (enteringEpoch === epoch && !pendingProbe && !pendingHandoff) {
      setStatus({ state: "checking", otherDevice: other });
      return;
    }

    // Still waiting on an unanswered liveness probe.
    if (remote.probe && pendingProbe && remote.probe.id === pendingProbe.id) {
      setStatus({ state: "checking", otherDevice: other });
      return;
    }

    // Probe was answered (or no probe was in flight): other computer is live.
    pendingProbe = null;
    pendingHandoff = null;
    clearTimers();
    setStatus({ state: "inactive", device: self, activeDevice: other });
  }

  function startWatching(c: ConvexClient, epoch: number): void {
    unsubscribe?.();
    unsubscribe = c.onUpdate(
      api.sessions.watch,
      {},
      (remote) => {
        if (epoch !== sessionEpoch || !remote) return;
        applyRemote(c, epoch, remote);
      },
      (error) => {
        if (epoch !== sessionEpoch) return;
        console.error("Session watch failed:", error);
      },
    );
    if (session.connected()) void enterSession(c, epoch);
  }

  function onPlayerChanged(next: SignedInPlayer | null): void {
    sessionEpoch += 1;
    const epoch = sessionEpoch;
    clearTimers();
    unsubscribe?.();
    unsubscribe = null;
    latestRemote = null;
    knownOtherActive = null;
    activatedEpoch = null;
    inEditorGrace = false;
    pendingProbe = null;
    pendingHandoff = null;
    lastAckedProbeId = null;
    activeHandoffOutId = null;
    pullingForEpoch = null;
    enteringEpoch = null;
    activePlayer = next;

    if (!next) {
      finishInitialEnter();
      setStatus({ state: "solo" });
      return;
    }

    const c = session.client();
    if (c) {
      if (session.connected()) {
        enteringInitial = true;
      } else {
        finishInitialEnter();
        // Offline-first when starting signed in without network; re-checked as soon as connected.
        setStatus({ state: "active", device: self });
      }
      startWatching(c, epoch);
    } else {
      finishInitialEnter();
      setStatus({ state: "active", device: self });
    }
  }

  const offPlayer = session.onPlayerChange(onPlayerChanged);
  const offConn = session.onConnectionChange((isConnected) => {
    if (!activePlayer) return;
    const epoch = sessionEpoch;
    const c = session.client();
    if (!isConnected) {
      finishInitialEnter();
      clearTimers();
      pendingProbe = null;
      pendingHandoff = null;
      if (knownOtherActive) {
        inEditorGrace = false;
        setStatus({ state: "inactive", device: self, activeDevice: knownOtherActive });
      }
      return;
    }
    if (c) void enterSession(c, epoch);
  });

  const onSuspend = () => {
    const c = session.client();
    if (!activePlayer || !c || !session.connected()) return;
    if (current.state === "active" || current.state === "handing-off") {
      void c.mutation(api.sessions.release, { deviceId: self.id }).catch(() => undefined);
    }
  };
  const onPowerResume = () => {
    const c = session.client();
    if (!activePlayer || !c || !session.connected()) return;
    void enterSession(c, sessionEpoch);
  };
  powerMonitor.on("suspend", onSuspend);
  powerMonitor.on("resume", onPowerResume);

  // If the player was already signed in before openSessionManager ran, start immediately.
  if (session.player()) onPlayerChanged(session.player());

  return {
    status: () => current,

    canWrite: () => !enteringInitial && (current.state === "solo" || current.state === "active"),

    canWriteNote: () =>
      !enteringInitial &&
      (current.state === "solo" ||
        current.state === "active" ||
        (current.state === "handing-off" && inEditorGrace)),

    assertCanWrite() {
      if (enteringInitial || (current.state !== "solo" && current.state !== "active")) {
        throw new Error(inactiveReason());
      }
    },

    async assertCanWriteWhenReady() {
      if (enteringInitial) {
        await withTimeout(
          new Promise<void>((resolve) => {
            if (!enteringInitial) {
              resolve();
              return;
            }
            enteringWaiters.push(resolve);
          }),
          5_000,
        );
      }
      if (enteringInitial || (current.state !== "solo" && current.state !== "active")) {
        throw new Error(inactiveReason());
      }
    },

    assertCanWriteNote() {
      if (
        enteringInitial ||
        (current.state !== "solo" &&
          current.state !== "active" &&
          !(current.state === "handing-off" && inEditorGrace))
      ) {
        throw new Error(inactiveReason());
      }
    },

    needsReleaseOnQuit() {
      return Boolean(activePlayer && session.client() && session.connected());
    },

    async releaseBeforeSignOut() {
      const c = session.client();
      if (!activePlayer || !c || !session.connected()) return;
      inEditorGrace = false;
      clearTimers();
      await withTimeout(
        c.mutation(api.sessions.release, { deviceId: self.id }).catch(() => undefined),
        SIGN_OUT_RELEASE_TIMEOUT_MS,
      );
    },

    async releaseOnQuit() {
      const c = session.client();
      if (!activePlayer || !c || !session.connected()) return;
      inEditorGrace = false;
      clearTimers();
      await withTimeout(
        (async () => {
          if (current.state === "active" || current.state === "handing-off") {
            await Promise.all([
              hooks.flushAttempts().catch(() => undefined),
              hooks.flushNotes().catch(() => undefined),
            ]);
          }
          await c.mutation(api.sessions.release, { deviceId: self.id }).catch(() => undefined);
        })(),
        QUIT_RELEASE_TIMEOUT_MS,
      );
    },

    onResume() {
      onPowerResume();
    },

    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    close() {
      sessionEpoch += 1;
      finishInitialEnter();
      clearTimers();
      unsubscribe?.();
      unsubscribe = null;
      offPlayer();
      offConn();
      powerMonitor.off("suspend", onSuspend);
      powerMonitor.off("resume", onPowerResume);
    },

    handlers: {
      getSessionStatus: async () => current,

      async takeOverSession() {
        if (!activePlayer) return;
        if (current.state === "active") return;
        const c = session.client();
        if (!c || !session.connected()) {
          throw new Error("offline: Reconnect to use this computer");
        }
        const epoch = sessionEpoch;
        try {
          const res = await c.mutation(api.sessions.requestTakeover, {
            deviceId: self.id,
            deviceName: self.name,
            handoffTimeoutMs,
          });
          if (epoch !== sessionEpoch || session.client() !== c) return;
          if (res.status === "active") {
            pendingProbe = null;
            pendingHandoff = null;
            clearTimers();
            void completeActivation(c, epoch, res.epoch, null);
          } else {
            // If the active computer already released before requestTakeover resolved, stay active.
            if (
              latestRemote?.activeDeviceId === self.id &&
              (!latestRemote.handoff || latestRemote.handoff.fromDeviceId !== self.id)
            ) {
              return;
            }
            const fromDevice: SessionDevice = { id: res.fromDeviceId, name: res.fromDeviceName };
            knownOtherActive = fromDevice;
            pendingProbe = null;
            if (probeTimer) {
              clearTimeout(probeTimer);
              probeTimer = null;
            }
            pendingHandoff = { id: res.handoffId, fromDevice, requestedAt: res.requestedAt };
            setStatus({ state: "taking-over", device: self, fromDevice, phase: "waiting" });
            armHandoffTimer(c, epoch, res.handoffId, res.requestedAt);
          }
        } catch (error) {
          throw serverError(error);
        }
      },
    },
  };
}
