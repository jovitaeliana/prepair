// What's new: one entry per release line (0.2, 0.3), shown as a walkthrough on the first launch
// after an update into that line (src/renderer/src/whats-new.ts) and again from Settings. A patch
// release (0.2.1 to 0.2.2) shows nothing; a change worth telling goes into its line's entry. A
// release cannot be tagged without an entry for its line: scripts/release/notes.ts checks it in
// release.yml.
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
  /** The release line: package.json's version without its patch number, such as "0.2". */
  version: string;
  steps: WhatsNewStep[];
}

/** Every release line's notes, oldest first. */
export const WHATS_NEW: readonly ReleaseNotes[] = [
  {
    version: "0.2",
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
        body: "A downloaded update shows as an icon at the end of the Settings row in the sidebar. Click it to restart into the new version.",
      },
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
        body: "This walkthrough follows each larger update, and Settings opens it again.",
        action: { kind: "settings", section: "profile", label: "Open Settings" },
      },
    ],
  },
];

/** Compares two dotted versions or release lines: negative when a is older than b. */
export function compareVersions(a: string, b: string): number {
  const parts = (v: string) => v.split(".").map((n) => Number.parseInt(n, 10) || 0);
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** A version's release line: "0.2.1" is in "0.2". */
export function releaseLine(version: string): string {
  return version.split(".").slice(0, 2).join(".");
}

/**
 * The notes of the release lines after the one version `after` is in (all when null), up to and
 * including the one `upTo` is in, oldest first. Two versions of one line have none between them.
 */
export function notesBetween(after: string | null, upTo: string): ReleaseNotes[] {
  return WHATS_NEW.filter(
    (notes) =>
      (after === null || compareVersions(notes.version, releaseLine(after)) > 0) &&
      compareVersions(notes.version, releaseLine(upTo)) <= 0,
  );
}
