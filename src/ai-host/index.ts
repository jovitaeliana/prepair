// The AI host: runs recall matches through the player's local Claude Code install.
// Plain Node, no Electron imports (enforced by Biome), so it can later run as a standalone
// companion process behind the same interface.
import { detectClaude } from "./detect";
import { startMatch } from "./match";
import type { AiHost } from "./types";

export function createAiHost(): AiHost {
  return { detect: detectClaude, startMatch };
}

export type * from "./types";
