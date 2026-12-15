// What's new: one entry per released version, shown as a walkthrough on the first launch after an
// update (src/renderer/src/whats-new.ts) and again from Settings. A release cannot be tagged
// without an entry for its version: scripts/release/notes.ts checks it in release.yml.
// Each step is one change: a short title, one or two plain sentences, and at most one action.

/** What a step's button does. It closes the walkthrough first. */
export type WhatsNewAction =
  /** Starts the first placement probe on offer (DSA, then system design); hidden when none is. */
  | { kind: "placement"; label: string }
  /** Opens Settings on a section. */
  | { kind: "settings"; section: "profile" | "leetcode" | "claude"; label: string }
  /** Opens a page of the sidebar. */
  | { kind: "page"; screen: "today" | "ladder"; label: string };

export interface WhatsNewStep {
  title: string;
  body: string;
  action?: WhatsNewAction;
}

export interface ReleaseNotes {
  /** The app version, as package.json has it. */
  version: string;
  steps: WhatsNewStep[];
}

/** Every version's notes, oldest first. */
export const WHATS_NEW: readonly ReleaseNotes[] = [
  {
    version: "0.2.0",
    steps: [
      {
        title: "Ranked games",
        body: "Placement probes place you in a track, a promotion game at 100 RR in subtier 3 takes you to the next tier, and a rank defence holds your rank through a quiet week. Each game is timed and passes above 80 percent.",
        action: { kind: "placement", label: "Play placement" },
      },
      {
        title: "Due work",
        body: "The day after you first solve an exercise, Today asks you to write it again from memory, for 8 RR once. Mastered subconcepts come back as unlabelled spaced reviews, and a failed review costs 8 RR.",
        action: { kind: "page", screen: "today", label: "Open Today" },
      },
      {
        title: "The weekly drop",
        body: "A week with no ranked work in a track drops you one subtier there. Earning RR or playing a ranked game counts, and the rank defence opens two days before a drop.",
      },
      {
        title: "Settings",
        body: "Settings, at the foot of the sidebar, keeps your LeetCode username and the Claude Code folder prepair runs Claude Code with.",
        action: { kind: "settings", section: "leetcode", label: "Open Settings" },
      },
      {
        title: "Updates",
        body: "Once an update has downloaded, the sidebar shows it next to Settings, and a click restarts prepair into it.",
      },
    ],
  },
  {
    version: "0.2.1",
    steps: [
      {
        title: "Placement for every player",
        body: "Placement is offered in each track until you finish it or keep your rank, even if you have played there. Its result replaces your rank, and the promotion game and rank defence wait until then.",
        action: { kind: "placement", label: "Play placement" },
      },
      {
        title: "The program stays in view",
        body: "In a drill with several questions, the instruction and its program stay in place while the questions scroll beneath them. Read first folds to one line once you have read everything in it.",
      },
      {
        title: "What's new",
        body: "This walkthrough follows each update, and Settings opens it again.",
        action: { kind: "settings", section: "profile", label: "Open Settings" },
      },
    ],
  },
  {
    version: "0.2.2",
    steps: [
      {
        title: "Update button",
        body: "A downloaded update now shows as an icon at the end of the Settings row in the sidebar. Click it to restart into the new version.",
      },
    ],
  },
];

/** Compares two x.y.z versions: negative when a is older than b. */
export function compareVersions(a: string, b: string): number {
  const parts = (v: string) => v.split(".").map((n) => Number.parseInt(n, 10) || 0);
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** The notes of versions after `after` (all when null) up to and including `upTo`, oldest first. */
export function notesBetween(after: string | null, upTo: string): ReleaseNotes[] {
  return WHATS_NEW.filter(
    (notes) =>
      (after === null || compareVersions(notes.version, after) > 0) &&
      compareVersions(notes.version, upTo) <= 0,
  );
}
