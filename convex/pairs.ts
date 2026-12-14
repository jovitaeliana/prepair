// Groups of players formed by single-use invite codes, and the live view each member watches.
// The data model takes groups of any size; GROUP_SIZE keeps them to two for now.
import { v } from "convex/values";
import { GROUP_SIZE } from "../src/shared/ladder";
import type { Track } from "../src/shared/view-models";
import type { Doc, Id } from "./_generated/dataModel";
import { type MutationCtx, mutation, query } from "./_generated/server";
import {
  activityEvent,
  character,
  fail,
  ladderState,
  membershipOf,
  membersOf,
  playerBySecret,
  track,
} from "./model";

/** No 0, O, 1, I or L, so a code read aloud or retyped survives. */
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

function newCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  const chars = [...bytes].map((b) => ALPHABET[b % ALPHABET.length]).join("");
  return `${chars.slice(0, 4)}-${chars.slice(4)}`;
}

/** "krab 7q4m", "KRAB7Q4M" and "KRAB-7Q4M" are the same code. */
function normalizeCode(code: string): string {
  const chars = code.toUpperCase().replace(/[^A-Z0-9]/g, "");
  return `${chars.slice(0, 4)}-${chars.slice(4)}`;
}

/** Deletes a group with one member, its membership and its invites. */
async function dissolve(ctx: MutationCtx, membership: Doc<"memberships">): Promise<void> {
  const invites = await ctx.db
    .query("invites")
    .withIndex("by_group", (q) => q.eq("group", membership.group))
    .collect();
  for (const invite of invites) await ctx.db.delete("invites", invite._id);
  await ctx.db.delete("memberships", membership._id);
  await ctx.db.delete("groups", membership.group);
}

/**
 * A new single-use code for the player's group. A player with no group gets one with them in it.
 * Fails once the group is full.
 */
export const createInvite = mutation({
  args: { secret: v.string() },
  returns: v.string(),
  handler: async (ctx, { secret }) => {
    const player = await playerBySecret(ctx, secret);
    const now = Date.now();
    let group: Id<"groups">;
    const membership = await membershipOf(ctx, player._id);
    if (membership) {
      group = membership.group;
      const size = (await ctx.db.get("groups", group))?.size ?? GROUP_SIZE;
      if ((await membersOf(ctx, group)).length >= size) fail("group-full", "Your pair is full");
    } else {
      group = await ctx.db.insert("groups", { size: GROUP_SIZE });
      await ctx.db.insert("memberships", { group, player: player._id, joinedAt: now });
    }
    for (;;) {
      const code = newCode();
      const taken = await ctx.db
        .query("invites")
        .withIndex("by_code", (q) => q.eq("code", code))
        .first();
      if (taken) continue;
      await ctx.db.insert("invites", { code, group, createdBy: player._id });
      return code;
    }
  },
});

/**
 * Joins the group an invite code belongs to. Joining a group the player is already in succeeds
 * again. A player alone in a group of their own leaves it; one already paired cannot join.
 */
export const join = mutation({
  args: { secret: v.string(), code: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const player = await playerBySecret(ctx, args.secret);
    const code = normalizeCode(args.code);
    const invite = await ctx.db
      .query("invites")
      .withIndex("by_code", (q) => q.eq("code", code))
      .unique();
    if (!invite) fail("invite-not-found", "No invite has this code");
    if (invite.createdBy === player._id) fail("own-invite", "This is your own invite");
    const current = await membershipOf(ctx, player._id);
    if (current?.group === invite.group) return null;
    if (invite.usedBy) fail("invite-used", "This invite has been used");
    const group = await ctx.db.get("groups", invite.group);
    if (!group) fail("invite-not-found", "No invite has this code");
    const members = await membersOf(ctx, invite.group);
    if (members.length >= group.size) fail("group-full", "This pair is full");
    if (current) {
      if ((await membersOf(ctx, current.group)).length > 1) {
        fail("already-paired", "You are already in a pair");
      }
      await dissolve(ctx, current);
    }
    const now = Date.now();
    await ctx.db.insert("memberships", { group: invite.group, player: player._id, joinedAt: now });
    await ctx.db.patch("invites", invite._id, { usedBy: player._id, usedAt: now });
    if (members.length + 1 >= group.size) {
      await ctx.db.patch("groups", invite.group, { pairedAt: now, code });
    }
    return null;
  },
});

/** Feed lines per member. The screens show fewer. */
const FEED_PER_PLAYER = 40;

const member = v.object({
  id: v.id("players"),
  name: v.string(),
  character,
  ladder: ladderState,
  /** RR per track from attempts at or after `since`. */
  rrSince: v.array(v.object({ track, rr: v.number() })),
});

/**
 * The player's group as it stands: every member's rank and RR since `since` (the start of the
 * viewer's day), and the members' activity, newest first. A player with no group sees only
 * themselves.
 */
export const view = query({
  args: { secret: v.string(), since: v.number() },
  returns: v.object({
    me: v.id("players"),
    pairedAt: v.union(v.number(), v.null()),
    code: v.union(v.string(), v.null()),
    members: v.array(member),
    activity: v.array(
      v.object({ id: v.string(), player: v.id("players"), at: v.number(), event: activityEvent }),
    ),
  }),
  handler: async (ctx, { secret, since }) => {
    const me = await playerBySecret(ctx, secret);
    const membership = await membershipOf(ctx, me._id);
    const group = membership ? await ctx.db.get("groups", membership.group) : null;
    const ids = membership
      ? (await membersOf(ctx, membership.group)).map((m) => m.player)
      : [me._id];
    const players = (await Promise.all(ids.map((id) => ctx.db.get("players", id)))).filter(
      (p) => p !== null,
    );
    const members = await Promise.all(
      players.map(async (p) => {
        const today = await ctx.db
          .query("attempts")
          .withIndex("by_player_at", (q) => q.eq("player", p._id).gte("at", since))
          .collect();
        const rr: Record<Track, number> = { dsa: 0, "system-design": 0 };
        for (const a of today) if (a.track) rr[a.track] += a.rr;
        const rrSince = (Object.keys(rr) as Track[]).map((t) => ({ track: t, rr: rr[t] }));
        return { id: p._id, name: p.name, character: p.character, ladder: p.ladder, rrSince };
      }),
    );
    const activity = (
      await Promise.all(
        players.map((p) =>
          ctx.db
            .query("activity")
            .withIndex("by_player_at", (q) => q.eq("player", p._id))
            .order("desc")
            .take(FEED_PER_PLAYER),
        ),
      )
    )
      .flat()
      .sort((a, b) => b.at - a.at || b.n - a.n)
      .map((a) => ({ id: `${a.clientId}:${a.n}`, player: a.player, at: a.at, event: a.event }));
    return {
      me: me._id,
      pairedAt: group?.pairedAt ?? null,
      code: group?.code ?? null,
      members,
      activity,
    };
  },
});
