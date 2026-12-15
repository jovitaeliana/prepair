// Fails unless src/shared/whats-new.ts has notes for the version given, so a release cannot ship
// without its What's new steps. release.yml runs it on the tag: `bun scripts/release/notes.ts 0.2.1`.
import { WHATS_NEW } from "../../src/shared/whats-new";

const version = process.argv[2]?.replace(/^v/, "");
if (!version) {
  console.error("Usage: bun scripts/release/notes.ts <version>");
  process.exit(1);
}
const notes = WHATS_NEW.find((n) => n.version === version);
if (!notes || notes.steps.length === 0) {
  console.error(`src/shared/whats-new.ts has no What's new steps for ${version}.`);
  process.exit(1);
}
console.log(`What's new for ${version}: ${notes.steps.map((s) => s.title).join(", ")}.`);
