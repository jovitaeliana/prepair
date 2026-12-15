// Validators for the shapes in src/shared/ladder.ts, and the helpers every function shares.
// Each validator is checked against its TypeScript type below, so the two cannot drift apart.
import { ConvexError, type Infer, v } from "convex/values";
import {
  type Attempt,
  type RecentRrBucket,
  type StoredTrackRank,
  TIERS,
} from "../src/shared/ladder";
import type { ActivityEvent, CharacterId, TrackRank } from "../src/shared/view-models";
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

const attemptBase = {
  id: v.string(),
  at: v.number(),
  subconceptId: v.string(),
  contentVersion: v.string(),
};

export const attempt = v.union(
  v.object({
    ...attemptBase,
    kind: v.literal("item"),
    section: v.union(
      v.literal("drills"),
      v.literal("exercises"),
      v.literal("multipleChoice"),
      v.literal("structured"),
      v.literal("design"),
    ),
    itemId: v.string(),
    got: v.number(),
    of: v.number(),
    correct: v.boolean(),
    complete: v.boolean(),
  }),
  v.object({ ...attemptBase, kind: v.literal("recall"), percent: v.number(), voided: v.boolean() }),
);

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
  v.object({ kind: v.literal("rank-reached"), track, rank }),
  v.object({ kind: v.literal("streak"), days: v.number() }),
);

// Compile-time checks that each validator and its type agree both ways.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const agree = <_ extends true>() => undefined;
agree<Same<Infer<typeof attempt>, Attempt>>();
agree<Same<Infer<typeof activityEvent>, ActivityEvent>>();
agree<Same<Infer<typeof storedTrackRank>, StoredTrackRank>>();
agree<Same<Infer<typeof recentRrBucket>, RecentRrBucket>>();
agree<Same<Infer<typeof trackRank>, TrackRank>>();
agree<Same<Infer<typeof character>, CharacterId>>();

/** The errors clients act on, as ConvexError data. */
export type ErrorCode =
  | "unknown-player"
  | "bad-input"
  | "invite-not-found"
  | "invite-used"
  | "own-invite"
  | "group-full"
  | "already-paired";

export function fail(code: ErrorCode, message: string): never {
  throw new ConvexError({ code, message });
}

/** Hex SHA-256. Secrets and recovery codes are random, so a fast hash is enough. */
export async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** The player whose device secret this is. Every public function but create and recover starts here. */
export async function playerBySecret(ctx: QueryCtx, secret: string): Promise<Doc<"players">> {
  const secretHash = await sha256(secret);
  const player = await ctx.db
    .query("players")
    .withIndex("by_secret", (q) => q.eq("secretHash", secretHash))
    .unique();
  if (!player) fail("unknown-player", "No player has this device secret");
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
