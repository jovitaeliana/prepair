// Fails unless src/shared/whats-new.ts has notes for the release line of the version given, so the
// first release of a line (0.3.0) cannot ship without its What's new steps. A patch release
// passes on its line's entry. release.yml runs it on the tag: `bun scripts/release/notes.ts 0.3.0`.
import { releaseLine, WHATS_NEW } from "../../src/shared/whats-new";

const version = process.argv[2]?.replace(/^v/, "");
if (!version) {
  console.error("Usage: bun scripts/release/notes.ts <version>");
  process.exit(1);
}
const line = releaseLine(version);
const notes = WHATS_NEW.find((n) => n.version === line);
if (!notes || notes.steps.length === 0) {
  console.error(`src/shared/whats-new.ts has no What's new steps for ${line}.`);
  process.exit(1);
}
console.log(`What's new for ${line}: ${notes.steps.map((s) => s.title).join(", ")}.`);
