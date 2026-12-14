/// <reference types="vite/client" />
// Every subconcept content file, found by Vite when main is built, so adding a content file needs
// no edit here. Each file is emitted as a lazy chunk and loaded and schema-parsed the first time
// it is asked for; `bun run content:check` has already checked them.
import { CURRICULUM_MAP } from "../content/map";
import { contentPath, type Subconcept, SubconceptSchema, type Track } from "../content/schema";

const loaders = import.meta.glob<unknown>("../content/subconcepts/**/*.ts", {
  import: "default",
});

const loaderById = new Map<string, () => Promise<unknown>>();
for (const [track, tiers] of Object.entries(CURRICULUM_MAP) as [
  Track,
  (typeof CURRICULUM_MAP)[Track],
][]) {
  for (const { tier, patterns } of tiers) {
    for (const pattern of patterns) {
      for (const { id } of pattern.subconcepts) {
        // contentPath returns "src/content/subconcepts/..."; Vite glob keys are relative to src/shared.
        const key = contentPath(track, tier, id).replace(/^src\//, "../");
        const load = loaders[key];
        if (load) loaderById.set(id, load);
      }
    }
  }
}

const parsed = new Map<string, Subconcept>();
const pending = new Map<string, Promise<Subconcept | null>>();

/** True when the subconcept has a content file. */
export function hasContent(id: string): boolean {
  return loaderById.has(id);
}

/** Loads and validates a subconcept's content on first use, or returns null when it has none. */
export function subconceptContent(id: string): Promise<Subconcept | null> {
  const cached = parsed.get(id);
  if (cached) return Promise.resolve(cached);
  const inFlight = pending.get(id);
  if (inFlight) return inFlight;
  const load = loaderById.get(id);
  if (!load) return Promise.resolve(null);
  const promise = load()
    .then((raw) => {
      const subconcept = SubconceptSchema.parse(raw);
      parsed.set(id, subconcept);
      return subconcept;
    })
    .finally(() => {
      pending.delete(id);
    });
  pending.set(id, promise);
  return promise;
}
