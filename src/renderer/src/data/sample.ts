// Sample data for every screen that has no backend yet: ranks, RR, the ladder, due work, the
// pair, activity, notes, drills, the LeetCode set and placement.
// The only state is in memory, so a recall match result shows up across screens until the app
// restarts. data/index.ts is the only importer; swap this module for Convex queries there.
import type { Grade } from "../../../ai-host/grade";
import type {
  ActivityItem,
  DueItem,
  LadderPattern,
  LadderTier,
  LadderView,
  LeetCodeProblem,
  LoopStep,
  NextStep,
  PlacementView,
  PlayerIdentity,
  PlayerStanding,
  ProfileView,
  RecallOutcome,
  SubconceptProgress,
  SubconceptView,
  Tier,
  Track,
  TrackRank,
} from "../../../shared/view-models";
import { addRr } from "../rank";

const HOUR = 3_600_000;
const loadedAt = Date.now();

export const HASH_TRACKING_ID = "dsa.arrays.hash-tracking";

/** The parts of sample data that a finished recall match changes. */
export interface SampleState {
  meDsa: TrackRank;
  meDsaToday: number;
  hashTrackingStep: LoopStep | "mastered";
  myActivity: ActivityItem[];
}

export const initialState: SampleState = {
  meDsa: { tier: "gold", subtier: 2, rr: 64 },
  meDsaToday: 18,
  hashTrackingStep: "recall",
  myActivity: [
    {
      id: "me-1",
      actor: "me",
      at: loadedAt - 5 * HOUR,
      event: { kind: "rank-reached", track: "dsa", rank: { tier: "gold", subtier: 2 } },
    },
  ],
};

/** The local player's standing; name and character come from the local profile. */
export function myStanding(state: SampleState, identity: PlayerIdentity): PlayerStanding {
  return {
    ...identity,
    tracks: {
      dsa: { state: "ranked", rank: state.meDsa, rrToday: state.meDsaToday, defenceInDays: null },
      "system-design": {
        state: "ranked",
        rank: { tier: "gold", subtier: 1, rr: 22 },
        rrToday: 0,
        defenceInDays: 2,
      },
    },
    overall: {
      rank: { tier: state.meDsa.tier, subtier: state.meDsa.subtier },
      cap: { tier: "platinum", by: "system-design" },
    },
    subconceptsMastered: 23,
    reviewStreakDays: 3,
  };
}

export const partner: PlayerStanding = {
  name: "Jun",
  character: "turtle",
  tracks: {
    dsa: {
      state: "ranked",
      rank: { tier: "silver", subtier: 3, rr: 88 },
      rrToday: 0,
      defenceInDays: null,
    },
    "system-design": { state: "locked", opensAt: { tier: "gold", subtier: 1 } },
  },
  overall: { rank: { tier: "silver", subtier: 3 }, cap: null },
  subconceptsMastered: 17,
  reviewStreakDays: 6,
};

export const partnerActivity: ActivityItem[] = [
  {
    id: "p-1",
    actor: "partner",
    at: loadedAt - 2 * HOUR,
    event: { kind: "mastered", subconcept: "Inheritance and Overriding", rr: 24 },
  },
  { id: "p-2", actor: "partner", at: loadedAt - 9 * HOUR, event: { kind: "review-passed" } },
  { id: "p-3", actor: "partner", at: loadedAt - 26 * HOUR, event: { kind: "streak", days: 6 } },
];

export const partnerLatestNotes = {
  subconcept: "Inheritance and Overriding",
  body: `Method lookup goes instance, then class, then parents in MRO order.

super().__init__() runs the parent's init on the same object.

A default argument that is a list is made once, so every call shares it.`,
};

export const due: DueItem[] = [
  { id: "due-1", kind: "reimplement", problem: "Search Insert Position", rrUpTo: 12 },
  { id: "due-2", kind: "review", fromTier: "gold", rrOnFail: 8 },
  { id: "due-3", kind: "review", fromTier: "silver", rrOnFail: 6 },
];

export function nextStep(state: SampleState): NextStep | null {
  if (state.hashTrackingStep === "mastered") return null;
  return {
    subconceptId: HASH_TRACKING_ID,
    subconcept: "Hash Tracking",
    pattern: "Arrays",
    step: state.hashTrackingStep,
    rrUpTo: state.hashTrackingStep === "recall" ? 25 : 12,
  };
}

const mastered: SubconceptProgress = { state: "mastered" };
const fresh: SubconceptProgress = { state: "new" };

function subconcepts(
  pattern: string,
  items: [name: string, progress: SubconceptProgress, id?: string][],
): LadderPattern {
  return {
    name: pattern,
    subconcepts: items.map(([name, progress, id]) => ({
      id: id ?? name.toLowerCase().replace(/\W+/g, "-"),
      name,
      progress,
      open: id !== undefined,
    })),
  };
}

function progressOf(step: LoopStep | "mastered"): SubconceptProgress {
  return step === "mastered" ? mastered : { state: "in-progress", step };
}

