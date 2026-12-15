// The ladder rules: how attempts become RR, rank, mastery and activity.
// Pure, with no Node or Electron imports: the Convex functions (convex/attempts.ts) run it on
// every upload, and the app (src/main/ladder.ts) runs it over the local attempt log, so the player
// sees their own rank offline or unpaired and both agree once synced.
// Rank is a fold of applyAttempt over a player's attempts in upload order, never stored on its
// own, so the rules below can be retuned and replayed (internal.attempts.recompute) without
// losing history.
import { CURRICULUM_MAP } from "../content/map";
import type { TIERS as SCHEMA_TIERS } from "../content/schema";
import type { ItemRef } from "../drill-host/types";
import type {
  ActivityEvent,
  OverallStanding,
  PlayerIdentity,
  PlayerStanding,
  Rank,
  Subtier,
  Tier,
  Track,
  TrackRank,
} from "./view-models";

// Tunable constants. PLAN.md fixes none of these numbers.

/** Where a new player starts in each track. Stands in for placement matches, not built yet. */
export const START_RANK: Readonly<Record<Track, TrackRank>> = {
  dsa: { tier: "gold", subtier: 1, rr: 0 },
  "system-design": { tier: "gold", subtier: 1, rr: 0 },
};
/** First time a drill is answered all right. */
export const DRILL_RR = 2;
/** First time an exercise or question is answered all right. */
export const PRACTICE_RR = 4;
/** A recall match at 100 percent. A replay pays only what it adds over the best so far. */
export const RECALL_RR = 10;
/** Paid once, with the recall match that masters a subconcept. */
export const MASTERY_RR = 20;
/** A recall match at or above this masters its subconcept. */
export const RECALL_PASS_PERCENT = 60;
/** System design ranks, and counts towards overall rank, once DSA reaches this. */
export const SYSTEM_DESIGN_OPENS: Rank = { tier: "gold", subtier: 1 };
/** Players in a group. The data model allows N; the UI shows two. */
export const GROUP_SIZE = 2;

// Attempts

interface AttemptBase {
  /** Made by the client when the attempt happens, so an upload can be retried safely. */
  id: string;
  /** Epoch milliseconds on the player's clock. */
  at: number;
  subconceptId: string;
  /** A hash of the content the attempt was marked against. */
  contentVersion: string;
}

/** One attempt as the attempt log and the server keep it. */
export type Attempt =
  /** A drill, exercise or question, marked by the drill engine (and the judge for free text). */
  | (AttemptBase & {
      kind: "item";
      section: ItemRef["section"];
      itemId: string;
      /** Credit over the parts that were marked. */
      got: number;
      of: number;
      /** Every part right. */
      correct: boolean;
      /** No part unmarked. */
      complete: boolean;
    })
  /** A recall match, graded by the judge. */
  | (AttemptBase & { kind: "recall"; percent: number; voided: boolean });

/**
 * Attempt kinds PLAN.md has that the app does not play yet. Each becomes a member of Attempt,
 * with its rule in applyAttempt, when it is built.
 */
export type PlannedAttemptKind =
  "leetcode" | "reimplement" | "review" | "placement" | "promotion" | "defence";

// Ranks

/** Lowest first. Kept here rather than imported, so the renderer can use this module without zod. */
export const TIERS = [
  "bronze",
  "silver",
  "gold",
  "platinum",
  "diamond",
  "master",
  "challenger",
] as const satisfies typeof SCHEMA_TIERS;

/** Positive when a is above b. */
export function compareRanks(a: Rank, b: Rank): number {
  return TIERS.indexOf(a.tier) - TIERS.indexOf(b.tier) || a.subtier - b.subtier;
}

function subtierBelow(subtier: Subtier): Subtier {
  return subtier === 3 ? 2 : 1;
}

/**
 * Adds RR, moving up a subtier at 100 in subtiers 1 and 2; in subtier 3 RR stops at 100, since
 * the next tier needs a promotion game. A loss stops at 0, and a loss taken at 0 RR demotes one
 * subtier (to 0 RR), never below subtier 1 of the tier.
 */
export function addRr(rank: TrackRank, delta: number): TrackRank {
  if (delta < 0) {
    if (rank.rr > 0) return { ...rank, rr: Math.max(0, rank.rr + delta) };
    return { ...rank, subtier: subtierBelow(rank.subtier) };
  }
  let { subtier, rr } = rank;
  rr += delta;
  while (rr >= 100 && subtier < 3) {
    rr -= 100;
    subtier = subtier === 1 ? 2 : 3;
  }
  return { tier: rank.tier, subtier, rr: Math.min(100, rr) };
}

export function systemDesignOpen(dsa: Rank): boolean {
  return compareRanks(dsa, SYSTEM_DESIGN_OPENS) >= 0;
}

const rankOf = ({ tier, subtier }: Rank): Rank => ({ tier, subtier });

/**
 * The highest rank among active tracks, capped at subtier 3 of the tier above the weakest one.
 * System design is active once DSA reaches SYSTEM_DESIGN_OPENS.
 */
