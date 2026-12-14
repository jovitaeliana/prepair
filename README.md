<img src="assets/icon.svg" width="64" height="64" alt="">

# prepair

A ranked interview prep ladder for a pair of players.
macOS desktop app (Electron, React, Convex).

## Run

Requires [Bun](https://bun.sh).

```sh
bun install        # also downloads the Electron binary
bun run dev        # app with hot reload
bun run build      # bundle main, preload and renderer into out/
bun run start      # build, then launch the built app
bun run typecheck
bun run lint       # Biome lint and format check; `bun run format` fixes
bun run test:e2e   # runs drills and host in parallel, then app, then pair; spends subscription quota
bun run test:e2e:drills # the drill engine over every content item, plus its failure modes (about 1.5 to 2 min)
bun run test:e2e:host   # two recall matches and one assistant question straight through the AI host
bun run test:e2e:app    # builds, then drives the app window: setup, every screen, the sidebar, drills, one match
bun run test:e2e:pair   # builds, then two app windows pair and sync over a local Convex backend
```

The app keeps the player's notes as Markdown files in `~/Documents/prepair`, or in `PREPAIR_NOTES_DIR` when that is set.
On start it checks in the background that every curriculum note and index exists, which needs only the curriculum map.
Only when one is missing does it load the content and write the missing files; it never rewrites an existing file.
Every notes IPC call waits for that to finish.

Recall matches need [Claude Code](https://code.claude.com) installed and signed in with a Claude account.
The AI host test writes transcripts and grades to `artifacts/e2e/<timestamp>/`.
The app test uses a temporary notes folder and a fresh attempt log, plays an item of every drill kind (free-text parts go to the real judge), checks the sidebar notes and assistant, and writes a screenshot of each distinct screen and state, the match transcript and the assistant transcript to `artifacts/e2e-app/<timestamp>/`.
It runs under Node's test runner because Playwright's Electron launch hangs under Bun.
The pair test starts the open-source Convex backend binary on free ports with a temporary database (downloading it into the Convex CLI's cache the first time), pushes `convex/` to it, runs two app instances with separate user data folders, and deletes the backend when done.
Player A connects through a TCP proxy the test cuts to play offline.
It writes screenshots of both windows, the server's attempt rows and `result.json` to `artifacts/e2e-pair/<timestamp>/`.

## Drill engine

`src/drill-host` makes every drill, exercise and question of a content file playable.
It runs in the main process with no Electron imports; `src/main/drills.ts` exposes it over IPC.
Python runs in Pyodide (Python 3.14) in worker threads, so player code never blocks the window.
The Python pool boots only when a DSA subconcept's drills are opened or Python code runs, never on launch or for `getDrillCompletion` / `getDrillCompletions`.
Every graded submission gets a fresh interpreter, started from a memory snapshot in about 50 to 120 ms, with two spares kept waiting so a first submit or a Run followed by Submit rarely waits on a restore; the snapshot is cached on disk under `userData` with a checksum and rebuilt automatically if Pyodide, the harness, the hash seed or the runtime changes, or if the file is missing or corrupt.
Each hidden test has 2 s; a scratch run or a changed program has 10 s; output past 64 KiB is dropped.

Answer keys stay in main.
`getDrills` returns views with no answers; recorded answers, explanations and the reference solution arrive only in the `AttemptResult` of a submission, in `reveal` and in each part's `recorded`.
Hidden tests never reach the player's interpreter with their expected value: it reports what the call returned, and the comparison runs in a separate interpreter.

### How the renderer calls it

All types come from `src/shared/ipc.ts`, which re-exports `src/drill-host/types.ts`.

1. `getDrills(subconceptId)` gives `{ items: ItemView[] }` in content order.
   Each view has a `ref` (`{ section, id }`) that every other call takes.
2. Show the item by its `kind`, collect an `Answer` of the same kind, and call `submitDrillAttempt({ subconceptId, ref, answer, durationMs })`.
   `durationMs` is the time the player spent, measured by the page.
3. Show the `AttemptResult`: `score`, one `PartResult` per checkpoint, test, statement, cell or field (`right`, `partial`, `wrong` or `unmarked`, with `feedback` and the `recorded` answer), then `reveal`.
4. `getDrillCompletion(subconceptId)` (or `getDrillCompletions(subconceptIds)` for a batch) gives attempts, best score and completion per item, from the attempt log.

The drill pane (`src/renderer/src/components/Drill.tsx`, with the attempt in progress in `src/renderer/src/drill.ts`) is this client.
A drill, exercise or question row is complete once some attempt at it scored every part right (`completed`); an attempt with an unmarked part never completes it.
Section percentages, the header total, "Continue", the recall match unlock and the notes nudge follow from that; the row shows the best score.

Per kind:

- `trace`: one text box per checkpoint; `input` says what it takes (`output`, `value`, `count`, `exception`, `exception-line` or free `text`).
  Send `{ kind: "trace", checkpoints: string[] }`, with "" for unanswered.
  An empty `output` answer means "prints nothing".
  A `value` is compared as Python prints it, and also taken as people write it in words: `count = 2`, `i = 3, count = 2`, `5 and 3`, or bare words for strings.
  A wrong value gets one plain reason (not a value, a list for a tuple, an int for a float), and the result gives the recorded value as Python prints it (`recordedValue`) beside the recorded prose.
  `exception-line` checks the line too, as in `IndexError, line 4`; exception names ignore case.
- `predict`: the outcome (`prints` with stdout, or `raises` with the exception and what printed first, or null for unanswered), then one answer per follow-up.
  A follow-up with `asks: "outcome"` comes with its `edit`: show the changed program and take an outcome.
  One with `asks: "edit"` takes `{ kind: "edit", line, replacement, file? }`, which the engine runs; it may replace one line, or as many as the recorded change has.
  The replacement's shared indentation is replaced by the old line's (`src/drill-host/edit.ts`, which the pane uses too), so it may be typed bare or as the listing shows it.
- `code`: an editor seeded with `starter`; send `{ kind: "code", program }`.
  The result's `code.tests` says per hidden test whether it passed, what it printed and the error, and for a wrong value what the solution returned, never its input or expected value.
- `trigger`: pick one of `options` per statement.
  When `words` is true, also ask for the deciding words: a short phrase from the statement, not the whole statement.
- `table`: one cell per column per row; `choice` columns are pickers.
  Send `{ kind: "table", rows: Record<columnId, string>[] }`.
  An `exact` cell may leave out what its column's label says (`3` for `ACK 3` under "ACK sent", `75 s` for 75 under "TTL left (s)"), and any way of writing no value (`-`, `nothing`, `no ACK`) matches a recorded `None`.
- `multipleChoice`: `options` come in a new random order on every `getDrills`; send the chosen option's text.
- `form` and `written`: free text, marked by the judge.

Judged parts (free text, judged cells and checkpoints, deciding words with no quoted phrase) go to the player's Claude Code in one request per attempt; a view with such a part has `judged: true`, and the pane does not submit it while Claude Code is not ready.
When Claude Code is not ready, or does not answer within 60 s, those parts come back `unmarked`, `complete` is false, and they count on neither side of the score.
An unmarked part carries no recorded answer, and the reveal leaves out what the judge marks against, so a player cannot copy it and submit it once the judge is back.
A partial answer marked against a list of points (written exercises, forms) earns the share of the points it covers.
The same answer to the same question is judged once per app session.

`runDrillCode({ subconceptId, ref, program, entry? })` is the Run button: ungraded and unlogged, for a code item, or for a trace or predict item after the player has submitted an attempt (before that it rejects).
`entry` is the file to run as `__main__`, main.py by default; the pane runs the file open in the editor.
One run at a time: a new run cancels the one before, and `cancelDrillRun()` cancels it; a cancelled run resolves with `cancelled: true`.
Runs have their own interpreter slot, so they never delay marking.

Attempts are appended to `drill-attempts.jsonl` in the app's user data folder, one JSON line each, never rewritten.
If a write fails, the result still comes back with `logged: false`, and the record is written with the next attempt.

Known differences from desktop CPython: Pyodide runs about 2x slower, and its 32-bit hashes iterate sets of strings, tuples and negative ints in another order.
`bun run test:e2e:drills` replays every recorded answer in the engine and lists any recorded value it does not reproduce, so run it after changing content.

## Rank, sync and pair

Rank comes from attempts, never from stored totals.
`src/shared/ladder.ts` holds every RR and rank rule as pure functions: `applyAttempt` turns one attempt into RR, rank, mastery and feed lines, and rank is that fold over a player's attempts in upload order.
The Convex functions and the app both import it, so they agree, and the rules can be retuned and replayed (`npx convex run attempts:recompute '{"player": "<id>"}'`).
Its tunable constants are at the top of the file.

Main keeps the ladder log, `ladder-attempts.jsonl` in the user data folder (`src/main/ladder.ts`): each drill engine attempt is copied in after it is marked (and on start, any the log lacks), and each recall match is written when the judge grades it.
The player's own rank, RR today and activity are folded from this log, so they show with no account and no network.

`src/main/sync.ts` owns the Convex connection; the renderer never sees the server or the device secret, and its CSP stays `'self'`.
An account is a random device secret, kept encrypted with Electron `safeStorage` in `account.json`, and a recovery code that is shown once; the server keeps only SHA-256 hashes of both.
When the OS keychain is unavailable, no account is made; when it cannot unlock a saved one, the sync state is `locked`, the app plays solo, and only the recovery code replaces the account.
The ladder log is the outbox: attempts upload in log order in batches of 50, and `sync.json` records how many the server has confirmed.
Each attempt carries an id made on the device, and the server skips one it already has, so a retry or a crash between upload and cursor write never counts twice.
The server orders a player's attempts by arrival (`seq`) and dates each at the device's time, but never later than its own.
Main pushes a `LadderSnapshot` to the renderer on every change (`ladderChanged`); the partner's standing and feed come from a live `pairs.view` query.

Until the player has an account and a partner, the app is solo and the partner shown is sample data.
The screens for making an account, inviting, joining, the recovery code and sync state wait on a pick of the mocks in `design/mocks/pair/`; meanwhile `createAccount`, `createInvite`, `joinPair`, `recoverAccount` and `updateAccount` are typed IPC calls.

Convex (`convex/`): `players`, `groups`, `memberships`, `invites`, `attempts` and `activity`.
Public functions: `accounts.create`, `accounts.recover`, `accounts.update`, `pairs.createInvite`, `pairs.join`, `pairs.view`, `attempts.submit`, `attempts.mine`; `attempts.recompute` is internal.
Every public function but `create` and `recover` proves who calls it with the device secret.
Grades come from the player's machine and are not re-graded on the server, which is accepted for two friends; the server checks shape, ownership and idempotency.

The deployment URL is `VITE_CONVEX_URL`, read when main is built (from `.env.local` in development).
A release build must be built with `VITE_CONVEX_URL` set to the production deployment's URL.
`PREPAIR_CONVEX_URL` overrides it when the app starts; the pair test uses it.
With neither, the app stays solo.

## Layout

- `src/main`: Electron main process. `notes.ts` owns the notes folder; `ladder.ts` the ladder log; `sync.ts` the account, upload and pair.
- `src/preload`: exposes the typed `window.prepair` bridge.
- `src/shared/ipc.ts`: the IPC contract shared by main, preload and renderer.
- `src/renderer`: React UI. Screens read view models (`src/shared/view-models.ts`) from `src/renderer/src/data`, which combines the page content main serves, the attempt log, the ladder snapshot, and sample data for what is not built yet.
  Content files never reach the renderer: main loads each content file lazily on demand, validates it with the schema on first use, projects the subconcept's page (`src/main/page.ts`), and serves drills, exercises and questions through the drill engine.
- `src/ai-host`: runs recall matches (examiner and judge) and the study assistant through the local Claude Code via the Agent SDK. No Electron imports.
- `src/drill-host`: the drill engine (see above). No Electron imports.
- `src/content`: curriculum schemas and content files.
- `e2e`: end-to-end tests.
- `src/shared/ladder.ts`: the RR and rank rules, shared by the app and the server.
- `convex/`: Convex schema and functions for accounts, pairs and the attempt log.
