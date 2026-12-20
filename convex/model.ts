// Validators for the shapes in src/shared/ladder.ts, and the helpers every function shares.
// Each validator is checked against its TypeScript type below, so the two cannot drift apart.
import { ConvexError, type Infer, v } from "convex/values";
import {
  type Attempt,
  type RecentRrBucket,
  type StoredTrackGames,
  type StoredTrackRank,
  TIERS,
  TRACKS,
  type TrackGames,
  weekClocks,
} from "../src/shared/ladder";
import type { ActivityEvent, CharacterId, Track, TrackRank } from "../src/shared/view-models";
import type { Doc, Id } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";

export const track = v.union(v.literal("dsa"), v.literal("system-design"));
const tier = v.union(...TIERS.map((t) => v.literal(t)));
const subtier = v.union(v.literal(1), v.literal(2), v.literal(3));
const rank = v.object({ tier, subtier });
const trackRank = v.object({ tier, subtier, rr: v.number() });
export const storedTrackRank = v.object({ track, tier, subtier, rr: v.number() });
export const recentRrBucket = v.object({
  bucket: v.number(),
  dsa: v.number(),
  systemDesign: v.number(),
});
export const character = v.union(v.literal("crab"), v.literal("turtle"));

const stamp = { id: v.string(), at: v.number(), contentVersion: v.string() };
const attemptBase = { ...stamp, subconceptId: v.string() };
const section = v.union(
  v.literal("drills"),
  v.literal("exercises"),
  v.literal("multipleChoice"),
  v.literal("structured"),
  v.literal("design"),
);
const marks = {
  section,
  itemId: v.string(),
  got: v.number(),
  of: v.number(),
  correct: v.boolean(),
  complete: v.boolean(),
};
const gameKind = v.union(v.literal("placement"), v.literal("promotion"), v.literal("defence"));
const gameStamp = { ...stamp, kind: gameKind, gameId: v.string(), track, tier };
const gamePart = v.union(
  v.object({
    category: v.union(v.literal("trace"), v.literal("trigger"), v.literal("coding")),
    subconceptId: v.string(),
    section,
    itemId: v.string(),
    weight: v.number(),
  }),
  v.object({ category: v.literal("defence"), of: v.number(), weight: v.number() }),
);

export const attempt = v.union(
  v.object({ ...attemptBase, ...marks, kind: v.literal("item") }),
  v.object({ ...attemptBase, kind: v.literal("recall"), percent: v.number(), voided: v.boolean() }),
  v.object({ ...attemptBase, ...marks, kind: v.literal("reimplement") }),
  v.object({ ...attemptBase, ...marks, kind: v.literal("review") }),
  v.object({
    ...gameStamp,
    phase: v.literal("start"),
    seed: v.number(),
    durationMs: v.number(),
    parts: v.array(gamePart),
  }),
  v.object({
    ...gameStamp,
    phase: v.literal("end"),
    results: v.array(v.object({ got: v.number(), of: v.number() })),
  }),
  v.object({
    ...stamp,
    kind: v.literal("placement-choice"),
    track,
    choice: v.union(v.literal("play"), v.literal("decline"), v.literal("retake")),
  }),
);

const trackGamesFields = {
  track,
  weekFrom: v.union(v.number(), v.null()),
  cooldownUntil: v.number(),
  placementOffer: v.union(tier, v.null()),
  placementNext: v.union(tier, v.null()),
  placedTier: tier,
  open: v.union(
    v.object({
      id: v.string(),
      kind: gameKind,
      tier,
      startedAt: v.number(),
      endsAt: v.number(),
      parts: v.array(gamePart),
    }),
    v.null(),
  ),
};
/** A track's game state (TrackGames), private to the player. */
export const storedTrackGames = v.object(trackGamesFields);
/**
 * TrackGames as playerState may hold it: rows written before 0.2.1 have no placementOffer, and
 * attempts.submit rebuilds them from the log (see gamesOf).
 */
export const storedTrackGamesAnyVersion = v.object({
  ...trackGamesFields,
  placementOffer: v.optional(trackGamesFields.placementOffer),
});
/** Each track's weekly clock (weekClock), on partner-visible standings for weekly drops. */
export const weekClock = v.object({ track, at: v.union(v.number(), v.null()) });

