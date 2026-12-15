// Ranked games built from existing content: which items a game is made of, chosen from a seed,
// and the oral defence. Pure (no Electron), so main (src/main/games.ts) builds games with it and
// scripts can check what each tier can hold.
import type { Subconcept, Tier, Track } from "../content/schema";
import {
  CUMULATIVE_BELOW_SHARE,
  GAMES,
  type GameKind,
  type GamePart,
  type GamePartCategory,
  PART_WEIGHTS,
  TIERS,
} from "../shared/ladder";
import { type ContentItem, contentItems } from "./items";
import type { Answer, ItemRef } from "./types";

type ItemCategory = Exclude<GamePartCategory, "defence">;

/**
 * Which part of a game an item can be. DSA: traces and predicts trace, trigger drills name
 * triggers, implement drills and code exercises are coding problems. System design: request and
 * timeline tables trace, trigger drills and multiple choice name triggers, structured questions
 * are the coding part. Written exercises, artefact tables and design questions are not used.
 */
export function categoryOf(item: ContentItem): ItemCategory | null {
  switch (item.kind) {
    case "trace":
    case "predict":
      return "trace";
    case "table":
      return item.drill === "implement" ? null : "trace";
    case "trigger":
    case "multipleChoice":
      return "trigger";
    case "code":
      return "coding";
    case "form":
      return item.ref.section === "structured" ? "coding" : null;
    case "written":
      return null;
  }
}

/** One item a game could use. */
export interface Candidate {
  subconcept: Subconcept;
  item: ContentItem;
  category: ItemCategory;
}

/** Every usable item of the subconcepts. DSA coding prefers exercises over implement drills. */
export function candidates(subconcepts: readonly Subconcept[]): Candidate[] {
  return subconcepts.flatMap((subconcept) =>
    contentItems(subconcept).flatMap((item) => {
      const category = categoryOf(item);
      return category ? [{ subconcept, item, category }] : [];
    }),
  );
}

/** A small seeded generator (mulberry32), so a game's items follow from its seed alone. */
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Picks `n` candidates in seeded order, spreading them over subconcepts and subtiers: each pick
 * is the first one whose subconcept, then subtier, has been used least.
 */
function pick(pool: readonly Candidate[], n: number, next: () => number, used: Candidate[]) {
  const order = pool
    .map((c) => ({ c, r: next() }))
    .sort((a, b) => a.r - b.r)
    .map((x) => x.c);
  const chosen: Candidate[] = [];
  const taken = () => [...used, ...chosen];
  // Fewest picks from the same subconcept first, then from the same subtier.
  const crowding = (c: Candidate) =>
    taken().filter((x) => x.subconcept.id === c.subconcept.id).length * 1000 +
    taken().filter(
      (x) =>
        x.subconcept.tier === c.subconcept.tier && x.subconcept.subtier === c.subconcept.subtier,
    ).length;
  while (chosen.length < n) {
    const left = order.filter((c) => !taken().includes(c));
    const best = left.reduce<Candidate | null>(
      (top, c) => (top === null || crowding(c) < crowding(top) ? c : top),
      null,
    );
    if (!best) break;
    chosen.push(best);
  }
  return chosen;
}

/** A game's parts with their items, or why the content cannot fill it. */
export type Plan =
  { ok: true; parts: GamePart[]; items: (Candidate | null)[] } | { ok: false; why: string };

/**
 * The items of a `kind` game in a track's `tier`, chosen from `seed`. A placement probe draws on
 * the tier alone; promotion and defence games are cumulative, taking CUMULATIVE_BELOW_SHARE of
 * their trace and trigger items from the tiers below. The coding item comes from the tier (from
 * below only when the tier has none), and the oral defence is about it.
 */
