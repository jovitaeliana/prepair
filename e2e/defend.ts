// Writes an oral defence the way a prepared player would, with the player's Claude Code, for
// games.e2e.mts: the judge rightly refuses a canned answer that is not about the player's own
// code, so a defence meant to pass is a real one. Reads the defence questions and the submitted
// solution as JSON on stdin ({ questions: string[], solution: string }) and prints the answer.
// Runs under Bun: `bun e2e/defend.ts < input.json`.
import { query } from "@anthropic-ai/claude-agent-sdk";
import { CLAUDE_MODEL } from "../src/ai-host/config";
import { detectClaude } from "../src/ai-host/detect";
import { claudeEnv, sessionCwd } from "../src/ai-host/env";

const { questions, solution } = JSON.parse(await Bun.stdin.text()) as {
  questions: string[];
  solution: string;
};
// null: Claude Code's default configuration folder.
const claude = await detectClaude(null);
if (claude.state !== "ready") throw new Error(`Claude Code is not ready (${claude.state})`);
const session = query({
  prompt: `You are a candidate in a coding interview. You wrote this solution:

${solution}

The interviewer asks you to defend it:
${questions.join("\n")}

Answer every question about this exact code, in plain prose, in at most 250 words: why this approach and data structure, its time and space complexity, the invariant it keeps, and one edge case it handles. Reply with the answer only.`,
  options: {
    pathToClaudeCodeExecutable: claude.path,
    model: CLAUDE_MODEL,
    tools: [],
    mcpServers: {},
    strictMcpConfig: true,
    settingSources: [],
    permissionMode: "dontAsk",
    persistSession: false,
    cwd: sessionCwd(),
    env: claudeEnv(null),
  },
});
for await (const message of session) {
  if (message.type !== "result") continue;
  if (message.subtype !== "success" || message.is_error) throw new Error("No defence was written");
  process.stdout.write(message.result);
}
