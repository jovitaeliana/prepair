/// <reference types="vite/client" />
// Every subconcept content file, found by Vite when main and the renderer are built, so adding a
// content file needs no edit here. Files are parsed with the schema the first time they are
// asked for; `bun run content:check` has already checked them.
import { z } from "zod";
import { type Subconcept, SubconceptSchema } from "../content/schema";

const files = import.meta.glob<unknown>("../content/subconcepts/**/*.ts", {
  eager: true,
  import: "default",
});

const WithId = z.object({ id: z.string() });
const raw = new Map<string, unknown>();
for (const content of Object.values(files)) {
  const found = WithId.safeParse(content);
  if (found.success) raw.set(found.data.id, content);
}
const parsed = new Map<string, Subconcept>();

/** True when the subconcept has a content file. */
export function hasContent(id: string): boolean {
  return raw.has(id);
}

/** The subconcept's content, or null when it has no content file. Throws on invalid content. */
export function subconceptContent(id: string): Subconcept | null {
  const cached = parsed.get(id);
  if (cached) return cached;
  if (!raw.has(id)) return null;
  const subconcept = SubconceptSchema.parse(raw.get(id));
  parsed.set(id, subconcept);
  return subconcept;
}
