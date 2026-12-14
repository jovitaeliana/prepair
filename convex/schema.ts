// Player state only. Content (questions, rubrics, solutions) ships in the app and is graded on
// the player's machine; the server keeps who played what and what it was worth.
import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import { activityEvent, attempt, character, ladderState, track } from "./model";

export default defineSchema({
  /** One per account. The device secret and recovery code are kept only as SHA-256 hashes. */
  players: defineTable({
    name: v.string(),
    character,
    secretHash: v.string(),
    recoveryHash: v.string(),
    /** The fold of the player's attempts (src/shared/ladder.ts), kept up to date on upload. */
    ladder: ladderState,
    /** The seq of the player's last attempt. */
    lastSeq: v.number(),
  })
    .index("by_secret", ["secretHash"])
    .index("by_recovery", ["recoveryHash"]),

  /** Players who see each other's rank and activity. */
  groups: defineTable({
    size: v.number(),
    /** When the group filled, and the invite code that filled it. */
    pairedAt: v.optional(v.number()),
    code: v.optional(v.string()),
  }),

  memberships: defineTable({
    group: v.id("groups"),
    player: v.id("players"),
    joinedAt: v.number(),
  })
    .index("by_player", ["player"])
    .index("by_group", ["group"]),

  /** Single-use codes for joining a group. */
  invites: defineTable({
    code: v.string(),
    group: v.id("groups"),
    createdBy: v.id("players"),
    usedBy: v.optional(v.id("players")),
    usedAt: v.optional(v.number()),
  })
    .index("by_code", ["code"])
    .index("by_group", ["group"]),

  /** The append-only attempt log, in upload order per player. */
  attempts: defineTable({
    player: v.id("players"),
    /** 1, 2, 3... per player, in the order the client uploaded them. RR folds in this order. */
    seq: v.number(),
    /** The client's id for the attempt, unique per player. */
    clientId: v.string(),
    /** The client's time, but never later than the server's when it arrived. */
    at: v.number(),
    attempt,
    /** What the attempt did, under the rules when it arrived or was last replayed. */
    track: v.union(track, v.null()),
    rr: v.number(),
  })
    .index("by_player_client_id", ["player", "clientId"])
    .index("by_player_seq", ["player", "seq"])
    .index("by_player_at", ["player", "at"]),

  /** Feed lines, derived from attempts with the RR rules. */
  activity: defineTable({
    player: v.id("players"),
    at: v.number(),
    clientId: v.string(),
    /** Position among the attempt's events. */
    n: v.number(),
    event: activityEvent,
  }).index("by_player_at", ["player", "at"]),
});
