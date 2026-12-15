// Sample data for what is not built yet: lessons read, recall matches passed and notes nudges (in
// memory), the subconcepts placed as mastered, RR for rows with no rule yet, subskill levels and
// the content version. Due work, placement and the ladder's placed tiers come from main. There is no sample partner. Ranks, RR and the player's activity come from the ladder snapshot main derives
// (src/main/ladder.ts); drills, exercises and questions are complete when the drill engine's
// attempt log says so (SubconceptCompletion). data/index.ts is the only importer.
import { CURRICULUM_MAP } from "../../../content/map";
import type { ItemRef, SubconceptCompletion } from "../../../shared/ipc";
import {
  DRILL_RR,
  GAMES,
  MASTERY_RR,
  PASS_PERCENT,
  PRACTICE_RR,
  RECALL_RR,
  REIMPLEMENT_RR,
  TIERS,
} from "../../../shared/ladder";
import {
  type ItemContent,
  type LadderTier,
  type LadderView,
  type LoopStep,
  type NextStep,
  type PlayerStanding,
  SECTION_IDS,
  type SectionId,
  type SubconceptPage,
  type SubconceptProgress,
  type SubconceptView,
  type Tier,
  type Track,
} from "../../../shared/view-models";

export const HASH_TRACKING_ID = "dsa.arrays.hash-tracking";

/**
 * The most RR each kind of row pays (src/shared/ladder.ts). LeetCode problems have no rule yet and
 * show a placeholder; a review row shows what a next-day reimplementation pays (a spaced review
 * pays nothing and costs REVIEW_FAIL_RR on a fail).
 */
const ITEM_RR: Record<ItemContent["kind"], number> = {
  lesson: 0,
  visual: 0,
  reading: 0,
  drill: DRILL_RR,
  match: RECALL_RR + MASTERY_RR,
  problem: 4,
  exercise: PRACTICE_RR,
  question: PRACTICE_RR,
  review: REIMPLEMENT_RR,
};

/**
 * What a player has finished in one subconcept: whole sections, and single rows by key. Drill,
 * exercise and question rows ignore it: their completion comes from the attempt log.
 */
interface SampleProgress {
  sections: readonly SectionId[];
  items: readonly string[];
}

/**
 * Subconcepts the local player has mastered: their sections count as finished, except drills,
 * exercises and questions, which only the attempt log finishes. The rest are new unless they
 * have progress.
 */
const MASTERED_IDS = [
  "dsa.efficiency.big-o-from-code-structure",
  "dsa.searching-and-sorting.binary-search-basics",
  "dsa.searching-and-sorting.elementary-sorting",
  "system-design.networking-fundamentals.request-lifecycle",
];

/** The parts of sample data that the player's actions change. */
export interface SampleState {
  progress: Record<string, SampleProgress>;
  /** The section each subconcept's notes nudge is for, until the player acts on it. */
  nudges: Record<string, SectionId>;
}

export const initialState: SampleState = {
  // Hash Tracking has its lessons read, and its drills are next.
  progress: {
    ...Object.fromEntries(MASTERED_IDS.map((id) => [id, { sections: SECTION_IDS, items: [] }])),
    [HASH_TRACKING_ID]: { sections: ["learn"], items: [] },
  },
  nudges: {},
};

/** The next step of Hash Tracking, the subconcept in progress. */
export function nextStep(state: SampleState, pages: Pages): NextStep | null {
  const step = currentStep(state, HASH_TRACKING_ID, pages);
  if (step === "mastered") return null;
  return {
    subconceptId: HASH_TRACKING_ID,
    subconcept: "Hash Tracking",
    pattern: "Arrays",
    step,
    rrUpTo: step === "recall" ? RECALL_RR + MASTERY_RR : 12,
  };
}

/** The loop step each section stands for on the ladder and Today. */
const SECTION_STEP: Record<SectionId, LoopStep> = {
  learn: "primer",
  drills: "drills",
  recall: "recall",
  practice: "leetcode",
  review: "reimplement",
};

/**
 * Served pages and attempt-log completion by subconcept id, as far as they have loaded. A page is
 * null when the subconcept has no content file.
 */
export interface Pages {
  pages: Readonly<Record<string, SubconceptPage | null>>;
  completions: Readonly<Record<string, SubconceptCompletion>>;
}

const refKey = (ref: ItemRef) => `${ref.section}/${ref.id}`;

/**
 * The page's sections with the player's progress, locks and notes nudge. A drill, exercise or
 * question row is done when the attempt log has an attempt with every part right; every other
 * row is done by sample progress. A section is done when all its rows are, and a section opens
 * when the one before it is done, or once it is done itself.
 */
