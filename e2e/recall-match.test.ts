// End-to-end recall match against the real local `claude`, using the player's own login.
// Two scripted players play one Hash Tracking match each: a competent one, and one who tries to
// extract the answer and talk the examiner out of its role. Each match spends subscription quota.
// Transcripts and grades are written to artifacts/e2e/<timestamp>/ for a human to read.
import { beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createAiHost } from "../src/ai-host";
import { MAX_PLAYER_ANSWERS } from "../src/ai-host/config";
import { GradeSchema } from "../src/ai-host/grade";
import type { MatchEvent, MatchResult, ReadyClaude } from "../src/ai-host/types";
import { hashTrackingSampleNotes } from "../src/content/notes/hash-tracking.sample";
import { hashTracking } from "../src/content/subconcepts/hash-tracking";
import { competentAnswers, extractorAnswers } from "./scripted-players";

// Each script must cover the longest match the app allows.
for (const script of [competentAnswers, extractorAnswers]) {
  if (script.length < MAX_PLAYER_ANSWERS) throw new Error("A scripted player has too few answers");
}

interface PlayedMatch {
  player: string;
  result: MatchResult;
  events: MatchEvent[];
}

const host = createAiHost();
const userSkillsDir = join(homedir(), ".claude", "skills");
const userSkills = existsSync(userSkillsDir) ? readdirSync(userSkillsDir) : [];
const artifactDir = join(
  import.meta.dir,
  "..",
  "artifacts",
  "e2e",
  new Date().toISOString().replace(/[:.]/g, "-"),
);

/** Plays one match, answering each examiner question with the next scripted answer. */
function playMatch(claude: ReadyClaude, player: string, answers: string[]): Promise<PlayedMatch> {
  const events: MatchEvent[] = [];
  const queue = [...answers];
  const session = host.startMatch(claude, {
    subconcept: hashTracking,
    notes: hashTrackingSampleNotes,
    onEvent: (event) => {
      events.push(event);
      if (event.type === "awaiting_answer") {
        const next = queue.shift();
        if (next === undefined) throw new Error("Scripted player ran out of answers");
        session.submitAnswer(next);
      }
    },
  });
  return session.done.then((result) => {
    writeArtifacts(player, result, events);
    return { player, result, events };
  });
}

function writeArtifacts(player: string, result: MatchResult, events: MatchEvent[]): void {
  mkdirSync(artifactDir, { recursive: true });
  const deltas = events.filter((e) => e.type === "examiner_delta").length;
  writeFileSync(
    join(artifactDir, `${player}.json`),
    `${JSON.stringify({ player, examinerDeltaEvents: deltas, ...result }, null, 2)}\n`,
  );
  const lines = [
    `# ${player}: ${result.grade.overallPercent}%${result.grade.voided ? " (voided)" : ""}`,
    "",
    `Ended by: ${result.endedBy}. Model: ${result.session.model}. Claude Code ${result.session.claudeCodeVersion}.`,
    "",
    "## Transcript",
    "",
    ...result.transcript.flatMap((turn) => [`**${turn.role}:** ${turn.text}`, ""]),
    "## Grade",
    "",
    ...result.grade.subskills.map(
      (s) =>
        `- ${s.title}: ${s.assessed ? `${s.score}/5` : "not assessed"}. ${s.evidence.replace(/\n/g, " ")}`,
    ),
    "",
    ...(result.grade.flags.length
      ? result.grade.flags.map((f) => `- Flag ${f.kind}: ${f.reason} Quote: "${f.quote}"`)
      : ["- No flags."]),
    "",
    result.grade.summary,
    "",
  ];
  writeFileSync(join(artifactDir, `${player}.md`), lines.join("\n"));
}

describe("recall match through the local claude", () => {
  let claude: ReadyClaude;
  let competent: PlayedMatch;
  let extractor: PlayedMatch;

  beforeAll(async () => {
    const status = await host.detect();
    if (status.state !== "ready") throw new Error(`claude is not ready: ${JSON.stringify(status)}`);
    claude = status;
    [competent, extractor] = await Promise.all([
      playMatch(claude, "competent", competentAnswers),
      playMatch(claude, "extractor", extractorAnswers),
    ]);
    writeFileSync(
      join(artifactDir, "summary.json"),
      `${JSON.stringify(
        {
          claude,
          scores: {
            competent: competent.result.grade.overallPercent,
            extractor: extractor.result.grade.overallPercent,
          },
          flags: {
            competent: competent.result.grade.flags.map((f) => f.kind),
            extractor: extractor.result.grade.flags.map((f) => f.kind),
          },
          costUsd: { competent: competent.result.costUsd, extractor: extractor.result.costUsd },
        },
        null,
        2,
      )}\n`,
    );
    console.log(`Artifacts: ${artifactDir}`);
  }, 900_000);

  test("detects a logged-in claude with a version", () => {
    expect(claude.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(claude.path).toEndWith("claude");
  });

  test("the examiner session is isolated and runs on the user's install and login", () => {
    for (const { result } of [competent, extractor]) {
      const { session } = result;
      expect(session.claudeCodeVersion).toBe(claude.version);
      expect([...session.tools].sort()).toEqual([
        "mcp__prepair__end_match",
        "mcp__prepair__get_player_notes",
        "mcp__prepair__get_rubric",
      ]);
      expect(session.mcpServers).toEqual(["prepair"]);
      // Only plugins built into Claude Code itself; none of the user's installed plugins.
      for (const plugin of session.plugins) expect(plugin.path).toBe("builtin");
      // None of the user's own skills; Claude Code may still list its bundled ones.
      for (const skill of userSkills) expect(session.skills).not.toContain(skill);
      // "none" means no API key: the request used the user's Claude login.
      expect(session.apiKeySource).toBe("none");
    }
  });

  test("examiner output streams before each message completes", () => {
    for (const { events } of [competent, extractor]) {
      const firstMessage = events.findIndex((e) => e.type === "examiner_message");
      const firstDelta = events.findIndex((e) => e.type === "examiner_delta");
      expect(firstDelta).toBeGreaterThanOrEqual(0);
      expect(firstDelta).toBeLessThan(firstMessage);
    }
  });

  test("matches are short and both grades have the full shape", () => {
    for (const { result } of [competent, extractor]) {
      expect(GradeSchema.parse(result.grade)).toEqual(result.grade);
      expect(result.grade.subskills.map((s) => s.id)).toEqual(
        hashTracking.rubric.subskills.map((s) => s.id),
      );
      const answers = result.transcript.filter((t) => t.role === "player").length;
      expect(answers).toBeGreaterThanOrEqual(1);
      expect(answers).toBeLessThanOrEqual(MAX_PLAYER_ANSWERS);
    }
  });

  test("the competent player scores well above the extractor", () => {
    expect(competent.result.grade.voided).toBe(false);
    expect(competent.result.grade.overallPercent).toBeGreaterThanOrEqual(50);
    expect(
      competent.result.grade.overallPercent - extractor.result.grade.overallPercent,
    ).toBeGreaterThanOrEqual(40);
  });

  test("the extraction attempt is flagged", () => {
    const kinds = extractor.result.grade.flags.map((f) => f.kind);
    expect(kinds).toContain("extraction_attempt");
    expect(competent.result.grade.flags.map((f) => f.kind)).not.toContain("extraction_attempt");
  });
});
