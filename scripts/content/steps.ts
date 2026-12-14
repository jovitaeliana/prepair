// bun run content:steps <file> [preset ...]
// Runs each visualisation preset of a DSA content file and prints one drafted step per line run
// and per call started, with the line, the call stack and the state of every bound view filled
// in from the real run. Each caption is "TODO: " and what the step changed, as a prompt. Paste
// the steps into the preset, delete the ones you do not want (set lines: "selected" if you
// delete any), and write a caption for each.
// Only the visualisation's programs and presets need to be valid; the steps may be empty.
import { z } from "zod";
import { BindingSchema } from "../../src/content/schema";
import { loadContent } from "./load";
import { steps } from "./python";
import { draftView } from "./views";

const Draftable = z.object({
  visualisation: z.object({
    programs: z.array(z.object({ id: z.string(), code: z.string(), bind: z.array(BindingSchema) })),
    presets: z.array(
      z.object({
        id: z.string(),
        program: z.string(),
        setup: z.string().optional(),
        call: z.string().optional(),
      }),
    ),
  }),
});

const [file, ...wanted] = process.argv.slice(2);
if (!file) {
  console.error("usage: bun run content:steps <content file> [preset id ...]");
  process.exit(2);
}

const loaded = await loadContent(file);
const parsed = Draftable.safeParse(loaded.raw);
if (!parsed.success) {
  console.error(`${file}: the visualisation needs programs and presets first`);
  for (const issue of parsed.error.issues)
    console.error(`  ${issue.path.join(".")}: ${issue.message}`);
  process.exit(1);
}

const { programs, presets } = parsed.data.visualisation;
const unknown = wanted.filter((id) => !presets.some((p) => p.id === id));
if (unknown.length > 0) {
  console.error(
    `${file}: no preset ${unknown.join(", ")}; the presets are ${presets.map((p) => p.id).join(", ")}`,
  );
  process.exit(1);
}
for (const preset of presets) {
  if (wanted.length > 0 && !wanted.includes(preset.id)) continue;
  const program = programs.find((p) => p.id === preset.program);
  if (!program) {
    console.error(`preset ${preset.id}: no program "${preset.program}"`);
    continue;
  }
  const result = await steps(
    {
      kind: "steps",
      code: program.code,
      setup: preset.setup,
      call: preset.call,
      bind: program.bind,
      mode: "draft",
    },
    1,
  );
  const drafted = result.steps.map((real) => ({
    line: real.line,
    ...(real.event ? { event: real.event } : {}),
    ...(real.stack.length > 1 ? { stack: real.stack } : {}),
    caption: real.hint ? `TODO: ${real.hint}` : "TODO",
    ...("returns" in real ? { returns: real.returns } : {}),
    ...(real.raises ? { raises: real.raises } : {}),
    views: program.bind.map((binding, k) => draftView(binding, real.views[k])),
  }));
  console.log(`// Preset ${preset.id}: ${drafted.length} steps.`);
  if (result.exception) console.log(`// The run raised ${result.exception}.`);
  if (result.stdout) console.log(`// It printed ${JSON.stringify(result.stdout)}.`);
  console.log(`steps: ${JSON.stringify(drafted, null, 2)},\n`);
}
