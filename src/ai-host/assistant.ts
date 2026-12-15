// The study assistant: an on-demand chat in the app's sidebar threads. One session per phase,
// with the phase's rules in its system prompt, so a stricter phase never inherits a looser
// conversation. Same isolation as the examiner: no built-in tools, none of the user's
// settings. Its only tools read the player's notes; it has no way to write one.
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { CLAUDE_MODEL } from "./config";
import { claudeEnv, sessionCwd } from "./env";
import { assistantPhase } from "./phase";
import { assistantMessage, assistantSystemPrompt } from "./prompts";
import { MessageQueue, sessionInfo, textOf } from "./session";
import type {
  AssistantContext,
  AssistantInput,
  AssistantSession,
  NotesReader,
  ReadyClaude,
  SessionInfo,
} from "./types";

const SERVER_NAME = "prepair";

/** The assistant's tool names as the session sees them. */
const ASSISTANT_TOOLS = ["list_notes", "read_note"].map((name) => `mcp__${SERVER_NAME}__${name}`);

type AgentSdk = typeof import("@anthropic-ai/claude-agent-sdk");

/** Read-only tools over the notes bundle, served in-process. */
function notesTools(sdk: AgentSdk, notes: NotesReader) {
  const text = (value: string) => ({ content: [{ type: "text" as const, text: value }] });
  return sdk.createSdkMcpServer({
    name: SERVER_NAME,
    alwaysLoad: true,
    tools: [
      sdk.tool(
        "list_notes",
        "Lists every note in the player's notes folder, one path per line, relative to the folder root.",
        {},
        async () => text((await notes.list()).join("\n") || "The notes folder is empty."),
        { annotations: { readOnlyHint: true } },
      ),
      sdk.tool(
        "read_note",
        "Returns one of the player's notes with numbered lines (line number, a tab, the line). Lines 1 onward include the YAML frontmatter.",
        {
          path: z
            .string()
            .describe(
              "The note's path as list_notes gives it, such as dsa/arrays/hash-tracking.md.",
            ),
        },
        async ({ path }) => {
          try {
            const content = await notes.read(path);
            if (content === null) return text(`There is no note at ${path}.`);
            return text(
              content
                .split("\n")
                .map((line, i) => `${i + 1}\t${line}`)
                .join("\n"),
            );
          } catch (error) {
            return text(
              `Cannot read ${path}: ${error instanceof Error ? error.message : String(error)}`,
            );
          }
        },
        { annotations: { readOnlyHint: true } },
      ),
    ],
  });
}

export function startAssistant(claude: ReadyClaude, input: AssistantInput): AssistantSession {
  const { phase, notes, onEvent } = input;
  if (phase === "testing") throw new Error("The assistant is locked during Testing");
  const id = randomUUID();
  const abortController = new AbortController();
  const queue = new MessageQueue();
  let busy = false;
  let closed = false;
  let lastPrimer: string | null = null;
  let earlier = input.earlier ?? [];
  let resolveInfo: (info: SessionInfo) => void = () => {};
  let rejectInfo: (error: Error) => void = () => {};
  const info = new Promise<SessionInfo>((resolve, reject) => {
    resolveInfo = resolve;
    rejectInfo = reject;
  });
  // Callers that never read info must not see an unhandled rejection.
  info.catch(() => {});

  async function run(): Promise<void> {
    const sdk = await import("@anthropic-ai/claude-agent-sdk");
    const session = sdk.query({
      prompt: queue,
      options: {
        pathToClaudeCodeExecutable: claude.path,
        model: CLAUDE_MODEL,
        effort: "low",
        systemPrompt: assistantSystemPrompt(phase === "learn" ? "learn" : "practice"),
        // No built-in tools: no files, shell, web, subagents or skills. Only the notes tools.
        tools: [],
        mcpServers: { [SERVER_NAME]: notesTools(sdk, notes) },
        strictMcpConfig: true,
        allowedTools: ASSISTANT_TOOLS,
        permissionMode: "dontAsk",
        // None of the user's settings, CLAUDE.md, skills, plugins or hooks.
        settingSources: [],
        skills: [],
        persistSession: false,
        includePartialMessages: true,
        verbatimPrompts: true,
        cwd: sessionCwd(),
        env: claudeEnv(claude.configDir),
        abortController,
      },
    });

    let turnText: string[] = [];
    for await (const message of session) {
      if (abortController.signal.aborted) return;
      switch (message.type) {
        case "system":
          if (message.subtype === "init") resolveInfo(sessionInfo(message));
          break;
        case "stream_event": {
          const { event } = message;
          if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
            onEvent({ type: "assistant_delta", text: event.delta.text });
          }
          break;
        }
        case "assistant": {
          const text = textOf(message);
          if (text) turnText.push(text);
          break;
        }
        case "result": {
          if (message.subtype !== "success" || message.is_error) {
            const detail =
              message.subtype === "success" ? message.result : message.errors.join("; ");
            throw new Error(`Assistant failed (${message.subtype}): ${detail}`);
          }
          onEvent({ type: "assistant_message", text: turnText.join("\n\n").trim() });
          turnText = [];
          busy = false;
          onEvent({ type: "assistant_ready" });
          break;
        }
      }
    }
  }

  run().catch((error: unknown) => {
    queue.close();
    const message = error instanceof Error ? error.message : String(error);
    rejectInfo(new Error(message));
    if (!abortController.signal.aborted) onEvent({ type: "assistant_failed", message });
  });

  return {
    id,
    phase,
    info,
    ask(text: string, context: AssistantContext) {
      if (closed) throw new Error("The assistant session is closed");
      if (busy) throw new Error("The assistant is still answering");
      if (assistantPhase(context) !== phase) {
        throw new Error(`This page is in another phase than the session (${phase})`);
      }
      const question = text.trim();
      if (!question) throw new Error("The question is empty");
      busy = true;
      const primer = context.subconcept?.primer ?? null;
      const includePrimer = primer !== null && primer !== lastPrimer;
      if (primer !== null) lastPrimer = primer;
      queue.push(assistantMessage(question, context, includePrimer, earlier), true);
      earlier = [];
    },
    close() {
      closed = true;
      abortController.abort();
      queue.close();
    },
  };
}
