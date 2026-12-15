// Explicit active-computer session coordination: one active computer per signed-in account.
// Uses zero idle heartbeats: a lone active computer makes zero Convex calls while open.
// When a second computer arrives, it writes a short liveness probe; a live active computer
// acknowledges it immediately (~50-150 ms), whereas a crashed or sleeping one does not answer
// and the arriving computer takes over automatically after the probe timeout.
// Taking over from a live computer runs a graceful handoff: the previous computer stops taking
// input, flushes attempts and notes, and calls releaseHandoff; if it loses network or stalls,
// completeTakeover promotes the new computer after the handoff timeout.
import { v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { type MutationCtx, mutation, type QueryCtx, query } from "./_generated/server";
import { fail, getPlayer, requirePlayer } from "./model";

const DEFAULT_PROBE_TIMEOUT_MS = 2_500;
const DEFAULT_HANDOFF_TIMEOUT_MS = 6_000;
const MIN_TIMEOUT_MS = 100;
const MAX_TIMEOUT_MS = 60_000;

function cleanDeviceId(raw: string): string {
  const id = raw.trim();
  if (!id || id.length > 128) fail("bad-input", "Invalid device id");
  return id;
}

function cleanDeviceName(raw: string): string {
  const name = raw.trim();
  if (!name || name.length > 60) fail("bad-input", "Invalid device name");
  return name;
}

function clampTimeout(raw: number | undefined, fallback: number): number {
  if (raw === undefined || !Number.isFinite(raw)) return fallback;
  return Math.max(MIN_TIMEOUT_MS, Math.min(MAX_TIMEOUT_MS, Math.floor(raw)));
}

function sessionOf(ctx: QueryCtx, player: Id<"players">) {
  return ctx.db
    .query("playerSessions")
    .withIndex("by_player", (q) => q.eq("player", player))
    .unique();
}

async function ensureSession(ctx: MutationCtx, player: Id<"players">, now: number) {
  const existing = await sessionOf(ctx, player);
  if (existing) return existing;
  const id = await ctx.db.insert("playerSessions", {
    player,
    epoch: 0,
    lastAliveAt: now,
  });
  const created = await ctx.db.get("playerSessions", id);
  if (!created) fail("no-player", "Session row could not be created");
  return created;
}

const probeValidator = v.object({
  id: v.string(),
  byDeviceId: v.string(),
  byDeviceName: v.string(),
  sentAt: v.number(),
});

const handoffValidator = v.object({
  id: v.string(),
  fromDeviceId: v.string(),
  toDeviceId: v.string(),
  toDeviceName: v.string(),
  requestedAt: v.number(),
});

/**
 * Live session state for the signed-in account, watched by every online device of this player.
 * Kept separate from `syncHeads` so attempt and note writes never re-run session watchers.
 */
export const watch = query({
  args: {},
  returns: v.union(
    v.object({
      epoch: v.number(),
      activeDeviceId: v.union(v.string(), v.null()),
      activeDeviceName: v.union(v.string(), v.null()),
      lastAliveAt: v.number(),
      probe: v.union(probeValidator, v.null()),
      handoff: v.union(handoffValidator, v.null()),
    }),
    v.null(),
  ),
  handler: async (ctx) => {
    const player = await getPlayer(ctx);
    if (!player) return null;
    const row = await sessionOf(ctx, player._id);
    if (!row) {
      return {
        epoch: 0,
        activeDeviceId: null,
        activeDeviceName: null,
        lastAliveAt: 0,
        probe: null,
        handoff: null,
      };
    }
    return {
      epoch: row.epoch,
      activeDeviceId: row.activeDeviceId ?? null,
      activeDeviceName: row.activeDeviceName ?? null,
      lastAliveAt: row.lastAliveAt,
      probe: row.probe ?? null,
      handoff: row.handoff ?? null,
    };
  },
});

/**
 * Called when a computer signs in, wakes, or reconnects.
 * - If no computer holds the session (or this computer already holds it), becomes active at once.
 * - If another computer holds the session, writes a liveness probe (or reuses an in-flight one)
 *   so a live holder acknowledges immediately and a crashed/asleep holder times out.
 */
export const enter = mutation({
  args: {
    deviceId: v.string(),
    deviceName: v.string(),
    probeTimeoutMs: v.optional(v.number()),
  },
  returns: v.union(
    v.object({
      status: v.literal("active"),
      epoch: v.number(),
    }),
    v.object({
      status: v.literal("taking-over"),
      handoffId: v.string(),
      fromDeviceId: v.string(),
      fromDeviceName: v.string(),
      requestedAt: v.number(),
    }),
    v.object({
      status: v.literal("probing"),
      probeId: v.string(),
      activeDeviceId: v.string(),
      activeDeviceName: v.string(),
      sentAt: v.number(),
    }),
  ),
  handler: async (ctx, args) => {
    const player = await requirePlayer(ctx);
    const deviceId = cleanDeviceId(args.deviceId);
    const deviceName = cleanDeviceName(args.deviceName);
    const probeTimeoutMs = clampTimeout(args.probeTimeoutMs, DEFAULT_PROBE_TIMEOUT_MS);
    const now = Date.now();
    const row = await ensureSession(ctx, player._id, now);

    // No active computer, or this computer already owns the session.
    if (!row.activeDeviceId || row.activeDeviceId === deviceId) {
      const changedOwner = row.activeDeviceId !== deviceId;
      const nextEpoch = changedOwner ? row.epoch + 1 : row.epoch;
      const keepHandoff =
        row.handoff && row.handoff.fromDeviceId === deviceId ? row.handoff : undefined;
      await ctx.db.patch("playerSessions", row._id, {
        epoch: nextEpoch,
        activeDeviceId: deviceId,
        activeDeviceName: deviceName,
        lastAliveAt: now,
        probe: undefined,
        handoff: keepHandoff,
      });
      return { status: "active" as const, epoch: nextEpoch };
    }

    const activeDeviceId = row.activeDeviceId;
    const activeDeviceName = row.activeDeviceName ?? "another computer";

    // A handoff to this computer is already in progress.
    if (row.handoff && row.handoff.toDeviceId === deviceId) {
      return {
        status: "taking-over" as const,
        handoffId: row.handoff.id,
        fromDeviceId: activeDeviceId,
        fromDeviceName: activeDeviceName,
        requestedAt: row.handoff.requestedAt,
      };
    }

    // Reuse an already-fresh probe if another computer just sent one.
    if (row.probe && now - row.probe.sentAt < probeTimeoutMs) {
      return {
        status: "probing" as const,
        probeId: row.probe.id,
        activeDeviceId,
        activeDeviceName,
        sentAt: row.probe.sentAt,
      };
    }

    const probeId = crypto.randomUUID();
    await ctx.db.patch("playerSessions", row._id, {
      probe: { id: probeId, byDeviceId: deviceId, byDeviceName: deviceName, sentAt: now },
    });
    return {
      status: "probing" as const,
      probeId,
      activeDeviceId,
      activeDeviceName,
      sentAt: now,
    };
  },
});

/** Called by the currently active computer to answer an incoming liveness probe. */
export const ackProbe = mutation({
  args: {
    deviceId: v.string(),
    probeId: v.string(),
  },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const player = await requirePlayer(ctx);
    const deviceId = cleanDeviceId(args.deviceId);
    const row = await sessionOf(ctx, player._id);
    if (!row || row.activeDeviceId !== deviceId || row.probe?.id !== args.probeId) return false;
    await ctx.db.patch("playerSessions", row._id, {
      probe: undefined,
      lastAliveAt: Date.now(),
    });
    return true;
  },
});

