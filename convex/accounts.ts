// Accounts without third-party sign-in: the app makes a random device secret and a recovery code,
// and the server keeps only their hashes. Every other call proves who it is with the secret.
import { v } from "convex/values";
import { initialLadder, storeRanks } from "../src/shared/ladder";
import { mutation } from "./_generated/server";
import { character, fail, playerBySecret, sha256 } from "./model";

const MIN_SECRET = 32;
const MIN_RECOVERY = 16;

function cleanName(name: string): string {
  const trimmed = name.trim();
  if (trimmed.length < 1 || trimmed.length > 40) fail("bad-input", "A name is 1 to 40 characters");
  return trimmed;
}

/**
 * Creates the player and their companion standing, fold state and sync head rows. Calling it again
 * with the same secret returns the same player, so a create whose answer was lost can be retried.
 */
export const create = mutation({
  args: { name: v.string(), character, secret: v.string(), recoveryCode: v.string() },
  returns: v.id("players"),
  handler: async (ctx, args) => {
    if (args.secret.length < MIN_SECRET || args.recoveryCode.length < MIN_RECOVERY) {
      fail("bad-input", "The secret or recovery code is too short");
    }
    const secretHash = await sha256(args.secret);
    const existing = await ctx.db
      .query("players")
      .withIndex("by_secret", (q) => q.eq("secretHash", secretHash))
      .unique();
    if (existing) return existing._id;
    const player = await ctx.db.insert("players", {
      name: cleanName(args.name),
      character: args.character,
      secretHash,
      recoveryHash: await sha256(args.recoveryCode),
    });
    const ranks = storeRanks(initialLadder().ranks);
    await Promise.all([
      ctx.db.insert("playerStandings", { player, ranks, masteredCount: 0, recentRr: [] }),
      ctx.db.insert("playerState", { player, lastSeq: 0, ranks, recallPaid: {}, mastered: [] }),
      ctx.db.insert("syncHeads", { player, attemptsSeq: 0, notesTs: ctx.db.vars.commitTs }),
    ]);
    return player;
  },
});

/** Moves the account to a new device: the new secret replaces the old one, which stops working. */
export const recover = mutation({
  args: { recoveryCode: v.string(), secret: v.string() },
  returns: v.object({ playerId: v.id("players"), name: v.string(), character }),
  handler: async (ctx, args) => {
    if (args.secret.length < MIN_SECRET) fail("bad-input", "The secret is too short");
    const recoveryHash = await sha256(args.recoveryCode);
    const player = await ctx.db
      .query("players")
      .withIndex("by_recovery", (q) => q.eq("recoveryHash", recoveryHash))
      .unique();
    if (!player) fail("unknown-player", "No player has this recovery code");
    await ctx.db.patch("players", player._id, { secretHash: await sha256(args.secret) });
    return { playerId: player._id, name: player.name, character: player.character };
  },
});

/** Changes the name and character the partner sees. */
export const update = mutation({
  args: { secret: v.string(), name: v.string(), character },
  returns: v.null(),
  handler: async (ctx, args) => {
    const player = await playerBySecret(ctx, args.secret);
    await ctx.db.patch("players", player._id, {
      name: cleanName(args.name),
      character: args.character,
    });
    return null;
  },
});