export function planGame(
  kind: GameKind,
  track: Track,
  tier: Tier,
  seed: number,
  subconcepts: readonly Subconcept[],
): Plan {
  const rules = GAMES[kind];
  const level = TIERS.indexOf(tier);
  const all = candidates(
    subconcepts.filter(
      (s) =>
        s.track === track &&
        (kind === "placement" ? s.tier === tier : TIERS.indexOf(s.tier) <= level),
    ),
  );
  const inTier = all.filter((c) => c.subconcept.tier === tier);
  const below =
    kind === "placement" ? [] : all.filter((c) => TIERS.indexOf(c.subconcept.tier) < level);
  const next = random(seed);
  const used: Candidate[] = [];
  const take = (category: ItemCategory, n: number, share: number): Candidate[] => {
    const here = inTier.filter((c) => c.category === category);
    const under = below.filter((c) => c.category === category);
    const wantBelow = Math.min(under.length, Math.round(n * share));
    const fromBelow = pick(under, wantBelow, next, used);
    used.push(...fromBelow);
    const fromTier = pick(here, n - fromBelow.length, next, used);
    used.push(...fromTier);
    const more = pick(under, n - fromBelow.length - fromTier.length, next, used);
    used.push(...more);
    return [...fromTier, ...fromBelow, ...more];
  };
  const traces = take("trace", rules.trace, CUMULATIVE_BELOW_SHARE);
  const triggers = take("trigger", rules.trigger, CUMULATIVE_BELOW_SHARE);
  const codingPool = (pool: readonly Candidate[]) => {
    const coding = pool.filter((c) => c.category === "coding");
    const exercises = coding.filter((c) => c.item.ref.section === "exercises");
    return exercises.length > 0 ? exercises : coding;
  };
  const coding = pick(
    codingPool(inTier).length > 0 ? codingPool(inTier) : codingPool(below),
    rules.coding,
    next,
    used,
  );
  const missing = [
    traces.length < rules.trace ? `${rules.trace - traces.length} trace` : null,
    triggers.length < rules.trigger ? `${rules.trigger - triggers.length} trigger` : null,
    coding.length < rules.coding ? `${rules.coding - coding.length} coding` : null,
  ].filter((x) => x !== null);
  if (missing.length > 0) {
    return { ok: false, why: `Not enough content for this game: ${missing.join(", ")} short` };
  }
  const items: (Candidate | null)[] = [...traces, ...triggers, ...coding];
  const weight = (category: GamePartCategory, n: number) => PART_WEIGHTS[category] / n;
  const parts: GamePart[] = items.flatMap((c) =>
    c
      ? [
          {
            category: c.category,
            subconceptId: c.subconcept.id,
            section: c.item.ref.section,
            itemId: c.item.ref.id,
            weight: weight(c.category, items.filter((x) => x?.category === c.category).length),
          },
        ]
      : [],
  );
  if (rules.defence && coding.length > 0) {
    parts.push({ category: "defence", of: parts.length - 1, weight: PART_WEIGHTS.defence });
    items.push(null);
  }
  return { ok: true, parts, items };
}

/** The subskill ids an item is graded on, from its content entry. */
function itemSubskills(s: Subconcept, ref: ItemRef): string[] {
  if (s.track === "dsa") {
    const found =
      ref.section === "drills"
        ? s.drills.find((d) => d.id === ref.id)
        : s.exercises.find((e) => e.id === ref.id);
    return found?.subskills ?? [];
  }
  const structured = s.questions.structured.find((x) => x.id === ref.id);
  const form = s.questions.forms.find((f) => f.id === structured?.form);
  return form?.fields.flatMap((f) => f.subskills) ?? [];
}

/** The program or fields of a coding answer, as the judge reads it. */
function answerText(answer: Answer | null): string {
  if (!answer) return "(no answer)";
  if (answer.kind === "code") {
    return typeof answer.program === "string"
      ? answer.program
      : answer.program.map((f) => `# ${f.path}\n${f.code}`).join("\n\n");
  }
  if (answer.kind === "form") {
    return Object.entries(answer.fields)
      .map(([id, text]) => `${id}:\n${text}`)
      .join("\n\n");
  }
  return JSON.stringify(answer);
}

/**
 * The oral defence of a coding part, as a written item: the subconcept's defence questions, one
 * point each, answered about the player's own solution. With the coding answer (for the judge),
 * the prompt also carries the item, the player's answer to it, and what a level 4 answer on the
 * subskills the item tests sounds like, as context for marking.
 */
export function defenceItem(
  coding: Candidate,
  codingPart: number,
  codingAnswer?: Answer | null,
): ContentItem {
  const s = coding.subconcept;
  const ids = new Set(itemSubskills(s, coding.item.ref));
  const subskills = s.rubric.subskills.filter((x) => ids.size === 0 || ids.has(x.id));
  const questions = s.defence.slice(0, 3);
  const asks = [
    `Defend your answer to part ${codingPart + 1} as you would to an interviewer, in writing.`,
    ...questions,
  ];
  return {
    ref: { section: "exercises", id: "oral-defence" },
    title: "Oral defence",
    prompt:
      codingAnswer === undefined
        ? asks
        : [
            `The coding item: ${coding.item.prompt.join(" ")}`,
            `The player's answer to it:\n${answerText(codingAnswer)}`,
            ...asks,
            "For context only, what level 4 sounds like on the subskills this item tests:",
            ...subskills.map((x) => `- ${x.statement} ${x.level4}`),
          ],
    kind: "written",
    looksFor: questions.map(
      (q) => `A correct answer to ${q}, specific to the player's own solution.`,
    ),
  };
}

/** "Trace 2", "Triggers 1", "Problem", "Oral defence": a part's title, with no label. */
export function partTitle(parts: readonly GamePart[], index: number): string {
  const part = parts[index];
  if (!part) return "";
  const names: Record<GamePartCategory, string> = {
    trace: "Trace",
    trigger: "Triggers",
    coding: "Problem",
    defence: "Oral defence",
  };
  const same = parts.filter((p) => p.category === part.category);
  if (same.length === 1) return names[part.category];
  return `${names[part.category]} ${same.indexOf(part) + 1}`;
}
