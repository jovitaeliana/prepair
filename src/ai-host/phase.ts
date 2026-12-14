// Which assistant phase a page is in. The app decides this from the step the player is on;
// the model never chooses its own phase. Pure module: the renderer imports it too.
import type { AssistantContext, AssistantPhase, LoopStepName } from "./types";

const STEP_PHASE: Record<LoopStepName, AssistantPhase> = {
  primer: "learn",
  notes: "learn",
  drills: "practice",
  leetcode: "practice",
  recall: "testing",
  reimplement: "testing",
  review: "testing",
};

/** Pages outside a subconcept count as Learn. */
export function assistantPhase(context: AssistantContext): AssistantPhase {
  return context.subconcept ? STEP_PHASE[context.subconcept.step] : "learn";
}