export function overallStanding(ranks: Readonly<Record<Track, TrackRank>>): OverallStanding {
  const active: Track[] = systemDesignOpen(ranks.dsa) ? ["dsa", "system-design"] : ["dsa"];
  const sorted = active.toSorted((a, b) => compareRanks(ranks[b], ranks[a]));
  const highest = ranks[sorted[0] ?? "dsa"];
  const weakest = sorted.at(-1) ?? "dsa";
  if (active.length < 2) return { rank: rankOf(highest), cap: null };
  const capTier: Tier =
    TIERS[Math.min(TIERS.indexOf(ranks[weakest].tier) + 1, TIERS.length - 1)] ?? "challenger";
  const cap: Rank = { tier: capTier, subtier: 3 };
  return {
    rank: compareRanks(highest, cap) > 0 ? cap : rankOf(highest),
    cap: { tier: capTier, by: weakest },
  };
}

// The fold

/** What a player's attempts add up to. Arrays, so it stores as it is in Convex. */
export interface LadderState {
  ranks: Record<Track, TrackRank>;
  /** Items answered all right at least once, as "subconceptId/section/itemId". */
  solved: string[];
  /** The best recall RR paid so far, by subconcept id. */
  recallPaid: Record<string, number>;
  /** Mastered subconcept ids, in the order they were mastered. */
  mastered: string[];
}

/**
 * One track's rank as Convex stores and sends it. Convex object keys must be identifiers, and
 * records cannot have literal keys, so track ranks are stored as a list.
 */
export interface StoredTrackRank extends TrackRank {
  track: Track;
}

/** LadderState as Convex stores and sends it. */
export interface StoredLadder extends Omit<LadderState, "ranks"> {
  ranks: StoredTrackRank[];
}

const TRACKS = Object.keys(START_RANK) as Track[];

export function storeRanks(ranks: Readonly<Record<Track, TrackRank>>): StoredTrackRank[] {
  return TRACKS.map((track) => ({ track, ...ranks[track] }));
}

export function loadRanks(stored: readonly StoredTrackRank[]): Record<Track, TrackRank> {
  const ranks = { ...START_RANK };
  for (const { track, ...rank } of stored) ranks[track] = rank;
  return ranks;
}

export function storeLadder(state: LadderState): StoredLadder {
  return { ...state, ranks: storeRanks(state.ranks) };
}

export function loadLadder(stored: StoredLadder): LadderState {
  return { ...stored, ranks: loadRanks(stored.ranks) };
}

export function initialLadder(): LadderState {
  return { ranks: { ...START_RANK }, solved: [], recallPaid: {}, mastered: [] };
}

/** Width of one recent-RR bucket. Every IANA timezone offset is a multiple of 15 minutes. */
export const RR_BUCKET_MS = 15 * 60_000;
/** How far back recent-RR buckets are kept: covers "today" in every timezone. */
export const RR_BUCKET_WINDOW_MS = 48 * 3_600_000;

/** RR earned in one 15-minute window, per track. Stored on standings so pairs.view skips attempts. */
export interface RecentRrBucket {
  /** Math.floor(epochMs / RR_BUCKET_MS). */
  bucket: number;
  dsa: number;
  systemDesign: number;
}

/** Adds `rr` to the 15-minute bucket of `at` and drops buckets older than 48 hours before `now`. */
export function recordRecentRr(
  buckets: readonly RecentRrBucket[],
  at: number,
  track: Track,
  rr: number,
  now: number,
): RecentRrBucket[] {
  const minBucket = Math.floor((now - RR_BUCKET_WINDOW_MS) / RR_BUCKET_MS);
  const bucket = Math.floor(at / RR_BUCKET_MS);
  const kept = buckets.filter((b) => b.bucket >= minBucket);
  if (bucket < minBucket || rr === 0) return kept;
  const index = kept.findIndex((b) => b.bucket === bucket);
  if (index >= 0) {
    const current = kept[index];
    if (!current) return kept;
    return kept.with(index, {
      bucket,
      dsa: current.dsa + (track === "dsa" ? rr : 0),
      systemDesign: current.systemDesign + (track === "system-design" ? rr : 0),
    });
  }
  return [
    ...kept,
    {
      bucket,
      dsa: track === "dsa" ? rr : 0,
      systemDesign: track === "system-design" ? rr : 0,
    },
  ];
}

/**
 * Sums RR per track from buckets at or after `since`. Exact when `since` is on a 15-minute
 * boundary, which local midnight is in every IANA timezone.
 */
export function rrSinceBuckets(
  buckets: readonly RecentRrBucket[],
  since: number,
): Record<Track, number> {
  const minBucket = Math.ceil(since / RR_BUCKET_MS);
  const total: Record<Track, number> = { dsa: 0, "system-design": 0 };
  for (const b of buckets) {
    if (b.bucket >= minBucket) {
      total.dsa += b.dsa;
      total["system-design"] += b.systemDesign;
    }
  }
  return total;
}

