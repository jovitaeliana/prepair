// Prints the Markdown notes of a release for the repository's Releases page: the commits since
// the version tag before it, grouped by their conventional-commit type, then where the installers
// are. release.yml runs it on the tag: `bun scripts/release/changes.ts v0.2.3 owner/prepair`.
import { execFileSync } from "node:child_process";

const [tag, repo = process.env.GITHUB_REPOSITORY] = process.argv.slice(2);
if (!tag || !repo) {
  console.error("Usage: bun scripts/release/changes.ts <tag> [owner/repo]");
  process.exit(1);
}

function git(...args: string[]): string | null {
  try {
    return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return null;
  }
}

if (git("rev-parse", "--verify", `${tag}^{commit}`) === null) {
  console.error(`No tag ${tag} in this checkout.`);
  process.exit(1);
}

/** Types players notice, in the order they are listed; every other type is "Internal". */
const SECTIONS = [
  ["feat", "New"],
  ["fix", "Fixed"],
  ["perf", "Faster"],
] as const;
const INTERNAL = "Internal";

// The first release has no tag before it.
const previous = git("describe", "--tags", "--abbrev=0", "--match", "v*", `${tag}^`)?.trim();
const lines: string[] = [];
if (!previous) lines.push("First release.", "");
else {
  const groups = new Map<string, string[]>();
  const log = git("log", "--no-merges", "--format=%h%x09%s", `${previous}..${tag}`) ?? "";
  for (const entry of log.split("\n")) {
    const [sha, subject] = entry.split("\t");
    // The version commit `bun pm version` makes is named for the version alone.
    if (!sha || !subject || /^v?\d+\.\d+\.\d+$/.test(subject)) continue;
    const parsed = /^(?<type>[a-z]+)(?:\((?<scope>[^)]+)\))?!?: (?<what>.+)$/.exec(subject)?.groups;
    const title = SECTIONS.find(([type]) => type === parsed?.type)?.[1] ?? INTERNAL;
    const what = parsed?.what ?? subject;
    const item = parsed?.scope ? `**${parsed.scope}:** ${what}` : what;
    groups.set(title, [...(groups.get(title) ?? []), `- ${item} (${sha})`]);
  }
  for (const title of [...SECTIONS.map(([, name]) => name), INTERNAL]) {
    const items = groups.get(title);
    if (items) lines.push(`### ${title}`, ...items, "");
  }
}
lines.push(`Installers: https://github.com/${repo}-releases/releases/tag/${tag}`);
if (previous) {
  lines.push(`Every change: https://github.com/${repo}/compare/${previous}...${tag}`);
}
console.log(lines.join("\n"));
