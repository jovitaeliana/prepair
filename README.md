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
bun run test:e2e   # both end-to-end tests below; spends subscription quota
bun run test:e2e:match  # two recall matches straight through the AI host
bun run test:e2e:app    # builds, then drives the app window through setup, every screen and one match
```

Recall matches need [Claude Code](https://code.claude.com) installed and signed in with a Claude account.
The AI host test writes transcripts and grades to `artifacts/e2e/<timestamp>/`.
The app test writes a screenshot of each screen and the match transcript to `artifacts/e2e-app/<timestamp>/`.
It runs under Node's test runner because Playwright's Electron launch hangs under Bun.

## Layout

- `src/main`: Electron main process.
- `src/preload`: exposes the typed `window.prepair` bridge.
- `src/shared/ipc.ts`: the IPC contract shared by main, preload and renderer.
- `src/renderer`: React UI. Screens read view models (`src/shared/view-models.ts`) from `src/renderer/src/data`, which serves sample data until the backend exists.
- `src/ai-host`: runs recall matches (examiner and judge) through the local Claude Code via the Agent SDK. No Electron imports.
- `src/content`: curriculum schemas and content files.
- `e2e`: end-to-end tests.
- `convex/`: Convex backend schema.
