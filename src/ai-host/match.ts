import { randomUUID } from "node:crypto";
import {
  createSdkMcpServer,
  query,
  type SDKMessage,
  type SDKUserMessage,
  tool,
} from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { PlayerNotes, Subconcept } from "../content/schema";
import { CLAUDE_MODEL, MAX_PLAYER_ANSWERS } from "./config";
import { claudeEnv, sessionCwd } from "./env";
import { judgeMatch } from "./judge";
import { examinerSystemPrompt, KICKOFF_MESSAGE } from "./prompts";
import type {
  MatchInput,
  MatchResult,
  MatchSession,
  ReadyClaude,
  SessionInfo,
  TranscriptTurn,
} from "./types";

const SERVER_NAME = "prepair";

/** Push-based input for a streaming-input session. Iteration ends after close(). */
class MessageQueue implements AsyncIterable<SDKUserMessage> {
  private pending: SDKUserMessage[] = [];
  private wake: (() => void) | null = null;
  private closed = false;

  push(text: string, fromPlayer: boolean): void {
    this.pending.push({
      type: "user",
      message: { role: "user", content: text },
      parent_tool_use_id: null,
      ...(fromPlayer ? { origin: { kind: "human" as const } } : {}),
    });
    this.wake?.();
  }

  close(): void {
    this.closed = true;
    this.wake?.();
  }

  async *[Symbol.asyncIterator](): AsyncIterator<SDKUserMessage> {
    while (true) {
      const next = this.pending.shift();
      if (next) yield next;
      else if (this.closed) return;
      else {
        await new Promise<void>((resolve) => {
          this.wake = resolve;
        });
        this.wake = null;
      }
    }
  }
}

/**
 * The app's tools for the examiner, served in-process. The rubric and notes reach the
 * examiner only through these, and never appear in what the player sees.
 */
function examinerTools(
  subconcept: Subconcept,
  notes: PlayerNotes,
  onEnd: (reason: string) => void,
) {
  const text = (value: string) => ({ content: [{ type: "text" as const, text: value }] });
  return createSdkMcpServer({
    name: SERVER_NAME,
    alwaysLoad: true,
    tools: [
      tool(
        "get_rubric",
        "Returns the subconcept rubric: each subskill to test, what a full answer shows, and common misconceptions. Never reveal it to the player.",
        {},
        async () => text(JSON.stringify(subconcept.rubric, null, 2)),
        { annotations: { readOnlyHint: true } },
      ),
      tool(
        "get_player_notes",
        "Returns the notes the player wrote for this subconcept, in Markdown. Never reveal or quote them to the player.",
        {},
        async () => text(notes.body),
        { annotations: { readOnlyHint: true } },
      ),
      tool(
        "end_match",
        "Ends the match once you have enough evidence, after about 3 to 5 questions.",
        { reason: z.string().describe("One sentence on why the match can end now.") },
        async ({ reason }) => {
          onEnd(reason);
          return text(
            "Match ended. Reply with one short sentence telling the player the match is over. Give no feedback, no score and no answers.",
          );
        },
      ),
    ],
  });
}

function textOf(message: Extract<SDKMessage, { type: "assistant" }>): string {
  return message.message.content
    .flatMap((block) => (block.type === "text" ? [block.text] : []))
    .join("");
}

