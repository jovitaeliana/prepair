// End-to-end test of the built app through its window, using the player's own `claude` login.
// It goes through first-run setup, visits every sidebar screen and the Hash Tracking subconcept
// page, checks back and forward and both collapsible sidebars, then plays one real recall match
// in the right panel to a graded result. One match spends subscription quota.
// Screenshots of each screen and the match transcript go to artifacts/e2e-app/<timestamp>/.
//
// Runs under Node's test runner, not Bun: Playwright's Electron launch hangs under Bun.
// Run with `bun run test:e2e:app`, which builds first.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { _electron, type ElectronApplication, type Page } from "playwright-core";

const root = join(import.meta.dirname, "..");
const artifactDir = join(
  root,
  "artifacts",
  "e2e-app",
  new Date().toISOString().replace(/[:.]/g, "-"),
);
// A fresh profile, so first-run setup shows and the player's real app data is untouched.
const userDataDir = mkdtempSync(join(tmpdir(), "prepair-e2e-"));
const playerName = "Ada";

// A competent player. The answers cannot see the questions, so each covers the ground an
// examiner for Hash Tracking tends to probe, in roughly the order it probes it.
const answers = [
  'A set. The statement asks "have I seen this value before?" once per element, which is a membership question, and a set answers it in O(1) on average. Words like "appears twice", "contains duplicate" or "appears in both" are the trigger.',
  "A set hashes x to find its bucket and only compares with the few keys there, so a lookup is O(1) on average. A list compares x with every element in turn, O(n). The O(1) is average, not worst case: many collisions degrade it. The set also costs O(n) extra space.",
  "For each x: if x is in seen, return True; otherwise add x. The check must come before the add, or every element finds itself and the function returns True on [1, 2, 3]. Returning at the first repeat exits early.",
  "For an intersection with unique output I build a set from the smaller list and scan the other, collecting hits into a result set. If duplicates must be kept, as in Intersection of Two Arrays II, a set loses multiplicity, so I use a Counter and decrement it on each match.",
  "Brute force compares every pair, O(n^2) time and O(1) space. Sorting and comparing neighbours is O(n log n) time with little extra space, which I would pick when memory is tight or the input is already sorted. Hashing is O(n) average time and O(n) space.",
  "A set is not enough when I need counts or positions: counts need a Counter, positions need a dict from value to index. Keys must be hashable, so a tuple can go in a set but a list cannot. Edge cases: empty input and a single element return False.",
];

let app: ElectronApplication;
let page: Page;
let shot = 0;

async function launch(): Promise<Page> {
  app = await _electron.launch({
    // sRGB screenshots, so their colours compare directly with the mock's.
    args: [root, `--user-data-dir=${userDataDir}`, "--force-color-profile=srgb"],
    cwd: root,
  });
  const window = await app.firstWindow();
  // The mocks were captured at 1280 by 800.
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0]?.setContentSize(1280, 800),
  );
  await window.waitForLoadState("domcontentloaded");
  return window;
}

/** Saves a numbered screenshot of the whole window. */
async function capture(name: string): Promise<void> {
  shot += 1;
  // Large character art decodes after layout; wait so it is in the picture.
  await page.waitForFunction(() => [...document.images].every((img) => img.complete));
  await page.screenshot({
    path: join(artifactDir, `${String(shot).padStart(2, "0")}-${name}.png`),
  });
}

async function heading(name: string): Promise<void> {
  await page.getByRole("heading", { level: 1, name, exact: true }).waitFor();
}

async function nav(name: string): Promise<void> {
  await page.getByRole("navigation", { name: "Main" }).getByRole("button", { name }).click();
  await heading(name);
}

before(async () => {
  mkdirSync(artifactDir, { recursive: true });
  page = await launch();
});

after(async () => {
  await app?.close();
  rmSync(userDataDir, { recursive: true, force: true });
  console.log(`Artifacts: ${artifactDir}`);
});