/**
 * Called by a probing computer once the probe timeout elapses with no answer from the previous
 * holder (crashed, sleeping, or offline). Atomically claims the session if still unanswered.
 */
export const claimAfterProbe = mutation({
  args: {
    deviceId: v.string(),
    deviceName: v.string(),
    probeId: v.string(),
    probeTimeoutMs: v.optional(v.number()),
  },
  returns: v.object({
    claimed: v.boolean(),
    epoch: v.number(),
  }),
  handler: async (ctx, args) => {
    const player = await requirePlayer(ctx);
    const deviceId = cleanDeviceId(args.deviceId);
    const deviceName = cleanDeviceName(args.deviceName);
    const minElapsed = clampTimeout(args.probeTimeoutMs, DEFAULT_PROBE_TIMEOUT_MS);
    const now = Date.now();
    const row = await sessionOf(ctx, player._id);
    if (!row) return { claimed: false, epoch: 0 };
    if (row.activeDeviceId === deviceId) return { claimed: true, epoch: row.epoch };
    if (!row.probe || row.probe.id !== args.probeId) {
      return { claimed: false, epoch: row.epoch };
    }
    if (row.lastAliveAt >= row.probe.sentAt || now - row.probe.sentAt < minElapsed) {
      return { claimed: false, epoch: row.epoch };
    }
    const nextEpoch = row.epoch + 1;
    await ctx.db.patch("playerSessions", row._id, {
      epoch: nextEpoch,
      activeDeviceId: deviceId,
      activeDeviceName: deviceName,
      lastAliveAt: now,
      probe: undefined,
      handoff: undefined,
    });
    return { claimed: true, epoch: nextEpoch };
  },
});