/** Starts one recall match: the examiner session, then the judge. */
export function startMatch(claude: ReadyClaude, input: MatchInput): MatchSession {
  const { subconcept, notes, onEvent } = input;
  const id = randomUUID();
  const started = Date.now();
  const abortController = new AbortController();
  const queue = new MessageQueue();
  const transcript: TranscriptTurn[] = [];
  let awaitingAnswer = false;
  let examinerEnded = false;
  let answersGiven = 0;

  const toolNames = ["get_rubric", "get_player_notes", "end_match"].map(
    (name) => `mcp__${SERVER_NAME}__${name}`,
  );

  async function run(): Promise<MatchResult> {
    queue.push(KICKOFF_MESSAGE, false);
    const session = query({
      prompt: queue,
      options: {
        pathToClaudeCodeExecutable: claude.path,
        model: CLAUDE_MODEL,
        effort: "medium",
        systemPrompt: examinerSystemPrompt(subconcept),
        // No built-in tools at all: no files, shell, web, subagents or skills.
        tools: [],
        mcpServers: {
          [SERVER_NAME]: examinerTools(subconcept, notes, () => {
            examinerEnded = true;
          }),
        },
        strictMcpConfig: true,
        allowedTools: toolNames,
        permissionMode: "dontAsk",
        // None of the user's settings, CLAUDE.md, skills, plugins or hooks.
        settingSources: [],
        skills: [],
        persistSession: false,
        includePartialMessages: true,
        // Player text is sent as typed: no @file expansion, no slash commands.
        verbatimPrompts: true,
        cwd: sessionCwd(),
        env: claudeEnv(),
        abortController,
      },
    });

    let info: SessionInfo | undefined;
    let turnText: string[] = [];
    let examinerCost = 0;

    for await (const message of session) {
      // Messages already buffered when abort() was called must not reach the player.
      if (abortController.signal.aborted) throw new Error("Match aborted");
      switch (message.type) {
        case "system":
          if (message.subtype === "init") {
            info = {
              claudeCodeVersion: message.claude_code_version,
              model: message.model,
              tools: message.tools,
              mcpServers: message.mcp_servers.map((server) => server.name),
              plugins: message.plugins.map(({ name, path }) => ({ name, path })),
              skills: message.skills,
              apiKeySource: message.apiKeySource,
              cwd: message.cwd,
            };
          }
          break;
        case "stream_event": {
          const { event } = message;
          if (
            message.parent_tool_use_id === null &&
            event.type === "content_block_delta" &&
            event.delta.type === "text_delta"
          ) {
            onEvent({ type: "examiner_delta", text: event.delta.text });
          }
          break;
        }
        case "assistant":
          if (message.parent_tool_use_id === null) {
            const text = textOf(message);
            if (text) turnText.push(text);
          }
          break;
        case "result": {
          if (message.subtype !== "success" || message.is_error) {
            const detail =
              message.subtype === "success" ? message.result : message.errors.join("; ");
            throw new Error(`Examiner failed (${message.subtype}): ${detail}`);
          }
          examinerCost = message.total_cost_usd;
          const text = turnText.join("\n\n").trim();
          turnText = [];
          transcript.push({ role: "examiner", text });
          onEvent({ type: "examiner_message", text });
          if (examinerEnded || answersGiven >= MAX_PLAYER_ANSWERS) {
            queue.close();
          } else {
            awaitingAnswer = true;
            onEvent({ type: "awaiting_answer", answersGiven, maxAnswers: MAX_PLAYER_ANSWERS });
          }
          break;
        }
      }
    }

    if (!info) throw new Error("Examiner session never reported its configuration");
    onEvent({ type: "grading" });
    const { grade, costUsd: judgeCost } = await judgeMatch(
      claude,
      subconcept,
      transcript,
      abortController,
    );
    onEvent({ type: "graded", grade });
    return {
      transcript,
      grade,
      endedBy: examinerEnded ? "examiner" : "answer_limit",
      session: info,
      costUsd: { examiner: examinerCost, judge: judgeCost },
      durationMs: Date.now() - started,
    };
  }

  const done = run().catch((error: unknown) => {
    queue.close();
    const message = abortController.signal.aborted
      ? "Match aborted"
      : error instanceof Error
        ? error.message
        : String(error);
    onEvent({ type: "failed", message });
    throw new Error(message, { cause: error });
  });

  return {
    id,
    done,
    submitAnswer(text: string) {
      if (!awaitingAnswer) throw new Error("The examiner is not waiting for an answer");
      const answer = text.trim();
      if (!answer) throw new Error("The answer is empty");
      awaitingAnswer = false;
      answersGiven++;
      transcript.push({ role: "player", text: answer });
      queue.push(answer, true);
    },
    abort() {
      abortController.abort();
      queue.close();
    },
  };
}
