// Groups of players formed by single-use invite codes, and the live partner view each member
// watches. The data model takes groups of any size; GROUP_SIZE keeps them to two for now.
import { v } from "convex/values";
import { GROUP_SIZE } from "../src/shared/ladder";
import type { Doc, Id } from "./_generated/dataModel";
import { type MutationCtx, mutation, query } from "./_generated/server";
import {
  activityEvent,
  character,
  fail,
  getPlayer,
  membershipOf,
  membersOf,
  recentRrBucket,
  requirePlayer,
  standingOf,
  storedTrackRank,
  weekClock,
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
  args: {},
  returns: v.string(),
  handler: async (ctx) => {
    const player = await requirePlayer(ctx);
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
  args: { code: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const player = await requirePlayer(ctx);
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

/** Feed lines per partner. The screens show fewer. */
const FEED_PER_PLAYER = 40;

const partner = v.object({
  id: v.id("players"),
  name: v.string(),
  character,
  ranks: v.array(storedTrackRank),
  masteredCount: v.number(),
  /** 15-minute RR buckets for the last 48 hours; client sums local "today" from these. */
  recentRr: v.array(recentRrBucket),
  /** Each track's weekly clock, for weekly drops and `defenceInDays`. */
  weekClocks: v.array(weekClock),
});

/**
 * The viewer's partner(s) as they stand: ranks, mastery count, recent 15-minute RR buckets and
 * recent activity, newest first. Never reads the caller's own standing or activity and never
 * scans attempts, so the caller's own attempts and wrong attempts by either player never re-run it.
 */
export const view = query({
  args: {},
  returns: v.object({
    pairedAt: v.union(v.number(), v.null()),
    code: v.union(v.string(), v.null()),
    partners: v.array(partner),
    activity: v.array(
      v.object({ id: v.string(), player: v.id("players"), at: v.number(), event: activityEvent }),
    ),
  }),
  handler: async (ctx) => {
    // Signed out, or signed in before `players.ensure`: nobody to pair yet.
    const me = await getPlayer(ctx);
    if (!me) return { pairedAt: null, code: null, partners: [], activity: [] };
    const membership = await membershipOf(ctx, me._id);
    if (!membership) return { pairedAt: null, code: null, partners: [], activity: [] };
    const [group, allMembers] = await Promise.all([
      ctx.db.get("groups", membership.group),
      membersOf(ctx, membership.group),
    ]);
    const partnerIds = allMembers.map((m) => m.player).filter((id) => id !== me._id);
    if (partnerIds.length === 0) {
      return {
        pairedAt: group?.pairedAt ?? null,
        code: group?.code ?? null,
        partners: [],
        activity: [],
      };
    }
    const [playerDocs, standingDocs, activityLists] = await Promise.all([
      Promise.all(partnerIds.map((id) => ctx.db.get("players", id))),
      Promise.all(partnerIds.map((id) => standingOf(ctx, id))),
      Promise.all(
        partnerIds.map((id) =>
          ctx.db
            .query("activity")
            .withIndex("by_player_at", (q) => q.eq("player", id))
            .order("desc")
            .take(FEED_PER_PLAYER),
        ),
      ),
    ]);
    const partners = playerDocs.flatMap((doc, i) => {
      const standing = standingDocs[i];
      if (!doc || !standing) return [];
      return [
        {
          id: doc._id,
          name: doc.name,
          character: doc.character,
          ranks: standing.ranks,
          masteredCount: standing.masteredCount,
          recentRr: standing.recentRr,
          weekClocks: standing.weekClocks ?? [],
        },
      ];
    });
    const activity = activityLists
      .flat()
      .sort((a, b) => b.at - a.at || b.n - a.n)
      .map((a) => ({ id: `${a.clientId}:${a.n}`, player: a.player, at: a.at, event: a.event }));
    return {
      pairedAt: group?.pairedAt ?? null,
      code: group?.code ?? null,
      partners,
      activity,
    };
  },
});