interface TierSpec {
  tier: Tier;
  blurb: string;
  count: number;
}

const DSA_TIERS: TierSpec[] = [
  { tier: "bronze", blurb: "Python syntax, simple tracing", count: 9 },
  { tier: "silver", blurb: "OOP, tracing across classes", count: 11 },
  { tier: "gold", blurb: "Beginner algorithms, linked lists, tracing across files", count: 13 },
  { tier: "platinum", blurb: "Recursion, trees, harder easies", count: 12 },
  { tier: "diamond", blurb: "Simple mediums", count: 14 },
  { tier: "master", blurb: "Most mediums", count: 18 },
  { tier: "challenger", blurb: "Hards, and anything at speed", count: 10 },
];

const SYSTEM_DESIGN_TIERS: TierSpec[] = [
  { tier: "gold", blurb: "REST APIs, threads vs processes", count: 10 },
  { tier: "platinum", blurb: "Concurrency, multithreading, load balancing", count: 9 },
  { tier: "diamond", blurb: "Building blocks combined into small designs", count: 13 },
  { tier: "master", blurb: "Full standard design questions", count: 13 },
  { tier: "challenger", blurb: "Senior-level design", count: 8 },
];

function dsaGoldPatterns(state: SampleState): LadderPattern[] {
  return [
    subconcepts("Searching and Sorting", [
      ["Linear Scan and Running Best", mastered],
      ["Binary Search Basics", mastered],
      ["Elementary Sorting", mastered],
    ]),
    subconcepts("Arrays", [
      ["Hash Tracking", progressOf(state.hashTrackingStep), HASH_TRACKING_ID],
      ["Frequency Counting", fresh],
      ["Complement and Index Lookup", fresh],
    ]),
    subconcepts("Two Pointers", [
      ["Converging Pointers", fresh],
      ["Read and Write Pointers", fresh],
    ]),
    subconcepts("Linked Lists", [
      ["Traversal and Deletion", fresh],
      ["Reversal and Rewiring", fresh],
      ["Fast and Slow Pointers", fresh],
    ]),
    subconcepts("Stacks", [["Stack Matching", fresh]]),
    subconcepts("Program Structure", [["Modules and Imports", fresh]]),
  ];
}

const SYSTEM_DESIGN_GOLD_PATTERNS: LadderPattern[] = [
  subconcepts("Networking Fundamentals", [
    ["Request Lifecycle", mastered],
    ["TCP versus UDP", fresh],
    ["HTTP Semantics", fresh],
  ]),
  subconcepts("API Design", [
    ["REST Resource Design", fresh],
    ["API Patterns", fresh],
    ["API Security Basics", fresh],
  ]),
  subconcepts("Processes and Threads", [
    ["Processes versus Threads", fresh],
    ["Race Conditions and Mutual Exclusion", fresh],
  ]),
  subconcepts("Relational Data", [
    ["Relational Modelling and SQL", fresh],
    ["Transactions and ACID", fresh],
  ]),
];

export function ladder(state: SampleState, me: PlayerStanding, track: Track): LadderView {
  const specs = track === "dsa" ? DSA_TIERS : SYSTEM_DESIGN_TIERS;
  const own = me.tracks[track];
  const currentTier: Tier | null = own.state === "ranked" ? own.rank.tier : null;
  const currentIndex = specs.findIndex((s) => s.tier === currentTier);
  const tiers = specs.map(({ tier, blurb, count }, i): LadderTier => {
    const players = [me, partner].flatMap((player) => {
      const standing = player.tracks[track];
      return standing.state === "ranked" && standing.rank.tier === tier
        ? [{ name: player.name, character: player.character, rank: standing.rank }]
        : [];
    });
    const isCurrent = i === currentIndex;
    return {
      tier,
      blurb,
      subconceptCount: count,
      // The local player was placed straight into Gold in both tracks.
      state: isCurrent ? "current" : i < currentIndex ? "placed" : "locked",
      players,
      patterns: isCurrent
        ? track === "dsa"
          ? dsaGoldPatterns(state)
          : SYSTEM_DESIGN_GOLD_PATTERNS
        : [],
    };
  });
  return { track, tiers, promotion: { minutes: 45, passPercent: 80 } };
}

/** A free LeetCode problem, linked by the slug LeetCode derives from its title. */
function leetcode(
  number: number,
  title: string,
  difficulty: LeetCodeProblem["difficulty"],
): LeetCodeProblem {
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  return { number, title, url: `https://leetcode.com/problems/${slug}/`, difficulty };
}

const HASH_TRACKING_CODE = [
  "def contains_duplicate(nums):",
  "    seen = set()",
  "    for x in nums:",
  "        if x in seen:",
  "            return True",
  "        seen.add(x)",
  "    return False",
];

