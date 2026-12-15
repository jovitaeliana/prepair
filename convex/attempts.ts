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
  type LadderState,
  loadRanks,
  recordRecentRr,
  solvedItemKey,
  storeRanks,
} from "../src/shared/ladder";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalMutation, type MutationCtx, mutation, query } from "./_generated/server";
import {
  attempt,
  fail,
  recentRrBucket,
  requirePlayer,
  standingOf,
  stateOf,
  storedTrackRank,
  syncHeadOf,
} from "./model";

/** Most attempts per upload. */
const MAX_BATCH = 100;
/** Rows per scheduled step during recompute, keeping every transaction well under Convex limits. */
const RECOMPUTE_BATCH = 250;
const MiB = 1 << 20;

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

/** True when the transaction should yield to a scheduled continuation before nearing Convex limits. */
async function lowHeadroom(ctx: MutationCtx): Promise<boolean> {
  const m = await ctx.meta.getTransactionMetrics();
  return (
    m.bytesRead.used > 4 * MiB ||
    m.bytesWritten.used > 2 * MiB ||
    m.databaseQueries.remaining < 500 ||
    m.documentsWritten.remaining < 500
  );
}

/**
 * Appends the attempts, oldest first, to the player's log. Looks up duplicate ids and solved keys
 * for the batch in parallel, updates `syncHeads` on any accepted attempt, and patches
 * `playerStandings` only when partner-visible rank, mastery count or recent RR changed.
 */
export const submit = mutation({
  args: { attempts: v.array(attempt) },
  returns: v.object({
    accepted: v.number(),
    duplicates: v.number(),
    prevSeq: v.number(),
    lastSeq: v.number(),
    assigned: v.array(v.object({ id: v.string(), seq: v.number(), at: v.number() })),
  }),
  handler: async (ctx, args) => {
    if (args.attempts.length > MAX_BATCH) fail("bad-input", `At most ${MAX_BATCH} per upload`);
    for (const a of args.attempts) checkAttempt(a);
    const player = await requirePlayer(ctx);
    const [stateDoc, standingDoc, headDoc] = await Promise.all([
      stateOf(ctx, player._id),
      standingOf(ctx, player._id),
      syncHeadOf(ctx, player._id),
    ]);
    if (!stateDoc || !standingDoc || !headDoc) {
      fail("no-player", "Player state records are missing");
    }

    // Deduplicate within the incoming batch before hitting the database.
    const uniqueBatch: Attempt[] = [];
    const seenInBatch = new Set<string>();
    for (const a of args.attempts) {
      if (!seenInBatch.has(a.id)) {
        seenInBatch.add(a.id);
        uniqueBatch.push(a);
      }
    }

    const itemKeys = [
      ...new Set(
        uniqueBatch
          .filter((a): a is Extract<Attempt, { kind: "item" }> => a.kind === "item" && a.correct)
          .map(solvedItemKey),
      ),
    ];

    const [existingAttempts, existingSolved] = await Promise.all([
      Promise.all(
        uniqueBatch.map((a) =>
          ctx.db
            .query("attempts")
            .withIndex("by_player_client_id", (q) =>
              q.eq("player", player._id).eq("clientId", a.id),
            )
            .unique(),
        ),
      ),
      Promise.all(
        itemKeys.map((key) =>
          ctx.db
            .query("solvedItems")
            .withIndex("by_player_key", (q) => q.eq("player", player._id).eq("key", key))
            .unique(),
        ),
      ),
    ]);

    const solvedSet = new Set<string>();
    existingSolved.forEach((doc, i) => {
      const key = itemKeys[i];
      if (doc && key) solvedSet.add(key);
    });

    // A clock ahead of the server's cannot put an attempt in the future.
    const now = Date.now();
    // Hydrate LadderState with only the solved keys touched by this batch.
    let ladder: LadderState = {
      ranks: loadRanks(stateDoc.ranks),
      solved: [...solvedSet],
      recallPaid: stateDoc.recallPaid,
      mastered: stateDoc.mastered,
    };
    const prevSeq = stateDoc.lastSeq;
    let lastSeq = prevSeq;
    let accepted = 0;
    let recentRr = standingDoc.recentRr;
    let standingChanged = false;
    const assigned: { id: string; seq: number; at: number }[] = [];

    for (let i = 0; i < uniqueBatch.length; i++) {
      if (existingAttempts[i]) continue;
      const a = uniqueBatch[i];
      if (!a) continue;
      const prevSolvedCount = ladder.solved.length;
      const applied = applyAttempt(ladder, a);
      ladder = applied.state;
      lastSeq += 1;
      accepted += 1;
      const at = Math.min(a.at, now);
      assigned.push({ id: a.id, seq: lastSeq, at });
      await ctx.db.insert("attempts", {
        player: player._id,
        seq: lastSeq,
        clientId: a.id,
        at,
        attempt: a,
        track: applied.track,
        rr: applied.rr,
      });
      if (a.kind === "item" && ladder.solved.length > prevSolvedCount) {
        await ctx.db.insert("solvedItems", { player: player._id, key: solvedItemKey(a) });
      }
      await writeActivity(ctx, player._id, a.id, at, applied);
      if (applied.track && applied.rr !== 0) {
        recentRr = recordRecentRr(recentRr, at, applied.track, applied.rr, now);
        standingChanged = true;
      }
    }

    if (accepted > 0) {
      const ranks = storeRanks(ladder.ranks);
      await ctx.db.patch("playerState", stateDoc._id, {
        lastSeq,
        ranks,
        recallPaid: ladder.recallPaid,
        mastered: ladder.mastered,
      });
      await ctx.db.patch("syncHeads", headDoc._id, { attemptsSeq: lastSeq });
      if (standingChanged || ladder.mastered.length !== standingDoc.masteredCount) {
        await ctx.db.patch("playerStandings", standingDoc._id, {
          ranks,
          masteredCount: ladder.mastered.length,
          recentRr,
        });
      }
    }

    return {
      accepted,
      duplicates: args.attempts.length - accepted,
      prevSeq,
      lastSeq,
      assigned,
    };
  },
});

