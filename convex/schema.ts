// Player state only. Content (questions, rubrics, solutions) ships in the app and is graded on
// the player's machine; the server keeps who played what and what it was worth.
// Player data is split by update frequency and size: identity (`players`) rarely changes,
// partner-visible standings (`playerStandings`) update only when rank or RR moves, private fold
// state (`playerState`) and solved keys (`solvedItems`) stay off partner queries, and `syncHeads`
// gives a single small cursor document per player.
import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import {
  activityEvent,
  attempt,
  character,
  recentRrBucket,
  storedTrackGamesAnyVersion,
  storedTrackRank,
  track,
  weekClock,
} from "./model";

export default defineSchema({
  /**
   * One per signed-in account. `tokenIdentifier` is the WorkOS identity as Convex reports it
   * (issuer and user id), so every function finds the caller with `requirePlayer`.
   */
  players: defineTable({
    tokenIdentifier: v.string(),
    name: v.string(),
    character,
    /** The player's LeetCode username, absent until set (players.setLeetcode). */
    leetcode: v.optional(v.string()),
  }).index("by_token", ["tokenIdentifier"]),

  /** Partner-visible standing. Patched only when ranks, mastery count or recent RR changes. */
  playerStandings: defineTable({
    player: v.id("players"),
    ranks: v.array(storedTrackRank),
    masteredCount: v.number(),
    /** 15-minute RR buckets for the last 48 hours; client sums local "today" from these. */
    recentRr: v.array(recentRrBucket),
    /** Each track's weekly clock, so the partner sees weekly drops and `defenceInDays`. */
    weekClocks: v.optional(v.array(weekClock)),
  }).index("by_player", ["player"]),

  /** Private fold state (src/shared/ladder.ts), without the solved item list. */
  playerState: defineTable({
    player: v.id("players"),
    /** The seq of the player's last attempt. */
    lastSeq: v.number(),
    ranks: v.array(storedTrackRank),
    recallPaid: v.record(v.string(), v.number()),
    mastered: v.array(v.string()),
    /**
     * Games, placement and rank defence per track (TrackGames). Missing on players from before
     * games existed, and without placementOffer on players from before 0.2.1: attempts.submit
     * rebuilds it from their log once.
     */
    games: v.optional(v.array(storedTrackGamesAnyVersion)),
  }).index("by_player", ["player"]),

  /**
   * Keys paid once per player (src/shared/ladder.ts paidKey): solved items and reimplemented
   * exercises, one row each, for O(1) lookup on upload.
   */
  solvedItems: defineTable({
    player: v.id("players"),
    key: v.string(),
  }).index("by_player_key", ["player", "key"]),

  /** Single small sync cursor per player, updated on attempt and note writes. */
  syncHeads: defineTable({
    player: v.id("players"),
    attemptsSeq: v.number(),
    notesTs: v.commitTs(),
  }).index("by_player", ["player"]),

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
    .index("by_player_seq", ["player", "seq"]),

  /** Feed lines, derived from attempts with the RR rules. */
  activity: defineTable({
    player: v.id("players"),
    at: v.number(),
    clientId: v.string(),
    /** Position among the attempt's events. */
    n: v.number(),
    event: activityEvent,
  }).index("by_player_at", ["player", "at"]),

  /** Synced note metadata: small rows for path lookup, commitTs delta sync and partner tree. */
  noteMeta: defineTable({
    player: v.id("players"),
    /** Normalized POSIX relative path, e.g. "dsa/arrays/hash-tracking.md". */
    path: v.string(),
    /** Lowercased path for cross-platform case-insensitive collision checks. */
    pathLower: v.string(),
    /** Present when live; undefined on soft-deleted tombstones. */
    bodyId: v.optional(v.id("noteBodies")),
    /** SHA-256 hex of full file text, or "" when deleted. */
    hash: v.string(),
    /** Player-written words (playerWords(body)), or 0 when deleted. */
    words: v.number(),
    /** Frontmatter title or filename stem. */
    title: v.string(),
    /** Populated when path matches a curriculum subconcept note. */
    subconceptId: v.optional(v.string()),
    /** Soft-delete tombstone so commitTs delta sync propagates deletes. */
    deleted: v.boolean(),
    /** Monotonic per-note revision (1, 2, 3...) for optimistic concurrency. */
    rev: v.number(),
    /** Random per-install deviceId that committed this revision. */
    updatedBy: v.string(),
    /** Wall-clock ms for display, clamped to <= server time. */
    updatedAt: v.number(),
    /** Strictly increasing commit timestamp for delta pulls. */
    updatedTs: v.commitTs(),
  })
    .index("by_player_path", ["player", "path"])
    .index("by_player_path_lower", ["player", "pathLower"])
    .index("by_player_updated", ["player", "updatedTs"]),

  /** Synced note text, kept in its own unindexed table so text uses 1x DB storage. */
  noteBodies: defineTable({
    player: v.id("players"),
    content: v.string(),
  }),

  /** Explicit active-computer ownership, liveness probe and handoff state (one doc per player). */
  playerSessions: defineTable({
    player: v.id("players"),
    /** Bumped on every active-device change. */
    epoch: v.number(),
    activeDeviceId: v.optional(v.string()),
    activeDeviceName: v.optional(v.string()),
    /** Server ms when activeDeviceId last proved liveness (enter, ackProbe, takeover). */
    lastAliveAt: v.number(),
    /** Liveness probe from a newly arrived computer checking if activeDeviceId is awake. */
    probe: v.optional(
      v.object({
        id: v.string(),
        byDeviceId: v.string(),
        byDeviceName: v.string(),
        sentAt: v.number(),
      }),
    ),
    /** Graceful handoff requested by another computer waiting for activeDeviceId to flush. */
    handoff: v.optional(
      v.object({
        id: v.string(),
        fromDeviceId: v.string(),
        toDeviceId: v.string(),
        toDeviceName: v.string(),
        requestedAt: v.number(),
      }),
    ),
  }).index("by_player", ["player"]),
});
