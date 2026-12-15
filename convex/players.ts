// Players are WorkOS accounts. The app signs in through the system browser (src/main/auth.ts)
// and calls `ensure` once per sign-in, so every other function can rely on `requirePlayer`.
import { v } from "convex/values";
import { initialLadder, storeRanks } from "../src/shared/ladder";
import { mutation } from "./_generated/server";
import { character, fail, getPlayer, requirePlayer } from "./model";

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
    const ranks = storeRanks(initialLadder().ranks);
    await Promise.all([
      ctx.db.insert("playerStandings", { player, ranks, masteredCount: 0, recentRr: [] }),
      ctx.db.insert("playerState", { player, lastSeq: 0, ranks, recallPaid: {}, mastered: [] }),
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
