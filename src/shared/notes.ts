// The player's notes bundle: a folder of Markdown notes the app generates and the player owns.
// A note is YAML frontmatter, then Markdown. Links between notes are relative Markdown links.
// Pure helpers, shared by main (which owns the files) and the renderer (which shows them).
// Paths are relative to the bundle root and always use "/".

/** Maximum UTF-8 byte size of a single synced note (512 KiB). */
export const MAX_NOTE_BYTES = 512 * 1024;

/** One entry of the bundle tree, as listNotes returns it. */
export type NoteEntry =
  | {
      kind: "folder";
      name: string;
      path: string;
      /** Notes in the folder and every folder below it, not counting index.md pages. */
      notes: number;
      children: NoteEntry[];
    }
  | {
      kind: "note";
      name: string;
      path: string;
      /** Words the player wrote: the body without its title and Relationships section. */
      words: number;
    };

/** The whole bundle: the root folder's name and everything under it. */
export interface NoteTree {
  name: string;
  children: NoteEntry[];
}

const CONFLICT_COPY = /\.conflict-\d{4}-\d{2}-\d{2}-[a-z0-9-]+\.md$/i;

/** True for a conflict copy: the draft kept beside a note when two computers edited it apart. */
export function isConflictCopy(path: string): boolean {
  return CONFLICT_COPY.test(path);
}

/** The note a conflict copy was made beside. */
export function originalOf(path: string): string {
  return path.replace(CONFLICT_COPY, ".md");
}

/**
 * The file name of a conflict copy of `<stem>.md`, e.g.
 * "two-sum.conflict-2026-12-15-ivy-macbook-pro.md". `day` is YYYY-MM-DD, `computer` the name of
 * the computer the draft was written on, and `n` above 1 tells apart that computer's copies of
 * one note from the same day.
 */
export function conflictCopyName(stem: string, day: string, computer: string, n: number): string {
  const label =
    computer
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .slice(0, 32)
      .replace(/^-|-$/g, "") || "computer";
  return `${stem}.conflict-${day}-${label}${n > 1 ? `-${n}` : ""}.md`;
}

const FRONTMATTER = /^---\r?\n(?:[\s\S]*?\r?\n)?---[ \t]*(?:\r?\n|$)/;

/**
 * Splits a note into its frontmatter block, fences and final newline included, and the body.
 * frontmatter + body is always the original text, so a saved body keeps the frontmatter byte
 * for byte.
 */
export function splitFrontmatter(text: string): { frontmatter: string; body: string } {
  const match = FRONTMATTER.exec(text);
  const frontmatter = match ? match[0] : "";
  return { frontmatter, body: text.slice(frontmatter.length) };
}

function unquote(value: string): string {
  const v = value.trim();
  if (v.length >= 2 && (v[0] === '"' || v[0] === "'") && v.at(-1) === v[0]) return v.slice(1, -1);
  return v;
}

/**
 * The flat key-value pairs of a frontmatter block, for display. Lists, inline or one item per
 * line, come back joined with ", ". Nested values are skipped: notes use flat keys only.
 */
export function parseProperties(frontmatter: string): { key: string; value: string }[] {
  const out: { key: string; value: string[] }[] = [];
  const lines = frontmatter.split(/\r?\n/).slice(1);
  for (const line of lines) {
    if (/^---\s*$/.test(line)) break;
    const pair = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    const item = /^\s*-\s+(.*)$/.exec(line);
    if (pair?.[1] !== undefined) {
      const raw = (pair[2] ?? "").trim();
      const value =
        raw.startsWith("[") && raw.endsWith("]")
          ? raw.slice(1, -1).split(",").map(unquote).filter(Boolean)
          : raw
            ? [unquote(raw)]
            : [];
      out.push({ key: pair[1], value });
    } else if (item?.[1] !== undefined && out.length > 0) {
      out.at(-1)?.value.push(unquote(item[1]));
    }
  }
  return out.map(({ key, value }) => ({ key, value: value.join(", ") }));
}

/** Where a subconcept's note lives: <track>/<concept>/<subconcept>.md, from its dotted id. */
export function notePathFor(subconceptId: string): string {
  const [track, concept, subconcept] = subconceptId.split(".");
  return `${track}/${concept}/${subconcept}.md`;
}

/**
 * What the player wrote in a note body: the body without its H1 title and without the
 * Relationships section the app generates.
 */
export function playerText(body: string): string {
  const lines = body.split(/\r?\n/);
  const kept: string[] = [];
  let skipping = false;
  let titled = false;
  for (const line of lines) {
    const heading = /^(#{1,6})\s/.exec(line);
    if (heading?.[1]) {
      if (heading[1].length <= 2) skipping = /^##\s+Relationships\s*$/i.test(line);
      if (!titled && heading[1].length === 1) {
        titled = true;
        continue;
      }
    }
    if (!skipping) kept.push(line);
  }
  return kept.join("\n").trim();
}

/** Word count of what the player wrote in a note. */
export function playerWords(body: string): number {
  return playerText(body).split(/\s+/).filter(Boolean).length;
}

/** A note name as a kebab-case file stem: "Two Sum, again" becomes "two-sum-again". */
export function kebabCase(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}
