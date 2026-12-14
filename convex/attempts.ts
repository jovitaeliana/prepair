// The attempt log. Clients upload attempts in the order they happened, in batches, each with an
// id the client made; an attempt already uploaded is skipped, so a retry after a lost answer or a
// crash never counts twice. RR, rank, mastery and activity follow from src/shared/ladder.ts.
// Grades come from the player's own machine and are not re-graded here (accepted for two
// friends); the server checks shape, ownership and order.
import { v } from "convex/values";
import {
  type Applied,
  type Attempt,
  applyAttempt,
  initialLadder,
  loadLadder,
  storeLadder,
} from "../src/shared/ladder";
import type { Id } from "./_generated/dataModel";
import { internalMutation, type MutationCtx, mutation, query } from "./_generated/server";
import { attempt, fail, playerBySecret } from "./model";

/** Most attempts per upload. */
const MAX_BATCH = 100;

const finite = (n: number) => Number.isFinite(n);
const short = (s: string, max: number) => s.length >= 1 && s.length <= max;

/** Checks what the validator cannot: lengths, finite numbers and scores in range. */
function checkAttempt(a: Attempt): void {
  const ok =
    short(a.id, 64) &&
    short(a.subconceptId, 200) &&
    a.contentVersion.length <= 64 &&
    finite(a.at) &&
    a.at > 0 &&
    (a.kind === "item"
      ? short(a.itemId, 200) && finite(a.got) && finite(a.of) && a.got >= 0 && a.got <= a.of
      : finite(a.percent) && a.percent >= 0 && a.percent <= 100);
  if (!ok) fail("bad-input", `Attempt ${a.id.slice(0, 64)} is malformed`);
}

/** Writes what applying one attempt did: its feed lines. */
async function writeActivity(
  ctx: MutationCtx,
  player: Id<"players">,
  clientId: string,
  at: number,
  applied: Applied,
): Promise<void> {
  for (const [n, event] of applied.events.entries()) {
    await ctx.db.insert("activity", { player, at, clientId, n, event });
  }
}

/**
 * Appends the attempts, oldest first, to the player's log. Returns how many were new and how many
 * had been uploaded before.
 */
export const submit = mutation({
  args: { secret: v.string(), attempts: v.array(attempt) },
  returns: v.object({ accepted: v.number(), duplicates: v.number() }),
  handler: async (ctx, args) => {
    if (args.attempts.length > MAX_BATCH) fail("bad-input", `At most ${MAX_BATCH} per upload`);
    for (const a of args.attempts) checkAttempt(a);
    const player = await playerBySecret(ctx, args.secret);
    // A clock ahead of the server's cannot put an attempt in the future.
    const now = Date.now();
    let ladder = loadLadder(player.ladder);
    let { lastSeq } = player;
    let accepted = 0;
    for (const a of args.attempts) {
      const seen = await ctx.db
        .query("attempts")
        .withIndex("by_player_client_id", (q) => q.eq("player", player._id).eq("clientId", a.id))
        .unique();
      if (seen) continue;
      const applied = applyAttempt(ladder, a);
      ladder = applied.state;
      lastSeq += 1;
      accepted += 1;
      const at = Math.min(a.at, now);
      await ctx.db.insert("attempts", {
        player: player._id,
        seq: lastSeq,
        clientId: a.id,
        at,
        attempt: a,
        track: applied.track,
        rr: applied.rr,
      });
      await writeActivity(ctx, player._id, a.id, at, applied);
    }
    if (accepted > 0) {
      await ctx.db.patch("players", player._id, { ladder: storeLadder(ladder), lastSeq });
    }
    return { accepted, duplicates: args.attempts.length - accepted };
  },
});

/** Page size for `mine`. */
const MINE_PAGE = 200;

/**
 * The player's own attempts after `afterSeq`, in upload order, a page at a time. A recovered
 * account reads its history back with this.
 */
export const mine = query({
  args: { secret: v.string(), afterSeq: v.number() },
  returns: v.object({ attempts: v.array(attempt), lastSeq: v.number(), done: v.boolean() }),
  handler: async (ctx, { secret, afterSeq }) => {
    const player = await playerBySecret(ctx, secret);
    const page = await ctx.db
      .query("attempts")
      .withIndex("by_player_seq", (q) => q.eq("player", player._id).gt("seq", afterSeq))
      .take(MINE_PAGE);
    return {
      attempts: page.map((a) => a.attempt),
      lastSeq: page.at(-1)?.seq ?? afterSeq,
      done: page.length < MINE_PAGE,
    };
  },
});

/**
 * Replays a player's whole log under the current rules: RR and track per attempt, the feed and
 * the ladder state. Run after retuning src/shared/ladder.ts:
 * `npx convex run attempts:recompute '{"player": "<id>"}'`.
 */
export const recompute = internalMutation({
  args: { player: v.id("players") },
  returns: v.null(),
  handler: async (ctx, { player }) => {
    const old = await ctx.db
      .query("activity")
      .withIndex("by_player_at", (q) => q.eq("player", player))
      .collect();
    for (const line of old) await ctx.db.delete("activity", line._id);
    let ladder = initialLadder();
    const log = await ctx.db
      .query("attempts")
      .withIndex("by_player_seq", (q) => q.eq("player", player))
      .collect();
    for (const row of log) {
      const applied = applyAttempt(ladder, row.attempt);
      ladder = applied.state;
      await ctx.db.patch("attempts", row._id, { track: applied.track, rr: applied.rr });
      await writeActivity(ctx, player, row.clientId, row.at, applied);
    }
    await ctx.db.patch("players", player, { ladder: storeLadder(ladder) });
    return null;
  },
});