test("first-run setup", async () => {
  await heading("Claude Code");
  // Detection is real: wait until it has reported a signed-in install.
  await page.getByText("Signed in", { exact: true }).waitFor({ timeout: 30_000 });
  await capture("setup-claude-code");
  await page.getByRole("button", { name: "Next" }).click();

  await heading("Pick a character");
  await page.getByRole("radio", { name: "Crab" }).click();
  await page.getByLabel("Display name").fill(playerName);
  await capture("setup-character");
  await page.getByRole("button", { name: "Next" }).click();

  await heading("Pair with a friend");
  await capture("setup-pair");
  await page.getByRole("button", { name: "Next" }).click();

  await heading("Placement");
  await capture("setup-placement");
  await page.getByRole("button", { name: "Skip for now" }).click();

  await heading("Today");
  const sidebar = page.getByRole("navigation", { name: "Main" });
  await sidebar.getByText(playerName, { exact: true }).waitFor();
  await sidebar.getByText("Claude Code ready").waitFor();
});

test("every sidebar screen", async () => {
  await capture("today");
  await nav("Ladder");
  await capture("ladder");
  await page.getByRole("button", { name: "System design" }).click();
  await capture("ladder-system-design");
  await page.getByRole("button", { name: "DSA", exact: true }).click();
  await nav("Pair");
  await capture("pair");
  await nav("Profile");
  assert.equal(await page.getByLabel("Display name").inputValue(), playerName);
  await capture("profile");
  // Exactly one sidebar entry is current at a time.
  assert.equal(await page.locator('nav [aria-current="page"]').count(), 1);
});

test("subconcept page and its primer stepper", async () => {
  await nav("Ladder");
  await page.getByRole("button", { name: /Hash Tracking/ }).click();
  await heading("Hash Tracking");
  // The page opens on the current step.
  await page.getByRole("button", { name: "Start recall match" }).waitFor();
  await capture("subconcept-recall");

  await page.getByRole("tab", { name: "Primer" }).click();
  const counter = page.getByTestId("frame-counter");
  const first = await counter.textContent();
  assert.match(first ?? "", /^1 \/ \d+$/);
  const total = Number(first?.split("/")[1]);
  // Nothing plays on its own.
  await page.waitForTimeout(1500);
  assert.equal(await counter.textContent(), first);
  assert.equal(await page.getByRole("button", { name: "Back" }).isDisabled(), true);
  for (let i = 1; i < total; i++) await page.getByRole("button", { name: "Forward" }).click();
  assert.equal(await counter.textContent(), `${total} / ${total}`);
  assert.equal(await page.getByRole("button", { name: "Forward" }).isDisabled(), true);
  await page.getByRole("button", { name: "Back" }).click();
  await capture("subconcept-primer");

  await page.getByRole("tab", { name: "Subproblem drills" }).click();
  await capture("subconcept-drills");
  await page.getByRole("tab", { name: "Notes" }).click();
  await capture("subconcept-notes");
  // Steps after the current one stay locked.
  assert.equal(await page.getByRole("tab", { name: "Spaced review" }).isDisabled(), true);
});

test("back, forward and the collapsible sidebar", async () => {
  const sidebar = page.getByRole("navigation", { name: "Main" });
  // Back returns to the page the player came from; forward undoes it.
  await page.getByRole("button", { name: "Previous page" }).click();
  await heading("Ladder");
  await page.getByRole("button", { name: "Next page" }).click();
  await heading("Hash Tracking");

  // The sidebar folds to an icon rail, which still navigates, and unfolds again.
  await sidebar.getByRole("button", { name: "Collapse sidebar" }).click();
  await sidebar.getByRole("button", { name: "Expand sidebar" }).waitFor();
  assert.equal(await sidebar.getByText(playerName, { exact: true }).count(), 0);
  await sidebar.getByRole("button", { name: "Pair" }).click();
  await heading("Pair");
  await capture("rail");
  await page.getByRole("button", { name: "Previous page" }).click();
  await heading("Hash Tracking");
  await sidebar.getByRole("button", { name: "Expand sidebar" }).click();
  await sidebar.getByText(playerName, { exact: true }).waitFor();
});

