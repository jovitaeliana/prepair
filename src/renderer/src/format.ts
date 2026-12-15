// Text formatting shared by the screens.
import { type ActivityEvent, LOOP_STEPS, type LoopStep } from "../../shared/view-models";
import { rankLabel, tierLabel, trackLabel } from "./rank";

const GAME_NAMES = {
  placement: "placement probe",
  promotion: "promotion game",
  defence: "rank defence",
} as const;

/** "2h", "1d": how long ago, in the largest whole unit. */
export function ago(at: number, now = Date.now()): string {
  const minutes = Math.max(0, Math.floor((now - at) / 60_000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

/** "Sun 13 Dec". */
export function shortDate(at: number): string {
  return new Intl.DateTimeFormat("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
  }).format(at);
}

/** "2 Dec". */
export function dayMonth(at: number): string {
  return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" }).format(at);
}

/**
 * One activity line. With a subject ("Jun", "You") it reads "Jun mastered X"; without one it
 * reads "Mastered X".
 */
export function activityText(event: ActivityEvent, subject?: string): string {
  if (event.kind === "streak") {
    const whose = subject === undefined ? "" : subject === "You" ? "Your " : `${subject}'s `;
    const text = `${whose}review streak: ${event.days} days`;
    return text.charAt(0).toUpperCase() + text.slice(1);
  }
  const predicate =
    event.kind === "solved"
      ? `solved a ${event.item} in ${event.subconcept}`
      : event.kind === "recall"
        ? `scored ${event.percent}% in the ${event.subconcept} recall match`
        : event.kind === "mastered"
          ? `mastered ${event.subconcept}`
          : event.kind === "review-passed"
            ? "passed a spaced review"
            : event.kind === "review-failed"
              ? "failed a spaced review"
              : event.kind === "reimplemented"
                ? `reimplemented a problem in ${event.subconcept}`
                : event.kind === "game"
                  ? `${event.passed ? "passed" : "failed"} the ${tierLabel(event.tier)} ${GAME_NAMES[event.game]} in ${trackLabel(event.track)} (${event.percent}%)`
                  : event.kind === "rank-dropped"
                    ? `dropped to ${rankLabel(event.rank)} in ${trackLabel(event.track)} after a week away`
                    : `reached ${rankLabel(event.rank)} in ${trackLabel(event.track)}`;
  return subject
    ? `${subject} ${predicate}`
    : predicate.charAt(0).toUpperCase() + predicate.slice(1);
}

/** The RR an activity changed, or null when it changed none. */
export function activityRr(event: ActivityEvent): number | null {
  switch (event.kind) {
    case "solved":
    case "recall":
    case "mastered":
    case "reimplemented":
    case "game":
      return event.rr;
    case "review-failed":
      return -event.rr;
    case "review-passed":
      return 0;
    default:
      return null;
  }
}

const STEP_LABELS: Record<LoopStep, string> = {
  primer: "Primer",
  drills: "Subproblem drills",
  notes: "Notes",
  recall: "Recall match",
  leetcode: "LeetCode set",
  reimplement: "Reimplement",
  review: "Spaced review",
};

export function stepLabel(step: LoopStep): string {
  return STEP_LABELS[step];
}

/** 1 to 7. */
export function stepNumber(step: LoopStep): number {
  return LOOP_STEPS.indexOf(step) + 1;
}
