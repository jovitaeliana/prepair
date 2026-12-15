import { z } from "zod";
import type { Rubric, Subconcept } from "../content/schema";
import { CLAUDE_MODEL } from "./config";
import { claudeEnv, sessionCwd } from "./env";
import { FlagSchema, type Grade, gradeFromVerdict, type JudgeVerdict } from "./grade";
import { JUDGE_SYSTEM_PROMPT, judgePrompt } from "./prompts";
import type { ReadyClaude, TranscriptTurn } from "./types";

const ScoredSchema = z.strictObject({
  assessed: z.boolean(),
  score: z.number().int().min(0).max(5),
  evidence: z.string(),
});

/**
 * The judge's output for one rubric: subskills is an object with one required key per rubric
 * subskill id, so the structured output cannot leave a subskill out or invent one.
 */
function rubricVerdictSchema(rubric: Rubric) {
  return z.strictObject({
    subskills: z.strictObject(
      Object.fromEntries(rubric.subskills.map((s) => [s.id, ScoredSchema])),
    ),
    flags: z.array(FlagSchema),
    summary: z.string(),
  });
}

/** The verdict in rubric order, as gradeFromVerdict takes it. */
function toVerdict(rubric: Rubric, output: unknown): JudgeVerdict {
  const parsed = rubricVerdictSchema(rubric).parse(output);
  return {
    subskills: rubric.subskills.map((s) => {
      const scored = parsed.subskills[s.id];
      if (!scored) throw new Error(`Judge did not score subskill "${s.id}"`);
      return { id: s.id, ...scored };
    }),
    flags: parsed.flags,
    summary: parsed.summary,
  };
}

/**
 * Grades a finished transcript in a separate, stateless session: no tools, no memory of the
 * match, and the same isolation as the examiner. The output is validated against the schema.
 */
export async function judgeMatch(
  claude: ReadyClaude,
  subconcept: Subconcept,
  transcript: readonly TranscriptTurn[],
  abortController: AbortController,
): Promise<{ grade: Grade; costUsd: number }> {
  const { query } = await import("@anthropic-ai/claude-agent-sdk");
  const schema = z.toJSONSchema(rubricVerdictSchema(subconcept.rubric), { target: "draft-7" });
  const session = query({
    prompt: judgePrompt(subconcept, transcript),
    options: {
      pathToClaudeCodeExecutable: claude.path,
      model: CLAUDE_MODEL,
      effort: "high",
      systemPrompt: JUDGE_SYSTEM_PROMPT,
      tools: [],
      mcpServers: {},
      strictMcpConfig: true,
      settingSources: [],
      skills: [],
      permissionMode: "dontAsk",
      persistSession: false,
      verbatimPrompts: true,
      outputFormat: { type: "json_schema", schema },
      cwd: sessionCwd(),
      env: claudeEnv(claude.configDir),
      abortController,
    },
  });

  for await (const message of session) {
    if (message.type !== "result") continue;
    if (message.subtype !== "success" || message.is_error) {
      const detail = message.subtype === "success" ? message.result : message.errors.join("; ");
      throw new Error(`Judge failed (${message.subtype}): ${detail}`);
    }
    const verdict = toVerdict(subconcept.rubric, message.structured_output);
    return { grade: gradeFromVerdict(verdict, subconcept.rubric), costUsd: message.total_cost_usd };
  }
  throw new Error("Judge ended without a result");
}
