import type {
  LoopStep,
  SubconceptItem,
  SubconceptSection,
  SubconceptView,
} from "../../shared/view-models";

/** A row of the page and the section it is in, or null for a key the page does not have. */
export function findItem(
  view: SubconceptView,
  key: string | undefined,
): { section: SubconceptSection; item: SubconceptItem } | null {
  for (const section of view.sections) {
    const item = section.items.find((i) => i.key === key);
    if (item) return { section, item };
  }
  return null;
}

/**
 * The loop step the assistant is told the player is on: the open row's, or the primer on the
 * overview. It sets the assistant's phase (see ai-host/phase.ts).
 */
export function assistantStep(view: SubconceptView, key: string | undefined): LoopStep {
  const found = findItem(view, key);
  if (!found) return "primer";
  switch (found.section.id) {
    case "learn":
      return "primer";
    case "drills":
      return "drills";
    case "recall":
      return "recall";
    case "practice":
      return "leetcode";
    case "review":
      return found.item.kind === "review" && found.item.review === "reimplement"
        ? "reimplement"
        : "review";
  }
}
