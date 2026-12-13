/** The model for every AI call: examiner and judge. Change it here and nowhere else. */
export const CLAUDE_MODEL = "claude-opus-5-5";

/** Oldest Claude Code that supports every SDK option the AI host passes (mcpServers over initialize). */
export const MIN_CLAUDE_VERSION = "2.1.326";

/**
 * Most answers a player may give. The examiner's prompt tells it to end the match after this
 * many, and the app ends the match itself if the examiner does not.
 */
export const MAX_PLAYER_ANSWERS = 6;
