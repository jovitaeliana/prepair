// The Claude Code configuration folder this computer runs Claude Code with, kept in
// userData/claude-folder.json. Null means Claude Code's own default (no CLAUDE_CONFIG_DIR).
// src/main/ai.ts reads it once at start and owns it after.
import { readFileSync } from "node:fs";
import { mkdir, rename, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { app } from "electron";
import { z } from "zod";

const SettingSchema = z.object({ configDir: z.string().min(1).nullable() });

/** Claude Code's default configuration folder, shown when none is chosen. */
export const DEFAULT_CLAUDE_FOLDER = join(homedir(), ".claude");

function settingPath(): string {
  return join(app.getPath("userData"), "claude-folder.json");
}

/** The saved folder, or null. Synchronous so the launch check can start with it at once. */
export function readClaudeFolder(): string | null {
  try {
    const parsed = SettingSchema.safeParse(JSON.parse(readFileSync(settingPath(), "utf8")));
    return parsed.success ? parsed.data.configDir : null;
  } catch {
    return null;
  }
}

export async function saveClaudeFolder(configDir: string | null): Promise<void> {
  const path = settingPath();
  await mkdir(app.getPath("userData"), { recursive: true });
  await writeFile(`${path}.tmp`, JSON.stringify({ configDir }), "utf8");
  await rename(`${path}.tmp`, path);
}

/** True for an existing directory. */
export async function isFolder(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}