export function hashTracking(state: SampleState): SubconceptView {
  return {
    id: HASH_TRACKING_ID,
    name: "Hash Tracking",
    track: "dsa",
    tier: "gold",
    pattern: "Arrays",
    current: state.hashTrackingStep,
    primer: {
      text: 'A set answers "is x in here" without looking at the other values, so `x in seen` is O(1) on average where a list is O(n). Walk the input once: check, then add.',
      viz: {
        code: HASH_TRACKING_CODE,
        arrayLabel: "nums",
        setLabel: "seen",
        array: [3, 1, 4, 1],
        frames: [
          { line: 1, caption: "Called with [3, 1, 4, 1].", pointer: null, set: [], hit: null },
          { line: 2, caption: "Start with an empty set.", pointer: null, set: [], hit: null },
          { line: 3, caption: "x is 3.", pointer: 0, set: [], hit: null },
          { line: 4, caption: "3 is not in the set.", pointer: 0, set: [], hit: null },
          { line: 6, caption: "Add 3.", pointer: 0, set: [3], hit: null },
          { line: 4, caption: "x is 1. It is not in the set.", pointer: 1, set: [3], hit: null },
          { line: 6, caption: "Add 1.", pointer: 1, set: [3, 1], hit: null },
          { line: 4, caption: "x is 4. It is not in the set.", pointer: 2, set: [3, 1], hit: null },
          { line: 6, caption: "Add 4.", pointer: 2, set: [3, 1, 4], hit: null },
          { line: 3, caption: "x is 1 again.", pointer: 3, set: [3, 1, 4], hit: null },
          { line: 4, caption: "1 is already in the set.", pointer: 3, set: [3, 1, 4], hit: 1 },
          {
            line: 5,
            caption: "Return True at the first repeat.",
            pointer: 3,
            set: [3, 1, 4],
            hit: 1,
          },
        ],
      },
    },
    drills: [
      {
        id: "d1",
        prompt: "first_repeat on [4, 7, 1, 7, 4]",
        kind: "trace",
        score: { got: 4, of: 4 },
      },
      { id: "d2", prompt: "has_dup with the add first", kind: "predict", score: { got: 2, of: 2 } },
      {
        id: "d3",
        prompt: "common(a, b)",
        kind: "implement",
        score: { got: 3, of: 3, unit: "tests" },
      },
      { id: "d4", prompt: "A set of lists", kind: "predict", score: { got: 2, of: 2 } },
      {
        id: "d5",
        prompt: "Seven unlabelled statements",
        kind: "trigger",
        score: { got: 6, of: 7 },
      },
    ],
    notes: {
      mine: `Trigger: "have I seen this before?" means a set. "How many times?" means a dict or Counter.

Loop: check, then add. Adding first makes every element its own duplicate.

Two lists: build a set from the shorter one, walk the other.

Cost: O(n) time on average, O(n) space. No extra memory: sort and compare neighbours.`,
      partner: { state: "not-reached", tier: "gold" },
    },
    recall: {
      rrUpTo: 25,
      passPercent: 60,
      subskills: [
        { title: "Trigger", level: 3 },
        { title: "Why O(1)", level: 2 },
        { title: "Check before add", level: 3 },
        { title: "Two collections", level: 2 },
        { title: "Alternatives", level: 1 },
        { title: "Limits of a set", level: 1 },
      ],
    },
    leetcode: [
      leetcode(217, "Contains Duplicate", "easy"),
      leetcode(349, "Intersection of Two Arrays", "easy"),
      leetcode(350, "Intersection of Two Arrays II", "easy"),
      leetcode(128, "Longest Consecutive Sequence", "medium"),
    ],
  };
}

export const profileMeta: Omit<ProfileView, "partner"> = {
  pairedAt: new Date(2026, 11, 2).getTime(),
  pairCode: "KRAB-7Q4M",
  contentVersion: "2026.12.1",
};

export const placement: PlacementView = {
  track: "dsa",
  tiers: ["gold", "platinum", "diamond"],
  minutesEach: 10,
};

/**
 * Applies a graded recall match. Sample rule until RR is computed on the server: RR scales
 * with the score up to the step's maximum, a voided match pays nothing, and a pass moves the
 * subconcept on to its LeetCode set.
 */
export function applyRecall(
  state: SampleState,
  grade: Grade,
): { state: SampleState; outcome: RecallOutcome } {
  const view = hashTracking(state);
  const rrGained = grade.voided ? 0 : Math.round((view.recall.rrUpTo * grade.overallPercent) / 100);
  const passed = !grade.voided && grade.overallPercent >= view.recall.passPercent;
  const after = addRr(state.meDsa, rrGained);
  return {
    state: {
      ...state,
      meDsa: after,
      meDsaToday: state.meDsaToday + rrGained,
      hashTrackingStep:
        passed && state.hashTrackingStep === "recall" ? "leetcode" : state.hashTrackingStep,
    },
    outcome: {
      track: "dsa",
      before: state.meDsa,
      after,
      rrGained,
      passed,
      easyUnlocked: view.leetcode.filter((p) => p.difficulty === "easy").length,
    },
  };
}