/**
 * Player explicitly chose "use this computer". Starts a graceful handoff from the current active
 * computer, or becomes active immediately if no other computer holds the session.
 */
export const requestTakeover = mutation({
  args: {
    deviceId: v.string(),
    deviceName: v.string(),
    handoffTimeoutMs: v.optional(v.number()),
  },
  returns: v.union(
    v.object({
      status: v.literal("active"),
      epoch: v.number(),
    }),
    v.object({
      status: v.literal("waiting"),
      handoffId: v.string(),
      fromDeviceId: v.string(),
      fromDeviceName: v.string(),
      requestedAt: v.number(),
    }),
  ),
  handler: async (ctx, args) => {
    const player = await requirePlayer(ctx);
    const deviceId = cleanDeviceId(args.deviceId);
    const deviceName = cleanDeviceName(args.deviceName);
    const handoffTimeoutMs = clampTimeout(args.handoffTimeoutMs, DEFAULT_HANDOFF_TIMEOUT_MS);
    const now = Date.now();
    const row = await ensureSession(ctx, player._id, now);

    if (!row.activeDeviceId || row.activeDeviceId === deviceId) {
      if (
        row.handoff &&
        row.handoff.fromDeviceId === deviceId &&
        now - row.handoff.requestedAt < handoffTimeoutMs
      ) {
        fail("handoff-in-progress", "Handing off to another computer");
      }
      const nextEpoch = row.activeDeviceId === deviceId ? row.epoch : row.epoch + 1;
      await ctx.db.patch("playerSessions", row._id, {
        epoch: nextEpoch,
        activeDeviceId: deviceId,
        activeDeviceName: deviceName,
        lastAliveAt: now,
        probe: undefined,
        handoff: undefined,
      });
      return { status: "active" as const, epoch: nextEpoch };
    }

    if (row.handoff) {
      if (row.handoff.toDeviceId === deviceId) {
        return {
          status: "waiting" as const,
          handoffId: row.handoff.id,
          fromDeviceId: row.activeDeviceId,
          fromDeviceName: row.activeDeviceName ?? "another computer",
          requestedAt: row.handoff.requestedAt,
        };
      }
      if (now - row.handoff.requestedAt < handoffTimeoutMs) {
        fail("handoff-in-progress", `${row.handoff.toDeviceName} is already taking over`);
      }
    }

    const handoffId = crypto.randomUUID();
    await ctx.db.patch("playerSessions", row._id, {
      probe: undefined,
      handoff: {
        id: handoffId,
        fromDeviceId: row.activeDeviceId,
        toDeviceId: deviceId,
        toDeviceName: deviceName,
        requestedAt: now,
      },
    });
    return {
      status: "waiting" as const,
      handoffId,
      fromDeviceId: row.activeDeviceId,
      fromDeviceName: row.activeDeviceName ?? "another computer",
      requestedAt: now,
    };
  },
});

