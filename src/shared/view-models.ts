// What each renderer screen needs, independent of where the data comes from.
// Today the renderer fills these from sample data (src/renderer/src/data/sample.ts); a later
// milestone fills them from Convex queries. Pure types: no runtime imports.
import type { Tier, Track } from "../content/schema";

export type { Tier, Track };

/** Subtiers run 1 to 3, 1 the lowest. */
export type Subtier = 1 | 2 | 3;

export interface Rank {
  tier: Tier;
  subtier: Subtier;
}

/** A rank inside one track, with RR from 0 to 100. */
export interface TrackRank extends Rank {
  rr: number;
}

export type CharacterId = "crab" | "turtle";

export interface PlayerIdentity {
  name: string;
  character: CharacterId;
}

export type TrackStanding =
  | {
      state: "ranked";
      rank: TrackRank;
      /** RR gained or lost today. */
      rrToday: number;
      /** Days until a rank defence is due, or null when none is near. */
      defenceInDays: number | null;
    }
  /** System design opens once DSA reaches this rank. */
  | { state: "locked"; opensAt: Rank };

export interface OverallStanding {
  rank: Rank;
  /** Overall rank is capped at one tier above the weakest active track. */
  cap: { tier: Tier; by: Track } | null;
}

export interface PlayerStanding extends PlayerIdentity {
  tracks: Record<Track, TrackStanding>;
  overall: OverallStanding;
  subconceptsMastered: number;
  reviewStreakDays: number;
}

/** The seven steps of the subconcept loop, in order. */
export const LOOP_STEPS = [
  "primer",
  "drills",
  "notes",
  "recall",
  "leetcode",
  "reimplement",
  "review",
] as const;

export type LoopStep = (typeof LOOP_STEPS)[number];

export type ActivityEvent =
  | { kind: "mastered"; subconcept: string; rr: number }
  | { kind: "review-passed" }
  | { kind: "review-failed"; rr: number }
  | { kind: "rank-reached"; track: Track; rank: Rank }
  | { kind: "streak"; days: number };

export interface ActivityItem {
  id: string;
  actor: "me" | "partner";
  /** Epoch milliseconds. */
  at: number;
  event: ActivityEvent;
}

/** Work that is due now: next-day reimplementations and spaced reviews. */
export type DueItem =
  | { id: string; kind: "reimplement"; problem: string; rrUpTo: number }
  | { id: string; kind: "review"; fromTier: Tier; rrOnFail: number };

/** The next step of the subconcept in progress. */
export interface NextStep {
  subconceptId: string;
  subconcept: string;
  pattern: string;
  step: LoopStep;
  rrUpTo: number;
}

/** The two players and the sidebar badge. */
export interface ShellView {
  me: PlayerStanding;
  partner: PlayerStanding;
  dueCount: number;
}

export interface TodayView {
  me: PlayerStanding;
  partner: PlayerStanding;
  due: DueItem[];
  next: NextStep | null;
  /** The partner's recent activity, newest first. */
  partnerActivity: ActivityItem[];
}

export type SubconceptProgress =
  { state: "new" } | { state: "in-progress"; step: LoopStep } | { state: "mastered" };

export interface LadderSubconcept {
  id: string;
  name: string;
  progress: SubconceptProgress;
  /** True when the subconcept page can be opened. */
  open: boolean;
}

export interface LadderPattern {
  name: string;
  subconcepts: LadderSubconcept[];
}

export interface LadderTier {
  tier: Tier;
  blurb: string;
  subconceptCount: number;
  /** "placed" means placement put the player above this tier. */
  state: "locked" | "current" | "cleared" | "placed";
  /** Players whose rank in this track is in this tier. */
  players: (PlayerIdentity & { rank: Rank })[];
  /** Filled for the current tier only. */
  patterns: LadderPattern[];
}

export interface LadderView {
  track: Track;
  /** Lowest tier first. */
  tiers: LadderTier[];
  promotion: { minutes: number; passPercent: number };
}

/** One frame of the primer's array-and-set visualisation. */
export interface ArraySetFrame {
  /** 1-based line of the code to highlight. */
  line: number;
  caption: string;
  /** Index of the element under the pointer, or null before the loop. */
  pointer: number | null;
  set: number[];
  /** The set value the current check found, if any. */
  hit: number | null;
}

export interface ArraySetViz {
  code: string[];
  arrayLabel: string;
  setLabel: string;
  array: number[];
  frames: ArraySetFrame[];
}

export interface Drill {
  id: string;
  prompt: string;
  kind: "trace" | "predict" | "implement" | "trigger";
  score: { got: number; of: number; unit?: "tests" };
}

export type PartnerNotes =
  { state: "written"; body: string } | { state: "not-reached"; tier: Tier };

export interface LeetCodeProblem {
  number: number;
  title: string;
  url: string;
  difficulty: "easy" | "medium";
}

export interface SubconceptView {
  id: string;
  name: string;
  track: Track;
  tier: Tier;
  pattern: string;
  /** Steps before this one are done and steps after it are locked. */
  current: LoopStep | "mastered";
  primer: {
    /** Plain text; spans between backticks are code. */
    text: string;
    viz: ArraySetViz;
  };
  drills: Drill[];
  notes: { mine: string; partner: PartnerNotes };
  recall: {
    rrUpTo: number;
    passPercent: number;
    /** Current level, 0 to 5, of each subskill. */
    subskills: { title: string; level: number }[];
  };
  leetcode: LeetCodeProblem[];
}

export interface PairView {
  me: PlayerStanding;
  partner: PlayerStanding;
  /** Both players' activity, newest first. */
  activity: ActivityItem[];
  partnerNotes: { subconcept: string; body: string } | null;
}

export interface ProfileView {
  partner: PlayerIdentity;
  /** Epoch milliseconds. */
  pairedAt: number;
  pairCode: string;
  contentVersion: string;
}

export interface PlacementView {
  track: Track;
  /** Tiers probed in order, from the first. */
  tiers: Tier[];
  minutesEach: number;
}

/** What a finished recall match did to the player's rank. */
export interface RecallOutcome {
  track: Track;
  before: TrackRank;
  after: TrackRank;
  rrGained: number;
  passed: boolean;
  /** Easy problems in the LeetCode set the pass unlocked. */
  easyUnlocked: number;
}
