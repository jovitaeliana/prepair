// Reads the subconcept outlines and worked examples out of CURRICULUM.md, the source of truth
// that content files are checked against.
import { readFileSync } from "node:fs";
import { join } from "node:path";

export interface OutlineProblem {
  order: number;
  number: number;
  title: string;
  url: string;
  difficulty: "easy" | "medium" | "hard";
  lists: ("NC" | "TI")[];
  reason: string;
}

export interface Outline {
  code: string;
  name: string;
  contentId: string | null;
  tier: string | null;
  subtier: number | null;
  /** The subskill statements, in order. */
  subskills: string[];
  /** The trigger phrases, in order, without their quotes. */
  triggers: string[];
  viewTypes: string[];
  primerInApp: boolean;
  primerUrls: string[];
  referenceUrls: string[];
  exerciseCount: number;
  structuredCount: number;
  designUrls: string[];
  problems: OutlineProblem[];
  /** Every link in the outline and in its worked example, if it has one, with its titles there. */
  urls: Map<string, Set<string>>;
}

const DIFFICULTY = { Easy: "easy", Medium: "medium", Hard: "hard" } as const;

function isList(s: string): s is "NC" | "TI" {
  return s === "NC" || s === "TI";
}

const URL = /\]\((https?:\/\/[^)\s]+)\)/g;

function urlsIn(text: string): string[] {
  return [...text.matchAll(URL)].map((m) => m[1] ?? "");
}

/**
 * Each link in the text, with the titles it is written with. A title that ends in a bracketed
 * part to read, such as "Fundamentals (recursion)", also counts without it: that part is the
 * link's note.
 */
function titledLinks(text: string): Map<string, Set<string>> {
  const found = new Map<string, Set<string>>();
  for (const m of text.matchAll(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g)) {
    const title = m[1] ?? "";
    const titles = found.get(m[2] ?? "") ?? new Set();
    titles.add(title).add(title.replace(/ \([^()]+\)$/, ""));
    found.set(m[2] ?? "", titles);
  }
  return found;
}

/**
 * The items of a "Triggers:" line: split at commas outside quotes, and an item that is one quoted
 * phrase loses its quotes. An item with words outside the quotes, such as `"sorted" together
 * with "pair"`, is kept as written.
 */
function triggerItems(line: string): string[] {
  const body = line.replace(/^- Triggers: /, "").replace(/\.$/, "");
  const found: string[] = [];
  let current = "";
  let quoted = false;
  for (const ch of body) {
    if (ch === '"') quoted = !quoted;
    if (ch === "," && !quoted) {
      found.push(current.trim());
      current = "";
    } else current += ch;
  }
  if (current.trim()) found.push(current.trim());
  return found.map((item) => item.match(/^"([^"]+)"$/)?.[1] ?? item);
}

/** Lines of the bullet that starts with `- <label>`, plus its nested lines. */
function bullet(lines: string[], label: string): string[] {
  const start = lines.findIndex((l) => l.startsWith(`- ${label}`));
  if (start < 0) return [];
  const end = lines.findIndex((l, i) => i > start && /^\S/.test(l));
  return lines.slice(start, end < 0 ? undefined : end);
}

/** Items of a bullet's nested list: lines that start with exactly two spaces and a marker. */
function items(block: string[], marker: RegExp): string[] {
  return block.slice(1).filter((l) => marker.test(l));
}

function parseOutline(code: string, name: string, body: string, example: string): Outline {
  const lines = body.split("\n");
  const subtier = body.match(/^- Subtier: (\w+) (\d)\./m);
  const viz = body.match(/^- Visualisation \(([^)]*)\)/m)?.[1] ?? "";
  const primer = bullet(lines, "Primer:").join("\n");
  const problems: OutlineProblem[] = [];
  const row =
    /^\| (\d+) \| (\d+) \| \[([^\]]+)\]\((\S+)\) \| (Easy|Medium|Hard) \| ([^|]+) \| (.+) \|$/;
  for (const line of lines) {
    const m = line.match(row);
    if (!m) continue;
    const lists = (m[6] ?? "").trim();
    const difficulty = m[5];
    if (difficulty !== "Easy" && difficulty !== "Medium" && difficulty !== "Hard") continue;
    problems.push({
      order: Number(m[1]),
      number: Number(m[2]),
      title: m[3] ?? "",
      url: m[4] ?? "",
      difficulty: DIFFICULTY[difficulty],
      lists: lists === "neither" ? [] : lists.split(", ").filter(isList),
      reason: (m[7] ?? "").trim(),
    });
  }
  return {
    code,
    name,
    contentId: body.match(/^- Content ID: `([^`]+)`/m)?.[1] ?? null,
    tier: subtier?.[1]?.toLowerCase() ?? null,
    subtier: subtier ? Number(subtier[2]) : null,
    subskills: items(bullet(lines, "Subskills:"), /^ {2}\d+\. /).map((l) =>
      l.replace(/^ {2}\d+\. /, "").trim(),
    ),
    triggers: triggerItems(lines.find((l) => l.startsWith("- Triggers: ")) ?? ""),
    viewTypes: [...viz.matchAll(/`([a-z-]+)`/g)].map((m) => m[1] ?? ""),
    primerInApp: /primer written in-app/.test(primer),
    primerUrls: urlsIn(primer),
    referenceUrls: urlsIn(bullet(lines, "Reference:").join("\n")),
    exerciseCount: items(bullet(lines, "Exercises (in app):"), /^ {2}- /).length,
    structuredCount: items(bullet(lines, "Structured-response questions:"), /^ {2}- /).length,
    designUrls: urlsIn(bullet(lines, "Design questions:").join("\n")),
    problems,
    urls: titledLinks(`${body}\n${example}`),
  };
}

/** Text from each heading matching `heading` to the next heading of the same or higher level. */
function sections(
  text: string,
  level: number,
  heading: RegExp,
): Map<string, { name: string; body: string }> {
  const found = new Map<string, { name: string; body: string }>();
  const lines = text.split("\n");
  const stop = new RegExp(`^#{1,${level}} `);
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i]?.match(heading);
    if (!m) continue;
    let end = i + 1;
    while (end < lines.length && !stop.test(lines[end] ?? "")) end++;
    found.set(m[1] ?? "", { name: m[2] ?? "", body: lines.slice(i + 1, end).join("\n") });
  }
  return found;
}

/** Every outline in CURRICULUM.md, by short id such as DSA-G2.1. */
export function readCurriculum(root: string): Map<string, Outline> {
  const text = readFileSync(join(root, "CURRICULUM.md"), "utf8");
  const outlines = sections(
    text,
    4,
    /^#### ((?:DSA|SD)-[BSGPDMC]\d+\.\d+) (.+?)(?: \(post-v1\))?$/,
  );
  const examples = sections(text, 2, /^## Worked example \d+: ((?:DSA|SD)-[A-Z]\d+\.\d+) (.+)$/);
  const result = new Map<string, Outline>();
  for (const [code, { name, body }] of outlines) {
    result.set(code, parseOutline(code, name, body, examples.get(code)?.body ?? ""));
  }
  return result;
}