/** Page size for `mine`. */
const MINE_PAGE = 200;

/**
 * The player's own attempts after `afterSeq`, in upload order (`seq`), a page at a time, with each
 * attempt dated at its server-clamped `at`. Used for initial history download and ongoing pull
 * across devices.
 */
export const mine = query({
  args: { afterSeq: v.number() },
  returns: v.object({
    attempts: v.array(v.object({ seq: v.number(), attempt })),
    lastSeq: v.number(),
    done: v.boolean(),
  }),
  handler: async (ctx, { afterSeq }) => {
    const player = await requirePlayer(ctx);
    const page = await ctx.db
      .query("attempts")
      .withIndex("by_player_seq", (q) => q.eq("player", player._id).gt("seq", afterSeq))
      .take(MINE_PAGE);
    return {
      attempts: page.map((a) => ({ seq: a.seq, attempt: { ...a.attempt, at: a.at } })),
      lastSeq: page.at(-1)?.seq ?? afterSeq,
      done: page.length < MINE_PAGE,
    };
  },
});

const recomputePhase = v.union(
  v.object({ kind: v.literal("clear-activity") }),
  v.object({ kind: v.literal("clear-solved") }),
  v.object({
    kind: v.literal("replay"),
    afterSeq: v.number(),
    ranks: v.array(storedTrackRank),
    recallPaid: v.record(v.string(), v.number()),
    mastered: v.array(v.string()),
    recentRr: v.array(recentRrBucket),
  }),
);

/**
 * Replays a player's whole log under the current rules in scheduled batches: RR and track per
 * attempt, solved items, the feed, fold state and standings. Run after retuning
 * src/shared/ladder.ts: `npx convex run attempts:recompute '{"player": "<id>"}'`.
 * Intended as an admin replay while the player is idle.
 */
export const recompute = internalMutation({
  args: { player: v.id("players") },
  returns: v.null(),
  handler: async (ctx, { player }) => {
    const doc = await ctx.db.get("players", player);
    if (!doc) fail("no-player", "No player has this id");
    await ctx.scheduler.runAfter(0, internal.attempts.recomputeStep, {
      player,
      now: Date.now(),
      phase: { kind: "clear-activity" },
    });
    return null;
  },
});

