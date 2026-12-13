// Curriculum content types. Every content file is checked against these schemas when it loads,
// so a malformed subconcept fails at startup instead of mid-match.
// This module must stay free of Node and Electron imports: the renderer, the AI host and
// (later) Convex all import it.
import { z } from "zod";

const slug = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "lowercase words joined by hyphens");

export const TrackSchema = z.enum(["dsa", "system-design"]);

export const TierSchema = z.enum([
  "bronze",
  "silver",
  "gold",
  "platinum",
  "diamond",
  "master",
  "challenger",
]);

/** One thing a player must be able to do for a subconcept, graded on its own. */
export const SubskillSchema = z.object({
  id: slug,
  title: z.string().min(1),
  description: z.string().min(1),
  /** What a full-credit answer shows. The examiner and judge see these; the player never does. */
  keyPoints: z.array(z.string().min(1)).min(1),
  /** Wrong ideas worth probing for. */
  misconceptions: z.array(z.string().min(1)),
});

export const RubricSchema = z.object({
  subskills: z
    .array(SubskillSchema)
    .min(1)
    .refine((subskills) => new Set(subskills.map((s) => s.id)).size === subskills.length, {
      message: "subskill ids must be unique",
    }),
});

/** A linked practice problem. Problems are linked, never copied. */
export const ProblemLinkSchema = z.object({
  title: z.string().min(1),
  url: z.url(),
});

export const SubconceptSchema = z.object({
  /** Dotted path of slugs: track, pattern, subconcept. */
  id: z.string().regex(/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/),
  track: TrackSchema,
  tier: TierSchema,
  pattern: z.string().min(1),
  name: z.string().min(1),
  summary: z.string().min(1),
  problems: z.array(ProblemLinkSchema),
  rubric: RubricSchema,
});

/** A player's own notes for one subconcept, in Markdown. */
export const PlayerNotesSchema = z.object({
  subconceptId: z.string().min(1),
  body: z.string().min(1),
});

export type Track = z.infer<typeof TrackSchema>;
export type Tier = z.infer<typeof TierSchema>;
export type Subskill = z.infer<typeof SubskillSchema>;
export type Rubric = z.infer<typeof RubricSchema>;
export type Subconcept = z.infer<typeof SubconceptSchema>;
export type PlayerNotes = z.infer<typeof PlayerNotesSchema>;
