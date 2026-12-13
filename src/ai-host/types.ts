// The AI host's public interface. Pure types: safe to import from the renderer.
import type { PlayerNotes, Subconcept } from "../content/schema";
import type { Grade } from "./grade";

/** Result of looking for the local Claude Code install. */
export type ClaudeStatus =
  | { state: "missing"; searched: string[] }
  | { state: "outdated"; path: string; version: string; minVersion: string }
  | { state: "logged_out"; path: string; version: string }
  | { state: "error"; path: string; message: string }
  | {
      state: "ready";
      path: string;
      version: string;
      authMethod: string;
      subscriptionType: string | null;
    };

export type ReadyClaude = Extract<ClaudeStatus, { state: "ready" }>;

export interface TranscriptTurn {
  role: "examiner" | "player";
  text: string;
}

/** What the examiner session reported about itself at startup. Used to prove isolation. */
export interface SessionInfo {
  claudeCodeVersion: string;
  model: string;
  tools: string[];
  mcpServers: string[];
  plugins: { name: string; path: string }[];
  skills: string[];
  apiKeySource: string;
  cwd: string;
}

/** Events a running match emits, in order. */
export type MatchEvent =
  | { type: "examiner_delta"; text: string }
  | { type: "examiner_message"; text: string }
  | { type: "awaiting_answer"; answersGiven: number; maxAnswers: number }
  | { type: "grading" }
  | { type: "graded"; grade: Grade }
  | { type: "failed"; message: string };

export interface MatchResult {
  transcript: TranscriptTurn[];
  grade: Grade;
  endedBy: "examiner" | "answer_limit";
  session: SessionInfo;
  costUsd: { examiner: number; judge: number };
  durationMs: number;
}

export interface MatchInput {
  subconcept: Subconcept;
  notes: PlayerNotes;
  onEvent: (event: MatchEvent) => void;
}

export interface MatchSession {
  readonly id: string;
  /** Sends the player's answer. Only valid after an `awaiting_answer` event. */
  submitAnswer(text: string): void;
  /** Stops the match. `done` then rejects. */
  abort(): void;
  /** Resolves with the graded result, or rejects if the match fails or is aborted. */
  readonly done: Promise<MatchResult>;
}

export interface AiHost {
  /** Finds `claude`, reads its version and login state. Never throws. */
  detect(): Promise<ClaudeStatus>;
  /** Runs one recall match through the given install. */
  startMatch(claude: ReadyClaude, input: MatchInput): MatchSession;
}