/** The key a solved item attempt occupies in LadderState.solved and the solvedItems table. */
export function solvedItemKey(attempt: Extract<Attempt, { kind: "item" }>): string {
  return `${attempt.subconceptId}/${attempt.section}/${attempt.itemId}`;
}

/** What one attempt did. */
export interface Applied {
  state: LadderState;
  /** The attempt's track, or null for a subconcept this build's curriculum does not list. */
  track: Track | null;
  /** RR gained (or, later, lost). */
  rr: number;
  events: ActivityEvent[];
}

const places = new Map(
  (Object.keys(CURRICULUM_MAP) as Track[]).flatMap((track) =>
    CURRICULUM_MAP[track].flatMap(({ patterns }) =>
      patterns.flatMap((pattern) =>
        pattern.subconcepts.map((s) => [s.id, { track, name: s.name }] as const),
      ),
    ),
  ),
);

const itemKind = (section: ItemRef["section"]) =>
  section === "drills" ? "drill" : section === "exercises" ? "exercise" : "question";

/**
 * Applies one attempt to a player's state. An item pays the first time it is answered all right;
 * a recall match pays its percentage of RECALL_RR, less what earlier matches on the subconcept
 * paid, plus MASTERY_RR when it passes. Nothing pays on a subconcept already mastered, or on one
 * this build does not know (it is kept, and pays once the curriculum lists it and the log is
 * replayed).
 */
export function applyAttempt(state: LadderState, attempt: Attempt): Applied {
  const place = places.get(attempt.subconceptId);
  if (!place) return { state, track: null, rr: 0, events: [] };
  const { track, name: subconcept } = place;
  const nothing: Applied = { state, track, rr: 0, events: [] };
  switch (attempt.kind) {
    case "item": {
      const key = solvedItemKey(attempt);
      if (!attempt.correct || state.solved.includes(key)) return nothing;
      const item = itemKind(attempt.section);
      const rr = item === "drill" ? DRILL_RR : PRACTICE_RR;
      return gain({ ...state, solved: [...state.solved, key] }, track, rr, [
        { kind: "solved", subconcept, item, rr },
      ]);
    }
    case "recall": {
      if (state.mastered.includes(attempt.subconceptId)) return nothing;
      const percent = attempt.voided ? 0 : Math.max(0, Math.min(100, attempt.percent));
      const earned = Math.round((RECALL_RR * percent) / 100);
      const paid = state.recallPaid[attempt.subconceptId] ?? 0;
      const recallRr = Math.max(0, earned - paid);
      const passed = percent >= RECALL_PASS_PERCENT;
      const rr = recallRr + (passed ? MASTERY_RR : 0);
      const next: LadderState = {
        ...state,
        recallPaid: { ...state.recallPaid, [attempt.subconceptId]: Math.max(paid, earned) },
        mastered: passed ? [...state.mastered, attempt.subconceptId] : state.mastered,
      };
      const event: ActivityEvent | null = passed
        ? { kind: "mastered", subconcept, rr }
        : recallRr > 0
          ? { kind: "recall", subconcept, percent, rr }
          : null;
      return gain(next, track, rr, event ? [event] : []);
    }
  }
}

function gain(state: LadderState, track: Track, rr: number, events: ActivityEvent[]): Applied {
  const before = state.ranks[track];
  const after = addRr(before, rr);
  const reached: ActivityEvent[] =
    compareRanks(after, before) > 0 ? [{ kind: "rank-reached", track, rank: rankOf(after) }] : [];
  return {
    state: { ...state, ranks: { ...state.ranks, [track]: after } },
    track,
    rr,
    events: [...events, ...reached],
  };
}

/** Folds a player's attempts, oldest first, into their state and what each attempt did. */
export function deriveLadder(attempts: readonly Attempt[]): {
  state: LadderState;
  applied: (Applied & { attempt: Attempt })[];
} {
  let state = initialLadder();
  const applied = attempts.map((attempt) => {
    const step = applyAttempt(state, attempt);
    state = step.state;
    return { ...step, attempt };
  });
  return { state, applied };
}

/** A player's standing as the screens show it. Review streaks and rank defence are not built. */
export function playerStanding(
  identity: PlayerIdentity,
  ranks: Readonly<Record<Track, TrackRank>>,
  mastered: number,
  rrToday: Readonly<Record<Track, number>>,
): PlayerStanding {
  const ranked = (track: Track) =>
    ({
      state: "ranked",
      rank: ranks[track],
      rrToday: rrToday[track],
      defenceInDays: null,
    }) as const;
  return {
    ...identity,
    tracks: {
      dsa: ranked("dsa"),
      "system-design": systemDesignOpen(ranks.dsa)
        ? ranked("system-design")
        : { state: "locked", opensAt: SYSTEM_DESIGN_OPENS },
    },
    overall: overallStanding(ranks),
    subconceptsMastered: mastered,
    reviewStreakDays: 0,
  };
}
