// Pieces shared by the AI host's long-running sessions (examiner and assistant).
import type { SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import type { SessionInfo } from "./types";

/** Push-based input for a streaming-input session. Iteration ends after close(). */
export class MessageQueue implements AsyncIterable<SDKUserMessage> {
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

type SystemInit = Extract<SDKMessage, { type: "system"; subtype: "init" }>;

/** What a session reported about itself at startup. Used to prove isolation. */
export function sessionInfo(message: SystemInit): SessionInfo {
  return {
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

/** The text blocks of an assistant message, joined. */
export function textOf(message: Extract<SDKMessage, { type: "assistant" }>): string {
  return message.message.content
    .flatMap((block) => (block.type === "text" ? [block.text] : []))
    .join("");
}