export const activityEvent = v.union(
  v.object({
    kind: v.literal("solved"),
    subconcept: v.string(),
    item: v.union(v.literal("drill"), v.literal("exercise"), v.literal("question")),
    rr: v.number(),
  }),
  v.object({
    kind: v.literal("recall"),
    subconcept: v.string(),
    percent: v.number(),
    rr: v.number(),
  }),
  v.object({ kind: v.literal("mastered"), subconcept: v.string(), rr: v.number() }),
  v.object({ kind: v.literal("review-passed") }),
  v.object({ kind: v.literal("review-failed"), rr: v.number() }),
  v.object({ kind: v.literal("reimplemented"), subconcept: v.string(), rr: v.number() }),
  v.object({
    kind: v.literal("game"),
    game: gameKind,
    track,
    tier,
    percent: v.number(),
    passed: v.boolean(),
    rr: v.number(),
    rank,
  }),
  v.object({ kind: v.literal("rank-reached"), track, rank }),
  v.object({ kind: v.literal("rank-dropped"), track, rank, at: v.number() }),
  v.object({ kind: v.literal("streak"), days: v.number() }),
);

// Compile-time checks that each validator and its type agree both ways.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const agree = <_ extends true>() => undefined;
agree<Same<Infer<typeof attempt>, Attempt>>();
agree<Same<Infer<typeof activityEvent>, ActivityEvent>>();
agree<Same<Infer<typeof storedTrackRank>, StoredTrackRank>>();
agree<Same<Infer<typeof storedTrackGames>, StoredTrackGames>>();
agree<Same<Infer<typeof recentRrBucket>, RecentRrBucket>>();
agree<Same<Infer<typeof trackRank>, TrackRank>>();
agree<Same<Infer<typeof character>, CharacterId>>();

/** The errors clients act on, as ConvexError data. */
export type ErrorCode =
  | "signed-out"
  | "no-player"
  | "bad-input"
  | "note-too-large"
  | "handoff-in-progress"
  | "invite-not-found"
  | "invite-used"
  | "own-invite"
  | "group-full"
  | "already-paired";

export function fail(code: ErrorCode, message: string): never {
  throw new ConvexError({ code, message });
}

/**
 * The caller's player, or null when signed out or before `players.ensure` has made one. This is
 * the one place a function learns who is calling: the WorkOS identity's `tokenIdentifier`.
 */
export async function getPlayer(ctx: QueryCtx): Promise<Doc<"players"> | null> {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) return null;
  return ctx.db
    .query("players")
    .withIndex("by_token", (q) => q.eq("tokenIdentifier", identity.tokenIdentifier))
    .unique();
}

/** The caller's player. Fails `signed-out` without a valid token, `no-player` before `ensure`. */
export async function requirePlayer(ctx: QueryCtx): Promise<Doc<"players">> {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) fail("signed-out", "Sign in first");
  const player = await ctx.db
    .query("players")
    .withIndex("by_token", (q) => q.eq("tokenIdentifier", identity.tokenIdentifier))
    .unique();
  if (!player) fail("no-player", "This account has no player yet");
  return player;
}

/** The player's partner-visible standing, kept separate from identity and fold state. */
export function standingOf(ctx: QueryCtx, player: Id<"players">) {
  return ctx.db
    .query("playerStandings")
    .withIndex("by_player", (q) => q.eq("player", player))
    .unique();
}

/** The player's private ladder fold state (ranks, recall payouts, mastered, lastSeq). */
export function stateOf(ctx: QueryCtx, player: Id<"players">) {
  return ctx.db
    .query("playerState")
    .withIndex("by_player", (q) => q.eq("player", player))
    .unique();
}

/** The player's single-document sync cursor watched by their devices. */
export function syncHeadOf(ctx: QueryCtx, player: Id<"players">) {
  return ctx.db
    .query("syncHeads")
    .withIndex("by_player", (q) => q.eq("player", player))
    .unique();
}

/** The player's group membership, if any. A player is in at most one group. */
export function membershipOf(ctx: QueryCtx, player: Id<"players">) {
  return ctx.db
    .query("memberships")
    .withIndex("by_player", (q) => q.eq("player", player))
    .unique();
}

/** Every member of a group, oldest first. */
export function membersOf(ctx: QueryCtx, group: Id<"groups">) {
  return ctx.db
    .query("memberships")
    .withIndex("by_group", (q) => q.eq("group", group))
    .collect();
}

/** Each track's weekly clock, as partner-visible standings keep it. */
export function weekClocksOf(games: Readonly<Record<Track, TrackGames>>) {
  const clocks = weekClocks(games);
  return TRACKS.map((track) => ({ track, at: clocks[track] }));
}