test("one real recall match in the right panel, to a graded result", async () => {
  const sidebar = page.getByRole("navigation", { name: "Main" });
  await page.getByRole("tab", { name: "Recall match" }).click();
  await page.getByRole("button", { name: "Start recall match" }).click();
  const panel = page.getByRole("complementary", { name: "Recall match" });
  await panel.waitFor();
  // The page stays beside the match, and the sidebar folds to a rail to make room.
  await heading("Hash Tracking");
  await sidebar.getByRole("button", { name: "Expand sidebar" }).waitFor();
  // Closed book: the notes step is locked during the match; the primer stays readable.
  assert.equal(await page.getByRole("tab", { name: "Notes" }).isDisabled(), true);
  assert.equal(await page.getByRole("tab", { name: "Primer" }).isDisabled(), false);

  const match = page.getByTestId("match");
  const readTranscript = () =>
    page
      .locator("[data-role]")
      .evaluateAll((nodes) =>
        nodes.map((n) => ({ role: n.getAttribute("data-role") ?? "", text: n.textContent ?? "" })),
      );
  const queue = [...answers];
  let transcript: { role: string; text: string }[] = [];
  let first = true;
  for (;;) {
    await page
      .locator(
        '[data-phase="answering"], [data-phase="grading"], [data-phase="failed"], [data-testid="match-result"]',
      )
      .waitFor({ timeout: 300_000 });
    if (await page.getByTestId("match-result").count()) break;
    const phase = await match.getAttribute("data-phase");
    // The result replaces the panel, so the transcript is read while the judge works.
    transcript = await readTranscript();
    if (phase === "grading") {
      await page
        .locator('[data-testid="match-result"], [data-phase="failed"]')
        .waitFor({ timeout: 300_000 });
      break;
    }
    if (phase !== "answering") break;
    if (first) {
      first = false;
      // The panel collapses to a strip and back without ending the match.
      await panel.getByRole("button", { name: "Hide match" }).click();
      await panel.getByRole("button", { name: "Show match" }).waitFor();
      await capture("match-collapsed");
      await panel.getByRole("button", { name: "Show match" }).click();
      // Other pages stay reachable while the match runs, and back returns to the subconcept.
      await sidebar.getByRole("button", { name: "Today" }).click();
      await heading("Today");
      assert.equal(await match.getAttribute("data-phase"), "answering");
      await page.getByRole("button", { name: "Previous page" }).click();
      await heading("Hash Tracking");
      await page.getByRole("tab", { name: "Primer" }).click();
    }
    const answer = queue.shift();
    assert.ok(answer, "the examiner asked more questions than the app allows");
    await panel.getByText(`Answer ${answers.length - queue.length} of `).waitFor();
    await page.getByLabel("Your answer").fill(answer);
    if (queue.length === answers.length - 1) await capture("match");
    await page.getByRole("button", { name: "Send answer" }).click();
    await page.locator('[data-phase="examiner"], [data-phase="grading"]').waitFor();
  }

  const failed = await page.getByTestId("match-error").count();
  const error = failed ? await page.getByTestId("match-error").textContent() : null;
  await heading("Recall match result");
  assert.equal(failed, 0, `match failed: ${error}`);
  // The match is over: the panel is gone and the sidebar unfolds again.
  assert.equal(await panel.count(), 0);
  await sidebar.getByRole("button", { name: "Collapse sidebar" }).waitFor();
  await capture("result");

  const percent = (await page.getByTestId("grade-percent").textContent()) ?? "";
  // Title, score and evidence of each subskill.
  const rows = await page.getByTestId("subskill-grade").evaluateAll((nodes) =>
    nodes.map((n) =>
      [...n.children]
        .map((c) => c.textContent?.trim())
        .filter(Boolean)
        .join(" | "),
    ),
  );
  writeFileSync(
    join(artifactDir, "transcript.md"),
    [
      `# Recall match: Hash Tracking, ${percent}`,
      "",
      ...transcript.flatMap((turn) => [`**${turn.role}:** ${turn.text}`, ""]),
      "## Grade",
      "",
      ...rows.map((row) => `- ${row}`),
      "",
    ].join("\n"),
  );

  assert.match(percent, /^\d{1,3}%$/);
  assert.ok(rows.length >= 1, "the result lists a score per subskill");
  assert.ok(transcript.some((t) => t.role === "examiner"));
  assert.ok(transcript.some((t) => t.role === "player"));

  // Back from the result returns to the subconcept page the match ran beside.
  await page.getByRole("button", { name: "Previous page" }).click();
  await heading("Hash Tracking");
  await page.getByRole("button", { name: "Next page" }).click();
  await page.getByRole("button", { name: "Back to Today" }).click();
  await heading("Today");
});

test("setup is remembered across launches", async () => {
  await app.close();
  page = await launch();
  await heading("Today");
  await page.getByRole("navigation", { name: "Main" }).getByText(playerName).waitFor();
});