/** One bounded step of `recompute`, chaining to itself via the scheduler until complete. */
export const recomputeStep = internalMutation({
  args: {
    player: v.id("players"),
    now: v.number(),
    phase: recomputePhase,
  },
  returns: v.null(),
  handler: async (ctx, { player, now, phase }) => {
    if (phase.kind === "clear-activity") {
      const batch = await ctx.db
        .query("activity")
        .withIndex("by_player_at", (q) => q.eq("player", player))
        .take(RECOMPUTE_BATCH);
      let deleted = 0;
      for (const row of batch) {
        await ctx.db.delete("activity", row._id);
        deleted += 1;
        if (deleted < batch.length && (await lowHeadroom(ctx))) break;
      }
      const more = deleted < batch.length || batch.length === RECOMPUTE_BATCH;
      await ctx.scheduler.runAfter(0, internal.attempts.recomputeStep, {
        player,
        now,
        phase: more ? { kind: "clear-activity" } : { kind: "clear-solved" },
      });
      return null;
    }

    if (phase.kind === "clear-solved") {
      const batch = await ctx.db
        .query("solvedItems")
        .withIndex("by_player_key", (q) => q.eq("player", player))
        .take(RECOMPUTE_BATCH);
      let deleted = 0;
      for (const row of batch) {
        await ctx.db.delete("solvedItems", row._id);
        deleted += 1;
        if (deleted < batch.length && (await lowHeadroom(ctx))) break;
      }
      const more = deleted < batch.length || batch.length === RECOMPUTE_BATCH;
      await ctx.scheduler.runAfter(0, internal.attempts.recomputeStep, {
        player,
        now,
        phase: more
          ? { kind: "clear-solved" }
          : {
              kind: "replay",
              afterSeq: 0,
              ranks: storeRanks(initialLadder().ranks),
              recallPaid: {},
              mastered: [],
              recentRr: [],
            },
      });
      return null;
    }

    // Phase 3: replay attempts in upload order.
    const rows = await ctx.db
      .query("attempts")
      .withIndex("by_player_seq", (q) => q.eq("player", player).gt("seq", phase.afterSeq))
      .take(RECOMPUTE_BATCH);

    const itemKeys = [
      ...new Set(
        rows
          .map((r) => r.attempt)
          .filter((a): a is Extract<Attempt, { kind: "item" }> => a.kind === "item" && a.correct)
          .map(solvedItemKey),
      ),
    ];
    const existingSolved = await Promise.all(
      itemKeys.map((key) =>
        ctx.db
          .query("solvedItems")
          .withIndex("by_player_key", (q) => q.eq("player", player).eq("key", key))
          .unique(),
      ),
    );
    const solvedSet = new Set<string>();
    existingSolved.forEach((doc, i) => {
      const key = itemKeys[i];
      if (doc && key) solvedSet.add(key);
    });

    let ladder: LadderState = {
      ranks: loadRanks(phase.ranks),
      solved: [...solvedSet],
      recallPaid: phase.recallPaid,
      mastered: phase.mastered,
    };
    let recentRr = phase.recentRr;
    let lastSeq = phase.afterSeq;
    let processed = 0;

    for (const row of rows) {
      const prevSolvedCount = ladder.solved.length;
      const applied = applyAttempt(ladder, row.attempt);
      ladder = applied.state;
      lastSeq = row.seq;
      processed += 1;
      if (row.track !== applied.track || row.rr !== applied.rr) {
        await ctx.db.patch("attempts", row._id, { track: applied.track, rr: applied.rr });
      }
      if (row.attempt.kind === "item" && ladder.solved.length > prevSolvedCount) {
        await ctx.db.insert("solvedItems", { player, key: solvedItemKey(row.attempt) });
      }
      await writeActivity(ctx, player, row.clientId, row.at, applied);
      if (applied.track && applied.rr !== 0) {
        recentRr = recordRecentRr(recentRr, row.at, applied.track, applied.rr, now);
      }
      if (processed < rows.length && (await lowHeadroom(ctx))) break;
    }

    const ranks = storeRanks(ladder.ranks);
    const more = processed < rows.length || rows.length === RECOMPUTE_BATCH;
    if (more) {
      await ctx.scheduler.runAfter(0, internal.attempts.recomputeStep, {
        player,
        now,
        phase: {
          kind: "replay",
          afterSeq: lastSeq,
          ranks,
          recallPaid: ladder.recallPaid,
          mastered: ladder.mastered,
          recentRr,
        },
      });
      return null;
    }

    const [stateDoc, standingDoc, headDoc] = await Promise.all([
      stateOf(ctx, player),
      standingOf(ctx, player),
      syncHeadOf(ctx, player),
    ]);
    if (stateDoc) {
      await ctx.db.patch("playerState", stateDoc._id, {
        lastSeq,
        ranks,
        recallPaid: ladder.recallPaid,
        mastered: ladder.mastered,
      });
    }
    if (standingDoc) {
      await ctx.db.patch("playerStandings", standingDoc._id, {
        ranks,
        masteredCount: ladder.mastered.length,
        recentRr,
      });
    }
    if (headDoc) {
      await ctx.db.patch("syncHeads", headDoc._id, { attemptsSeq: lastSeq });
    }
    return null;
  },
});
