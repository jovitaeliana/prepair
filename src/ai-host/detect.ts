import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { z } from "zod";
import { MIN_CLAUDE_VERSION } from "./config";
import { claudeEnv } from "./env";
import type { ClaudeStatus } from "./types";

const WINDOWS = process.platform === "win32";
/**
 * On Windows only the native installer's claude.exe is used. An npm install's claude.cmd is
 * skipped: Node cannot start a .cmd file without a shell.
 */
const BINARY = WINDOWS ? "claude.exe" : "claude";

/**
 * Where `claude` is looked for, in order: PATH first, then the usual install locations.
 * An app opened from Finder gets a minimal PATH, so the fixed locations matter.
 */
function candidatePaths(): string[] {
  const home = homedir();
  const fromPath = (process.env.PATH ?? "")
    .split(delimiter)
    .filter(Boolean)
    .map((dir) => join(dir, BINARY));
  const usual = WINDOWS
    ? [join(home, ".local", "bin", BINARY)]
    : [
        join(home, ".local", "bin", BINARY),
        join(home, ".claude", "local", BINARY),
        "/opt/homebrew/bin/claude",
        "/usr/local/bin/claude",
        join(home, ".bun", "bin", BINARY),
        join(home, ".npm-global", "bin", BINARY),
      ];
  return [...new Set([...fromPath, ...usual])];
}

/** True for an executable file. A directory named `claude` on PATH does not count. */
async function isExecutable(path: string): Promise<boolean> {
  try {
    await access(path, constants.X_OK);
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

interface RunOutput {
  stdout: string;
  stderr: string;
  failed: boolean;
}

/** Runs the binary and returns its output even when it exits non-zero. */
function run(path: string, args: string[], configDir: string | null): Promise<RunOutput> {
  return new Promise((resolve) => {
    execFile(
      path,
      args,
      { env: claudeEnv(configDir), timeout: 20_000, encoding: "utf8" },
      (error, stdout, stderr) => resolve({ stdout, stderr, failed: error !== null }),
    );
  });
}

/** Compares dotted numeric versions. */
function versionAtLeast(version: string, min: string): boolean {
  const a = version.split(".").map(Number);
  const b = min.split(".").map(Number);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff > 0;
  }
  return true;
}

const AuthStatusSchema = z.object({
  loggedIn: z.boolean(),
  authMethod: z.string().optional(),
  subscriptionType: z.string().nullish(),
  email: z.string().nullish(),
});

/** True for an existing directory. */
async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Finds `claude` and checks its version and sign-in, in `configDir` (CLAUDE_CONFIG_DIR) or, when
 * null, Claude Code's default folder. A chosen folder that no longer exists is reported, not
 * passed on: Claude Code would make a new, signed-out one in its place.
 */
export async function detectClaude(configDir: string | null): Promise<ClaudeStatus> {
  if (configDir && !(await isDirectory(configDir))) return { state: "folder_missing", configDir };
  const searched = candidatePaths();
  let path: string | undefined;
  for (const candidate of searched) {
    if (await isExecutable(candidate)) {
      path = candidate;
      break;
    }
  }
  if (!path) return { state: "missing", searched };

  // Run version and auth checks together so detection finishes in one round trip.
  const [versionOut, authOut] = await Promise.all([
    run(path, ["--version"], configDir),
    run(path, ["auth", "status", "--json"], configDir),
  ]);
  const version = /^(\d+\.\d+\.\d+)/.exec(versionOut.stdout.trim())?.[1];
  if (!version) {
    return {
      state: "error",
      path,
      message: `Could not read the version: ${(versionOut.stderr || versionOut.stdout).trim()}`,
    };
  }
  if (!versionAtLeast(version, MIN_CLAUDE_VERSION)) {
    return { state: "outdated", path, version, minVersion: MIN_CLAUDE_VERSION };
  }

  // `claude auth status` prints JSON whether or not the user is logged in.
  let auth: z.infer<typeof AuthStatusSchema>;
  try {
    auth = AuthStatusSchema.parse(JSON.parse(authOut.stdout));
  } catch {
    return {
      state: "error",
      path,
      message: `Could not read the login state: ${(authOut.stderr || authOut.stdout).trim()}`,
    };
  }
  if (!auth.loggedIn) return { state: "logged_out", path, version, configDir };
  return {
    state: "ready",
    path,
    version,
    authMethod: auth.authMethod ?? "unknown",
    subscriptionType: auth.subscriptionType ?? null,
    email: auth.email ?? null,
    configDir,
  };
}
