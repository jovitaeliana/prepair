import { query } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { Subconcept } from "../content/schema";
import { CLAUDE_MODEL } from "./config";
import { claudeEnv, sessionCwd } from "./env";
import { type Grade, gradeFromVerdict, JudgeVerdictSchema } from "./grade";
import { JUDGE_SYSTEM_PROMPT, judgePrompt } from "./prompts";
import type { ReadyClaude, TranscriptTurn } from "./types";

const verdictJsonSchema = z.toJSONSchema(JudgeVerdictSchema, { target: "draft-7" });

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
      outputFormat: { type: "json_schema", schema: verdictJsonSchema },
      cwd: sessionCwd(),
      env: claudeEnv(),
      abortController,
    },
  });

  for await (const message of session) {
    if (message.type !== "result") continue;
    if (message.subtype !== "success" || message.is_error) {
      const detail = message.subtype === "success" ? message.result : message.errors.join("; ");
      throw new Error(`Judge failed (${message.subtype}): ${detail}`);
    }
    const verdict = JudgeVerdictSchema.parse(message.structured_output);
    return { grade: gradeFromVerdict(verdict, subconcept.rubric), costUsd: message.total_cost_usd };
  }
  throw new Error("Judge ended without a result");
}