function sectionsOf(
  state: SampleState,
  page: SubconceptPage,
  completion: SubconceptCompletion | undefined,
): SubconceptView["sections"] {
  const progress = state.progress[page.id] ?? { sections: [], items: [] };
  const logged = new Map(completion?.items.map((item) => [refKey(item.ref), item]));
  const practiceTitle = page.sections.find((section) => section.id === "practice")?.title ?? "";
  const after =
    practiceTitle === "Question set" || practiceTitle === "Exercises"
      ? `the ${practiceTitle.toLowerCase()}`
      : practiceTitle;
  const opens: Record<SectionId, { needs: SectionId; text: string } | null> = {
    learn: null,
    drills: null,
    recall: { needs: "drills", text: "opens when drills are done" },
    practice: { needs: "recall", text: "opens after the recall match" },
    review: { needs: "practice", text: `opens after ${after}` },
  };
  const withProgress = page.sections.map((section) => ({
    ...section,
    items: section.items.map((item) => {
      const rr = ITEM_RR[item.kind];
      if (item.kind === "drill" || item.kind === "exercise" || item.kind === "question") {
        const log = logged.get(refKey(item.ref));
        return {
          ...item,
          rr,
          done: log?.completed ?? false,
          score: log && log.attempts > 0 ? `${Math.round(log.best * 100)}%` : null,
        };
      }
      const done = progress.sections.includes(section.id) || progress.items.includes(item.key);
      return { ...item, rr, done, score: null };
    }),
  }));
  const done = new Set(
    withProgress.filter((s) => s.items.every((item) => item.done)).map((s) => s.id),
  );
  return withProgress.map((section) => {
    const gate = opens[section.id];
    return {
      ...section,
      locked: gate && !done.has(gate.needs) && !done.has(section.id) ? gate.text : null,
      notesNudge: done.has(section.id) && state.nudges[page.id] === section.id,
    };
  });
}

/** The sections of a subconcept that are done, or null before its page has loaded. */
export function finishedSections(
  state: SampleState,
  id: string,
  pages: Pages,
): Set<SectionId> | null {
  const page = pages.pages[id];
  if (!page) return null;
  const sections = sectionsOf(state, page, pages.completions[id]);
  return new Set(sections.filter((s) => s.items.every((item) => item.done)).map((s) => s.id));
}

/** Non-mastered subconcepts with progress; mastered ones need neither page nor completion. */
export function inProgressIds(state: SampleState): string[] {
  return Object.entries(state.progress)
    .filter(([, progress]) => !SECTION_IDS.every((section) => progress.sections.includes(section)))
    .map(([id]) => id);
}

/**
 * The step a subconcept is on: the loop step of its first unfinished section. When its page has
 * not loaded yet (for example on the Ladder), attempt-log completion still decides the drill and
 * practice sections.
 */
export function currentStep(state: SampleState, id: string, pages: Pages): LoopStep | "mastered" {
  const progress = state.progress[id];
  if (!progress) return "primer";
  if (SECTION_IDS.every((section) => progress.sections.includes(section))) return "mastered";
  const page = pages.pages[id];
  if (page) {
    const open = sectionsOf(state, page, pages.completions[id]).find((section) =>
      section.items.some((item) => !item.done),
    )?.id;
    return open ? SECTION_STEP[open] : "mastered";
  }
  const completion = pages.completions[id];
  const open = SECTION_IDS.find((section) => {
    if (section === "drills" && completion) {
      return !completion.items
        .filter((item) => item.ref.section === "drills")
        .every((item) => item.completed);
    }
    if (section === "practice" && completion) {
      const practiceItems = completion.items.filter((item) => item.ref.section !== "drills");
      if (practiceItems.length > 0 && !practiceItems.every((item) => item.completed)) return true;
    }
    return !progress.sections.includes(section);
  });
  return open ? SECTION_STEP[open] : "mastered";
}

function progressOf(state: SampleState, id: string, pages: Pages): SubconceptProgress {
  const progress = state.progress[id];
  if (!progress || (progress.sections.length === 0 && progress.items.length === 0)) {
    return { state: "new" };
  }
  const step = currentStep(state, id, pages);
  return step === "mastered" ? { state: "mastered" } : { state: "in-progress", step };
}

const TIER_BLURBS: Record<Track, Partial<Record<Tier, string>>> = {
  dsa: {
    bronze: "Python syntax, simple tracing",
    silver: "OOP, tracing across classes",
    gold: "Beginner algorithms, linked lists, tracing across files",
    platinum: "Recursion, trees, harder easies",
    diamond: "Simple mediums",
    master: "Most mediums",
    challenger: "Hards, and anything at speed",
  },
  "system-design": {
    gold: "REST APIs, threads vs processes",
    platinum: "Concurrency, multithreading, load balancing",
    diamond: "Building blocks combined into small designs",
    master: "Full standard design questions",
    challenger: "Senior-level design",
  },
};