/** Called by the previous active computer once it finishes flushing attempts and notes. */
export const releaseHandoff = mutation({
  args: {
    deviceId: v.string(),
    handoffId: v.string(),
  },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const player = await requirePlayer(ctx);
    const deviceId = cleanDeviceId(args.deviceId);
    const row = await sessionOf(ctx, player._id);
    if (!row || row.activeDeviceId !== deviceId || row.handoff?.id !== args.handoffId) {
      return false;
    }
    const { toDeviceId, toDeviceName } = row.handoff;
    await ctx.db.patch("playerSessions", row._id, {
      epoch: row.epoch + 1,
      activeDeviceId: toDeviceId,
      activeDeviceName: toDeviceName,
      lastAliveAt: Date.now(),
      probe: undefined,
      handoff: undefined,
    });
    return true;
  },
});

/**
 * Fallback called by the taking-over computer when the previous computer fails to release within
 * the handoff timeout (asleep, crashed, or lost network mid-handoff).
 */
export const completeTakeover = mutation({
  args: {
    deviceId: v.string(),
    handoffId: v.string(),
    handoffTimeoutMs: v.optional(v.number()),
  },
  returns: v.object({
    claimed: v.boolean(),
    epoch: v.number(),
  }),
  handler: async (ctx, args) => {
    const player = await requirePlayer(ctx);
    const deviceId = cleanDeviceId(args.deviceId);
    const minElapsed = clampTimeout(args.handoffTimeoutMs, DEFAULT_HANDOFF_TIMEOUT_MS);
    const now = Date.now();
    const row = await sessionOf(ctx, player._id);
    if (!row) return { claimed: false, epoch: 0 };
    if (row.activeDeviceId === deviceId) return { claimed: true, epoch: row.epoch };
    if (
      !row.handoff ||
      row.handoff.id !== args.handoffId ||
      row.handoff.toDeviceId !== deviceId ||
      now - row.handoff.requestedAt < minElapsed
    ) {
      return { claimed: false, epoch: row.epoch };
    }
    const nextEpoch = row.epoch + 1;
    await ctx.db.patch("playerSessions", row._id, {
      epoch: nextEpoch,
      activeDeviceId: deviceId,
      activeDeviceName: row.handoff.toDeviceName,
      lastAliveAt: now,
      probe: undefined,
      handoff: undefined,
    });
    return { claimed: true, epoch: nextEpoch };
  },
});

/**
 * Releases this computer's claim on normal quit, sign-out, or OS suspend.
 * If a handoff away from this computer was pending, promotes the target immediately.
 * If this computer was the target of a pending handoff or sender of a probe, clears it.
 */
export const release = mutation({
  args: { deviceId: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const player = await requirePlayer(ctx);
    const deviceId = cleanDeviceId(args.deviceId);
    const row = await sessionOf(ctx, player._id);
    if (!row) return null;
    const now = Date.now();
    if (row.activeDeviceId === deviceId) {
      if (row.handoff && row.handoff.fromDeviceId === deviceId) {
        await ctx.db.patch("playerSessions", row._id, {
          epoch: row.epoch + 1,
          activeDeviceId: row.handoff.toDeviceId,
          activeDeviceName: row.handoff.toDeviceName,
          lastAliveAt: now,
          probe: undefined,
          handoff: undefined,
        });
      } else {
        await ctx.db.patch("playerSessions", row._id, {
          epoch: row.epoch + 1,
          activeDeviceId: undefined,
          activeDeviceName: undefined,
          lastAliveAt: now,
          probe: undefined,
          handoff: undefined,
        });
      }
      return null;
    }
    if (row.handoff && row.handoff.toDeviceId === deviceId) {
      await ctx.db.patch("playerSessions", row._id, { handoff: undefined });
    } else if (row.probe && row.probe.byDeviceId === deviceId) {
      await ctx.db.patch("playerSessions", row._id, { probe: undefined });
    }
    return null;
  },
});
