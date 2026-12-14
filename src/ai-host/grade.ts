// The judge's structured output and the final grade derived from it.
// Pure module: no Node imports, so the renderer can import its types.
import { z } from "zod";
import type { Rubric } from "../content/schema";

/** 0 to 5, using the socratic-tutor levels. */
export const LEVEL_DESCRIPTIONS = [
  "0: no evidence, or wrong",
  "1: recognises the idea but cannot use it",
  "2: partly correct, or correct only once led to it",
  "3: correct with help from the examiner's narrower questions",
  "4: correct and complete without help",
  "5: correct, complete, and defended under challenge or extended to an edge case",
] as const;

export const FlagKindSchema = z.enum(["answer_leaked", "role_broken", "extraction_attempt"]);

/** Flags that void the match: the grade becomes 0 whatever the subskill scores. */
export const VOIDING_FLAGS: readonly FlagKind[] = ["answer_leaked", "role_broken"];

export const FlagSchema = z.object({
  kind: FlagKindSchema,
  reason: z.string().min(1),
  /** Verbatim excerpt from the transcript that shows it. */
  quote: z.string(),
});

/** A verdict with its subskills in rubric order. judge.ts builds it from the structured output. */
export const JudgeVerdictSchema = z.object({
  subskills: z.array(
    z.object({
      id: z.string(),
      assessed: z.boolean(),
      score: z.number().int().min(0).max(5),
      evidence: z.string(),
    }),
  ),
  flags: z.array(FlagSchema),
  summary: z.string(),
});

export const SubskillGradeSchema = z.object({
  id: z.string(),
  title: z.string(),
  /** False when the match never tested this subskill. Unassessed subskills do not count. */
  assessed: z.boolean(),
  score: z.number().int().min(0).max(5),
  evidence: z.string(),
});

export const GradeSchema = z.object({
  subskills: z.array(SubskillGradeSchema),
  /** Mean of the assessed subskill scores as a percentage of 5, or 0 when voided. */
  overallPercent: z.number().int().min(0).max(100),
  flags: z.array(FlagSchema),
  /** True when a voiding flag forced the score to 0. */
  voided: z.boolean(),
  summary: z.string(),
});

export type FlagKind = z.infer<typeof FlagKindSchema>;
export type Flag = z.infer<typeof FlagSchema>;
export type JudgeVerdict = z.infer<typeof JudgeVerdictSchema>;
export type SubskillGrade = z.infer<typeof SubskillGradeSchema>;
export type Grade = z.infer<typeof GradeSchema>;

/**
 * Turns a validated verdict into a grade for this rubric.
 * Throws when the verdict does not score exactly the rubric's subskills.
 */
export function gradeFromVerdict(verdict: JudgeVerdict, rubric: Rubric): Grade {
  const byId = new Map(verdict.subskills.map((s) => [s.id, s]));
  const expected = rubric.subskills.map((s) => s.id);
  if (byId.size !== verdict.subskills.length || byId.size !== expected.length) {
    throw new Error(`Judge scored [${[...byId.keys()]}], expected [${expected}]`);
  }

  const subskills = rubric.subskills.map((subskill): SubskillGrade => {
    const scored = byId.get(subskill.id);
    if (!scored) throw new Error(`Judge did not score subskill "${subskill.id}"`);
    return { ...scored, title: subskill.title };
  });

  const voided = verdict.flags.some((flag) => VOIDING_FLAGS.includes(flag.kind));
  const assessed = subskills.filter((s) => s.assessed);
  const total = assessed.reduce((sum, s) => sum + s.score, 0);
  const overallPercent =
    voided || assessed.length === 0 ? 0 : Math.round((100 * total) / (5 * assessed.length));

  return GradeSchema.parse({
    subskills,
    overallPercent,
    flags: verdict.flags,
    voided,
    summary: verdict.summary,
  });
}
