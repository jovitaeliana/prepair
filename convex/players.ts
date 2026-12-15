// Players are WorkOS accounts. The app signs in through the system browser (src/main/auth.ts)
// and calls `ensure` once per sign-in, so every other function can rely on `requirePlayer`.
import { v } from "convex/values";
import { initialLadder, storeGames, storeRanks } from "../src/shared/ladder";
import { LEETCODE_USERNAME } from "../src/shared/leetcode";
import { mutation, query } from "./_generated/server";
import { character, fail, getPlayer, requirePlayer, syncHeadOf, weekClocksOf } from "./model";

function cleanName(name: string): string {
  const trimmed = name.trim();
  if (trimmed.length < 1 || trimmed.length > 40) fail("bad-input", "A name is 1 to 40 characters");
  return trimmed;
}

/**
 * The caller's player, made on the first call with its standing, fold state and sync head rows.
 * Later calls return the same player and leave its name and character as they are.
 */
export const ensure = mutation({
  args: { name: v.string(), character },
  returns: v.object({
    playerId: v.id("players"),
    name: v.string(),
    character,
    created: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) fail("signed-out", "Sign in first");
    const existing = await getPlayer(ctx);
    if (existing) {
      return {
        playerId: existing._id,
        name: existing.name,
        character: existing.character,
        created: false,
      };
    }
    const name = cleanName(args.name);
    const player = await ctx.db.insert("players", {
      tokenIdentifier: identity.tokenIdentifier,
      name,
      character: args.character,
    });
    const initial = initialLadder();
    const ranks = storeRanks(initial.ranks);
    await Promise.all([
      ctx.db.insert("playerStandings", {
        player,
        ranks,
        masteredCount: 0,
        recentRr: [],
        weekClocks: weekClocksOf(initial.games),
      }),
      ctx.db.insert("playerState", {
        player,
        lastSeq: 0,
        ranks,
        recallPaid: {},
        mastered: [],
        games: storeGames(initial.games),
      }),
      ctx.db.insert("syncHeads", { player, attemptsSeq: 0, notesTs: ctx.db.vars.commitTs }),
    ]);
    return { playerId: player, name, character: args.character, created: true };
  },
});

/** Changes the name and character the partner sees. */
export const update = mutation({
  args: { name: v.string(), character },
  returns: v.null(),
  handler: async (ctx, args) => {
    const player = await requirePlayer(ctx);
    await ctx.db.patch("players", player._id, {
      name: cleanName(args.name),
      character: args.character,
    });
    return null;
  },
});

/**
 * The caller's single-document sync cursor and live account identity, watched by every online
 * device of this account. Returns null when signed out or before `players.ensure`.
 */
export const watchHead = query({
  args: {},
  returns: v.union(
    v.object({
      attemptsSeq: v.number(),
      notesTs: v.commitTs(),
      name: v.string(),
      character,
      leetcode: v.union(v.string(), v.null()),
    }),
    v.null(),
  ),
  handler: async (ctx) => {
    const player = await getPlayer(ctx);
    if (!player) return null;
    const head = await syncHeadOf(ctx, player._id);
    if (!head) return null;
    return {
      attemptsSeq: head.attemptsSeq,
      notesTs: head.notesTs,
      name: player.name,
      character: player.character,
      leetcode: player.leetcode ?? null,
    };
  },
});

/**
 * Sets the LeetCode username the account's computers show, or clears it with null. Whether the
 * user exists on LeetCode is checked by the app, not here.
 */
export const setLeetcode = mutation({
  args: { username: v.union(v.string(), v.null()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const player = await requirePlayer(ctx);
    const username = args.username?.trim() || undefined;
    if (username !== undefined && !LEETCODE_USERNAME.test(username)) {
      fail("bad-input", "A LeetCode username is letters, digits, _, - and ., up to 40");
    }
    await ctx.db.patch("players", player._id, { leetcode: username });
    return null;
  },
});