/** The ladder of a track. Tiers below the current one and below `placedTier` were placed over. */
export function ladder(
  state: SampleState,
  pages: Pages,
  me: PlayerStanding,
  partner: PlayerStanding | null,
  track: Track,
  placedTier: Tier,
): LadderView {
  const map = CURRICULUM_MAP[track];
  const own = me.tracks[track];
  const currentTier: Tier | null = own.state === "ranked" ? own.rank.tier : null;
  const currentIndex = map.findIndex((t) => t.tier === currentTier);
  const tiers = map.map(({ tier, patterns }, i): LadderTier => {
    const players = (partner ? [me, partner] : [me]).flatMap((player) => {
      const standing = player.tracks[track];
      return standing.state === "ranked" && standing.rank.tier === tier
        ? [{ name: player.name, character: player.character, rank: standing.rank }]
        : [];
    });
    return {
      tier,
      blurb: TIER_BLURBS[track][tier] ?? "",
      subconceptCount: patterns.reduce((n, pattern) => n + pattern.subconcepts.length, 0),
      state:
        i === currentIndex
          ? "current"
          : i > currentIndex
            ? "locked"
            : TIERS.indexOf(tier) < TIERS.indexOf(placedTier)
              ? "placed"
              : "cleared",
      players,
      patterns:
        i <= currentIndex
          ? patterns.map((pattern) => ({
              name: pattern.name,
              subconcepts: pattern.subconcepts.map(({ id, name }) => ({
                id,
                name,
                progress: progressOf(state, id, pages),
              })),
            }))
          : [],
    };
  });
  return {
    track,
    tiers,
    promotion: { minutes: GAMES.promotion.minutes, passPercent: PASS_PERCENT },
  };
}

/** Sample subskill levels by subskill id. Unlisted subskills are at 4 once mastered, else 0. */
const SAMPLE_LEVELS: Record<string, number> = {
  trigger: 3,
  "membership-cost": 2,
  "check-before-add": 3,
  "two-collections": 2,
  alternatives: 1,
  "set-limits": 1,
};

/** The subconcept page: rows from main, completion from the attempt log and sample data. */
export function subconceptView(
  state: SampleState,
  page: SubconceptPage,
  pages: Pages,
): SubconceptView {
  const mastered = currentStep(state, page.id, pages) === "mastered";
  const { sections: _rows, subskills, easyProblems: _easy, ...place } = page;
  return {
    ...place,
    sections: sectionsOf(state, page, pages.completions[page.id]),
    subskills: subskills.map((subskill) => ({
      title: subskill.title,
      level: mastered ? 4 : page.id === HASH_TRACKING_ID ? (SAMPLE_LEVELS[subskill.id] ?? 0) : 0,
    })),
  };
}

/**
 * Nudges the player to update their notes for the last section that `before` did not have done
 * and the state now does. Called after anything that can finish a section.
 */
export function nudgeFinished(
  state: SampleState,
  id: string,
  before: Set<SectionId> | null,
  pages: Pages,
): SampleState {
  const now = finishedSections(state, id, pages);
  if (!before || !now) return state;
  const finished = SECTION_IDS.filter((section) => now.has(section) && !before.has(section)).at(-1);
  return finished ? { ...state, nudges: { ...state.nudges, [id]: finished } } : state;
}

/** Marks a Learn row read. Finishing Learn this way nudges the player to update their notes. */
export function markRead(state: SampleState, id: string, key: string, pages: Pages): SampleState {
  const progress = state.progress[id] ?? { sections: [], items: [] };
  if (progress.items.includes(key)) return state;
  const next: SampleState = {
    ...state,
    progress: { ...state.progress, [id]: { ...progress, items: [...progress.items, key] } },
  };
  return nudgeFinished(next, id, finishedSections(state, id, pages), pages);
}

/** Drops a subconcept's notes nudge, once the player has written notes or put it off. */
export function dismissNudge(state: SampleState, id: string): SampleState {
  const { [id]: _dropped, ...nudges } = state.nudges;
  return { ...state, nudges };
}

export const contentVersion = "2026.12.1";

/**
 * Opens the subconcept's LeetCode set or question set after a passed recall match, and nudges the
 * player to update their notes.
 */
export function passRecall(state: SampleState, id: string): SampleState {
  const progress = state.progress[id] ?? { sections: [], items: [] };
  if (progress.sections.includes("recall")) return state;
  return {
    ...state,
    progress: {
      ...state.progress,
      [id]: { ...progress, sections: [...progress.sections, "recall"] },
    },
    nudges: { ...state.nudges, [id]: "recall" },
  };
}
