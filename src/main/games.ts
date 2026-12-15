// Ranked play behind the ranked channels: placement probes, promotion games and rank defences,
// and the due work of the subconcept loop (next-day reimplementations and spaced reviews).
// The rules live in src/shared/ladder.ts and the ladder log is the truth: a game is a start
// attempt (its parts, chosen from a seed by src/drill-host/game.ts) and an end attempt (every
// part's score), so it resumes from the log on any computer and its result folds the same on
// the server. Answers wait in game.json beside the active log until the game ends, and are all
// marked then, with one judge request. The clock is src/main/clock.ts.
import { createHash, randomInt, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { BrowserWindow } from "electron";
import { z } from "zod";
import { CURRICULUM_MAP } from "../content/map";
import { type Subconcept, TierSchema, TrackSchema } from "../content/schema";
import type { BatchEntry, DrillHost } from "../drill-host";
import { type Candidate, categoryOf, defenceItem, partTitle, planGame } from "../drill-host/game";
import {
  type ContentItem,
  contentItems,
  findItem,
  isJudged,
  publicView,
} from "../drill-host/items";
import { type Answer, AnswerSchema, ProgramAnswerSchema } from "../drill-host/types";
import { hasContent, subconceptContent } from "../shared/content";
import type {
  DueResult,
  GameResult,
  GameView,
  IpcHandlers,
  RankedItemView,
  RankedStatus,
  TrackRanked,
} from "../shared/ipc";
import {
  type Attempt,
  DEFENCE_WINDOW_MS,
  GAMES,
  type GameKind,
  gameBlocked,
  type LadderState,
  ladderAt,
  nextDropAt,
  type OpenGame,
  PASS_PERCENT,
  type PartScore,
  PLACEMENT_TIERS,
  REIMPLEMENT_DUE_DAYS,
  REIMPLEMENT_RR,
  REVIEW_FAIL_RR,
  REVIEW_INTERVALS_DAYS,
  systemDesignOpen,
  TRACKS,
} from "../shared/ladder";
import type { DueItem, Track } from "../shared/view-models";
import type { MainClaude } from "./ai";
import { daysBetween, nextDay, now } from "./clock";
import type { DueState, Ladder } from "./ladder";

type GameHandlers = Pick<
  IpcHandlers,
  | "getRanked"
  | "startGame"
  | "getGame"
  | "answerGamePart"
  | "runGameCode"
  | "finishGame"
  | "getGameResult"
  | "startDue"
  | "runDueCode"
  | "submitDue"
  | "markDropsSeen"
  | "markResultSeen"
>;

export interface Games {
  handlers: GameHandlers;
  /** Throws while a game is in progress: drills, recall matches and the assistant are closed. */
  assertNoGame(): void;
  /** The game in progress as last read, or null. */
  openGameId(): string | null;
  /** Recomputes ranked status and pushes rankedChanged if it changed. */
  changed(): void;
}

export interface GamesDeps {
  ladder: Ladder;
  engine: () => DrillHost;
  claude: MainClaude;
  /** True when this computer may write (solo, or the active computer). */
  canWrite: () => boolean;
  /** Throws on an inactive computer. */
  assertCanWrite: () => void;
}

const GameKindSchema = z.enum(["placement", "promotion", "defence"]) satisfies z.ZodType<GameKind>;
const SavedSchema = z.object({ gameId: z.string(), answers: z.array(AnswerSchema.nullable()) });
/** ranked-seen.json beside the active log: weekly drops up to this time have been shown. */
const SeenSchema = z.object({ dropsSeenAt: z.number() });
const TrackRankSchema = z.object({
  tier: TierSchema,
  subtier: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  rr: z.number(),
});
/** game-result.json beside the active log: the last game finished here, until it is seen. */
const ResultSchema = z.object({
  gameId: z.string(),
  kind: GameKindSchema,
  track: TrackSchema,
  tier: TierSchema,
  percent: z.number(),
  passed: z.boolean(),
  passPercent: z.number(),
  before: TrackRankSchema,
  after: TrackRankSchema,
  rrChange: z.number(),
  cooldownUntil: z.number().nullable(),
  nextProbe: TierSchema.nullable(),
  timedOut: z.boolean(),
  parts: z.array(
    z.object({
      category: z.enum(["trace", "trigger", "coding", "defence"]),
      title: z.string(),
      credit: z.number().nullable(),
      feedback: z.string().nullable(),
    }),
  ),
}) satisfies z.ZodType<GameResult>;

type FoldState = Omit<LadderState, "solved">;

/** The state as it stands now: weekly drops since the last attempt applied. */
const stateAt = (state: FoldState, at: number) => ladderAt({ ...state, solved: [] }, at);

/** The longest a timer may wait (setTimeout's limit). */
const MAX_TIMER_MS = 2 ** 31 - 1;

const hash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 16);

/** An item's view without its ref, under a title that names no subconcept or pattern. */
function rankedView(item: ContentItem, title: string): RankedItemView {
  const { ref: _ref, ...view } = publicView(item);
  return { ...view, title };
}

/** Shown for a part whose item a content update removed; it scores nothing either way. */
const missingView = (title: string): RankedItemView => ({
  kind: "written",
  title,
  prompt: ["This item is no longer in the curriculum, so this part is not marked."],
  judged: false,
});

/** A reimplementation's starting point: the same item, with a blank editor. */
function blankStarter(item: Extract<ContentItem, { kind: "code" }>): ContentItem {
  return {
    ...item,
    starter: typeof item.starter === "string" ? "" : item.starter.map((f) => ({ ...f, code: "" })),
  };
}

/** Problems a spaced review can serve from a subconcept: the items a game's coding part uses. */
const reviewPool = (s: Subconcept) => contentItems(s).filter((i) => categoryOf(i) === "coding");

/** Due work as main keeps it: what the renderer sees, and what it is marked against. */
interface DueWork {
  view: DueItem;
  subconcept: Subconcept;
  item: ContentItem;
  title: string;
}

export function openGames(deps: GamesDeps): Games {
  const { ladder, engine, claude } = deps;
  const contentByTrack = new Map<Track, Promise<Subconcept[]>>();
  const finishing = new Map<string, Promise<GameResult>>();
  const results = new Map<string, GameResult>();
  /** The open game's id as last read, for the synchronous assertNoGame. */
  let openId: string | null = null;
  let timer: NodeJS.Timeout | null = null;

  /** Every subconcept of the track with content, loaded once. */
  function trackContent(track: Track): Promise<Subconcept[]> {
    let found = contentByTrack.get(track);
    if (!found) {
      const ids = CURRICULUM_MAP[track]
        .flatMap((t) => t.patterns.flatMap((p) => p.subconcepts.map((s) => s.id)))
        .filter(hasContent);
      found = Promise.all(ids.map(subconceptContent)).then((all) =>
        all.filter((s): s is Subconcept => s !== null),
      );
      contentByTrack.set(track, found);
    }
    return found;
  }

  const savedPath = () => join(ladder.folder(), "game.json");
  const resultPath = () => join(ladder.folder(), "game-result.json");

  /** The last result not yet seen (markResultSeen), kept across restarts; null when none. */
  async function lastResult(): Promise<GameResult | null> {
    const text = await readFile(resultPath(), "utf8").catch(() => null);
    if (text === null) return null;
    try {
      const parsed = ResultSchema.safeParse(JSON.parse(text));
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  }

  /** The saved answers of the open game, one per part; none for a game started elsewhere. */
  async function loadAnswers(open: OpenGame): Promise<(Answer | null)[]> {
    const saved = await readFile(savedPath(), "utf8")
      .then((text) => SavedSchema.safeParse(JSON.parse(text)))
      .catch(() => null);
    const answers = saved?.success && saved.data.gameId === open.id ? saved.data.answers : [];
    return open.parts.map((_, i) => answers[i] ?? null);
  }

  /** Replaces a file in the ladder folder atomically. */
  async function writeJson(path: string, value: unknown): Promise<void> {
    await mkdir(join(path, ".."), { recursive: true });
    await writeFile(`${path}.tmp`, JSON.stringify(value), "utf8");
    await rename(`${path}.tmp`, path);
  }

  const saveAnswers = (gameId: string, answers: (Answer | null)[]) =>
    writeJson(savedPath(), { gameId, answers });

  async function openGame(): Promise<{ track: Track; open: OpenGame } | null> {
    const { state } = await ladder.current();
    for (const track of TRACKS) {
      const open = state.games[track].open;
      if (open) {
        openId = open.id;
        return { track, open };
      }
    }
    openId = null;
    return null;
  }

  /** Each part's item; null for the oral defence and for items content no longer has. */
  async function partItems(open: OpenGame): Promise<(Candidate | null)[]> {
    return Promise.all(
      open.parts.map(async (part) => {
        if (part.category === "defence") return null;
        const subconcept = await subconceptContent(part.subconceptId);
        const item = subconcept
          ? findItem(subconcept, { section: part.section, id: part.itemId })
          : undefined;
        return subconcept && item ? { subconcept, item, category: part.category } : null;
      }),
    );
  }

  async function gameView(track: Track, open: OpenGame): Promise<GameView> {
    const [items, answers] = await Promise.all([partItems(open), loadAnswers(open)]);
    return {
      id: open.id,
      kind: open.kind,
      track,
      tier: open.tier,
      startedAt: open.startedAt,
      endsAt: open.endsAt,
      timeLeftMs: Math.max(0, open.endsAt - now()),
      passPercent: PASS_PERCENT,
      parts: open.parts.map((part, index) => {
        const title = partTitle(open.parts, index);
        const coding = part.category === "defence" ? items[part.of] : items[index];
        const item = !coding
          ? missingView(title)
          : part.category === "defence"
            ? rankedView(defenceItem(coding, part.of), title)
            : rankedView(coding.item, title);
        return { index, category: part.category, title, answer: answers[index] ?? null, item };
      }),
    };
  }

  /**
   * Ends the open game: marks every answered part in one batch, records the end attempt and
   * keeps the result. A second call while it runs gets the same result.
   */
  function finish(track: Track, open: OpenGame, timedOut: boolean): Promise<GameResult> {
    const running = finishing.get(open.id);
    if (running) return running;
    const run = (async (): Promise<GameResult> => {
      const [items, answers] = await Promise.all([partItems(open), loadAnswers(open)]);
      const scores: PartScore[] = open.parts.map((part, i) =>
        (part.category === "defence" ? items[part.of] : items[i])
          ? { got: 0, of: 1 }
          : { got: 0, of: 0 },
      );
      const entries: { index: number; entry: BatchEntry }[] = [];
      for (const [index, part] of open.parts.entries()) {
        const answer = answers[index];
        const coding = part.category === "defence" ? items[part.of] : items[index];
        if (!answer || !coding) continue;
        const item =
          part.category === "defence"
            ? defenceItem(coding, part.of, answers[part.of] ?? null)
            : coding.item;
        entries.push({ index, entry: { subconcept: coding.subconcept, item, answer } });
      }
      const marks = await engine().markBatch(entries.map((e) => e.entry));
      const feedback: (string | null)[] = open.parts.map(() => null);
      for (const [k, e] of entries.entries()) {
        const mark = marks[k];
        if (!mark) continue;
        scores[e.index] = mark.score;
        if (open.parts[e.index]?.category === "defence") {
          feedback[e.index] = mark.parts[0]?.feedback ?? null;
        }
      }
      const end: Attempt = {
        id: `${open.id}:end`,
        at: now(),
        contentVersion: "",
        kind: open.kind,
        phase: "end",
        gameId: open.id,
        track,
        tier: open.tier,
        results: scores,
      };
      const recorded = await ladder.record([end]);
      const step = recorded.steps[0];
      const event = step?.events.find((e) => e.kind === "game");
      if (!step || event?.kind !== "game") {
        throw new Error("This game was already finished on another computer");
      }
      await rm(savedPath(), { force: true });
      const games = step.state.games[track];
      const result: GameResult = {
        gameId: open.id,
        kind: open.kind,
        track,
        tier: open.tier,
        percent: event.percent,
        passed: event.passed,
        passPercent: PASS_PERCENT,
        before: recorded.before[track],
        after: recorded.after[track],
        rrChange: step.rr,
        cooldownUntil: open.kind === "promotion" && step.rr < 0 ? games.cooldownUntil : null,
        nextProbe: open.kind === "placement" && event.passed ? games.placementNext : null,
        timedOut,
        parts: open.parts.map((part, i) => {
          const s = scores[i];
          const answered = answers[i] !== null;
          return {
            category: part.category,
            title: partTitle(open.parts, i),
            credit: answered && s && s.of > 0 ? s.got / s.of : answered ? null : 0,
            feedback: feedback[i] ?? null,
          };
        }),
      };
      results.set(open.id, result);
      await writeJson(resultPath(), result);
      return result;
    })();
    finishing.set(open.id, run);
    void run
      .finally(() => {
        finishing.delete(open.id);
        changed();
      })
      .catch(() => undefined);
    return run;
  }

  /** Finishes the open game once its time is up, when this computer may write. */
  async function settle(): Promise<void> {
    const found = await openGame();
    if (!found || !deps.canWrite() || now() < found.open.endsAt) return;
    await finish(found.track, found.open, true).catch((error: unknown) =>
      console.error("A game that ran out of time could not be finished:", error),
    );
  }

  /** Next-day reimplementations and spaced reviews due at `at`, oldest first. */
  async function dueWork(due: DueState, at: number): Promise<DueWork[]> {
    const out: DueWork[] = [];
    for (const [key, solvedAt] of due.solvedAt) {
      const days = daysBetween(solvedAt, at);
      if (days < 1 || days > REIMPLEMENT_DUE_DAYS) continue;
      const done = due.reimplemented.get(key);
      if (done?.passed || (done && daysBetween(done.lastAt, at) < 1)) continue;
      const [subconceptId = "", , itemId = ""] = key.split("/");
      const subconcept = await subconceptContent(subconceptId);
      const item = subconcept && findItem(subconcept, { section: "exercises", id: itemId });
      if (!subconcept || item?.kind !== "code") continue;
      out.push({
        view: {
          id: `reimplement-${hash(key)}`,
          kind: "reimplement",
          problem: item.title,
          rrUpTo: REIMPLEMENT_RR,
        },
        subconcept,
        item: blankStarter(item),
        title: item.title,
      });
    }
    for (const [subconceptId, review] of due.reviews) {
      const interval =
        REVIEW_INTERVALS_DAYS[Math.min(review.step, REVIEW_INTERVALS_DAYS.length - 1)] ?? 1;
      if (daysBetween(review.lastAt, at) < interval) continue;
      const subconcept = await subconceptContent(subconceptId);
      const pool = subconcept ? reviewPool(subconcept) : [];
      const seed = `${subconceptId}:${review.count}`;
      const item = pool[Number.parseInt(hash(seed).slice(0, 8), 16) % Math.max(1, pool.length)];
      if (!subconcept || !item) continue;
      out.push({
        view: {
          id: `review-${hash(seed)}`,
          kind: "review",
          fromTier: subconcept.tier,
          rrOnFail: REVIEW_FAIL_RR,
        },
        subconcept,
        item,
        title: "Spaced review",
      });
    }
    return out;
  }

  async function findDue(id: string): Promise<DueWork> {
    const { due } = await ladder.current();
    const found = (await dueWork(due, now())).find((w) => w.view.id === id);
    if (!found) throw new Error("This is no longer due");
    return found;
  }

  /** What a track offers at `at`, from the state with its weekly drops applied. */
  function trackRanked(
    state: LadderState,
    track: Track,
    at: number,
    drops: TrackRanked["drops"],
  ): TrackRanked {
    const games = state.games[track];
    const rank = state.ranks[track];
    const closed = track === "system-design" && !systemDesignOpen(state.ranks.dsa);
    const order = PLACEMENT_TIERS[track];
    const placement =
      games.placementNext && !closed
        ? {
            tier: games.placementNext,
            probes: order.slice(order.indexOf(games.placementNext)),
            minutes: GAMES.placement.minutes,
            passPercent: PASS_PERCENT,
          }
        : null;
    const elsewhere = openId !== null && games.open?.id !== openId;
    const blocked = (kind: GameKind) =>
      elsewhere ? "A game is in progress" : gameBlocked(state, track, kind, rank.tier, at);
    const promotionBlocked = blocked("promotion");
    const cooling = rank.subtier === 3 && rank.rr >= 100 && !games.open && at < games.cooldownUntil;
    const dropAt = nextDropAt(games);
    return {
      placement,
      promotion: !promotionBlocked
        ? {
            state: "available",
            tier: rank.tier,
            minutes: GAMES.promotion.minutes,
            passPercent: PASS_PERCENT,
          }
        : cooling
          ? { state: "cooling-down", tier: rank.tier, until: games.cooldownUntil }
          : { state: "locked", tier: rank.tier, why: promotionBlocked },
      nextDropAt: dropAt,
      defence:
        !closed && !blocked("defence")
          ? {
              state: "available",
              tier: rank.tier,
              minutes: GAMES.defence.minutes,
              passPercent: PASS_PERCENT,
            }
          : { state: "closed", opensAt: dropAt === null ? null : dropAt - DEFENCE_WINDOW_MS },
      drops,
      placedTier: games.placedTier,
    };
  }

  /** Wakes at the next moment status changes by itself: midnight, a deadline, a cooldown, a drop. */
  function arm(state: LadderState, at: number): void {
    if (timer) clearTimeout(timer);
    const moments = [nextDay(at)];
    for (const track of TRACKS) {
      const games = state.games[track];
      const dropAt = nextDropAt(games);
      if (games.open) moments.push(games.open.endsAt);
      if (games.cooldownUntil > at) moments.push(games.cooldownUntil);
      if (dropAt !== null) moments.push(dropAt, dropAt - DEFENCE_WINDOW_MS);
    }
    const wake = Math.min(...moments.filter((m) => m > at));
    timer = setTimeout(changed, Math.min(MAX_TIMER_MS, Math.max(1_000, wake - at + 50)));
    timer.unref();
  }

  const seenPath = () => join(ladder.folder(), "ranked-seen.json");

  /** Weekly drops shown already: up to this time. */
  async function dropsSeenAt(): Promise<number> {
    const seen = await readFile(seenPath(), "utf8")
      .then((text) => SeenSchema.safeParse(JSON.parse(text)))
      .catch(() => null);
    return seen?.success ? seen.data.dropsSeenAt : 0;
  }

  async function status(): Promise<RankedStatus> {
    await settle();
    const found = await openGame();
    const { state: folded, due, drops: recorded } = await ladder.current();
    const at = now();
    const { state, drops: since } = stateAt(folded, at);
    const seenAt = await dropsSeenAt();
    const unseen = (track: Track) =>
      [...recorded, ...since]
        .filter((d) => d.track === track && d.at > seenAt)
        .map(({ at: dropAt, rank }) => ({ at: dropAt, rank }));
    arm(state, at);
    return {
      tracks: {
        dsa: trackRanked(state, "dsa", at, unseen("dsa")),
        "system-design": trackRanked(state, "system-design", at, unseen("system-design")),
      },
      game: found ? await gameView(found.track, found.open) : null,
      lastResult: await lastResult(),
      due: (await dueWork(due, at)).map((w) => w.view),
    };
  }

  let queued = false;
  let lastJson = "";
  /** Pushes rankedChanged when the status, less the ticking time left, changed. */
  function changed(): void {
    if (queued) return;
    queued = true;
    setImmediate(() => {
      queued = false;
      void status().then(
        (next) => {
          const json = JSON.stringify({
            ...next,
            game: next.game && { ...next.game, timeLeftMs: 0 },
          });
          if (json === lastJson) return;
          lastJson = json;
          for (const window of BrowserWindow.getAllWindows()) {
            window.webContents.send("rankedChanged", next);
          }
        },
        (error: unknown) => console.error("Ranked status could not be worked out:", error),
      );
    });
  }

  ladder.onChange(() => changed());

  async function current(gameId: string): Promise<{ track: Track; open: OpenGame }> {
    await settle();
    const found = await openGame();
    if (found?.open.id === gameId) return found;
    throw new Error(
      results.has(gameId) || finishing.has(gameId) ? "This game has ended" : "No such game",
    );
  }

  function assertNoGame(): void {
    if (openId) throw new Error("A ranked game is in progress");
  }

  return {
    assertNoGame,
    openGameId: () => openId,
    changed,
    handlers: {
      getRanked: status,

      async startGame(trackInput, kindInput) {
        deps.assertCanWrite();
        const track = TrackSchema.parse(trackInput);
        const kind = GameKindSchema.parse(kindInput);
        await settle();
        if (await openGame()) throw new Error("A ranked game is already in progress");
        const { state } = stateAt((await ladder.current()).state, now());
        const tier =
          kind === "placement" ? state.games[track].placementNext : state.ranks[track].tier;
        if (!tier) throw new Error("Placement is not offered in this track");
        const blocked = gameBlocked(state, track, kind, tier, now());
        if (blocked) throw new Error(blocked);
        const seed = randomInt(2 ** 31);
        const plan = planGame(kind, track, tier, seed, await trackContent(track));
        if (!plan.ok) throw new Error(plan.why);
        const judged = plan.parts.some((part, i) => {
          const item = plan.items[i];
          return (
            part.category === "defence" ||
            (item !== undefined && item !== null && isJudged(item.item))
          );
        });
        if (judged) {
          const ready = await claude.detect();
          if (ready.state !== "ready") throw new Error(`Claude Code is not ready (${ready.state})`);
        }
        const gameId = randomUUID();
        await saveAnswers(
          gameId,
          plan.parts.map(() => null),
        );
        const start: Attempt = {
          id: gameId,
          at: now(),
          contentVersion: hash(plan.parts),
          kind,
          phase: "start",
          gameId,
          track,
          tier,
          seed,
          durationMs: GAMES[kind].minutes * 60_000,
          parts: plan.parts,
        };
        const recorded = await ladder.record([start]);
        const open = recorded.steps[0]?.state.games[track].open;
        if (open?.id !== gameId) throw new Error("The game could not start");
        openId = gameId;
        changed();
        return gameView(track, open);
      },

      async getGame() {
        await settle();
        const found = await openGame();
        return found ? gameView(found.track, found.open) : null;
      },

      async answerGamePart(gameId, part, answerInput) {
        deps.assertCanWrite();
        const { track, open } = await current(gameId);
        if (now() > open.endsAt) {
          await finish(track, open, true);
          throw new Error("Time is up");
        }
        const answer = AnswerSchema.parse(answerInput);
        const view = await gameView(track, open);
        const shown = view.parts[part];
        if (!shown) throw new Error(`The game has no part ${part + 1}`);
        if (shown.item.kind !== answer.kind) {
          throw new Error(`Part ${part + 1} takes a ${shown.item.kind} answer`);
        }
        const answers = view.parts.map((p) => p.answer);
        answers[part] = answer;
        await saveAnswers(gameId, answers);
        changed();
        return {
          ...view,
          parts: view.parts.map((p) => (p.index === part ? { ...p, answer } : p)),
        };
      },

      async runGameCode(gameId, part, program, entry) {
        const { open } = await current(gameId);
        const found = open.parts[part];
        if (found?.category !== "coding") throw new Error("Only a coding part has code to run");
        return engine().runScratch({
          subconceptId: found.subconceptId,
          ref: { section: found.section, id: found.itemId },
          program: ProgramAnswerSchema.parse(program),
          ...(entry === undefined ? {} : { entry }),
        });
      },

      async finishGame(gameId) {
        deps.assertCanWrite();
        const known = results.get(gameId);
        if (known) return known;
        const { track, open } = await current(gameId);
        return finish(track, open, now() > open.endsAt);
      },

      async getGameResult(gameId) {
        const last = await lastResult();
        const found =
          results.get(gameId) ??
          (await finishing.get(gameId)) ??
          (last?.gameId === gameId ? last : undefined);
        if (!found) throw new Error("No result for this game on this computer");
        return found;
      },

      async startDue(id) {
        if (await openGame()) throw new Error("A ranked game is in progress");
        const work = await findDue(id);
        return {
          id,
          kind: work.view.kind,
          item: rankedView(work.item, work.title),
          rr: work.view.kind === "reimplement" ? work.view.rrUpTo : work.view.rrOnFail,
        };
      },

      async markResultSeen(gameId) {
        if ((await lastResult())?.gameId === gameId) await rm(resultPath(), { force: true });
        changed();
      },

      async markDropsSeen() {
        await mkdir(ladder.folder(), { recursive: true });
        await writeFile(seenPath(), JSON.stringify({ dropsSeenAt: now() }), "utf8");
        changed();
      },

      async runDueCode(id, program, entry) {
        const work = await findDue(id);
        if (work.item.kind !== "code") throw new Error("This item has no code to run");
        return engine().runScratch({
          subconceptId: work.subconcept.id,
          ref: work.item.ref,
          program: ProgramAnswerSchema.parse(program),
          ...(entry === undefined ? {} : { entry }),
        });
      },

      async submitDue(id, answerInput) {
        deps.assertCanWrite();
        if (await openGame()) throw new Error("A ranked game is in progress");
        const work = await findDue(id);
        const answer = AnswerSchema.parse(answerInput);
        if (answer.kind !== work.item.kind) {
          throw new Error(`This takes a ${work.item.kind} answer`);
        }
        const [mark] = await engine().markBatch([
          { subconcept: work.subconcept, item: work.item, answer },
        ]);
        if (!mark) throw new Error("The answer could not be marked");
        const { score, correct, complete, parts, code, followUpRuns, reveal } = mark;
        const marks: DueResult["marks"] = {
          score,
          correct,
          complete,
          parts,
          reveal,
          ...(code ? { code } : {}),
          ...(followUpRuns ? { followUpRuns } : {}),
        };
        const track = work.subconcept.track;
        if (!complete) {
          const rank = (await ladder.current()).state.ranks[track];
          return {
            id,
            kind: work.view.kind,
            recorded: false,
            passed: false,
            rrChange: 0,
            before: rank,
            after: rank,
            marks,
          };
        }
        const attempt: Attempt = {
          id: randomUUID(),
          at: now(),
          subconceptId: work.subconcept.id,
          contentVersion: hash(work.item),
          kind: work.view.kind,
          section: work.item.ref.section,
          itemId: work.item.ref.id,
          got: score.got,
          of: score.of,
          correct,
          complete,
        };
        const recorded = await ladder.record([attempt]);
        changed();
        return {
          id,
          kind: work.view.kind,
          recorded: true,
          passed: correct,
          rrChange: recorded.steps[0]?.rr ?? 0,
          before: recorded.before[track],
          after: recorded.after[track],
          marks,
        };
      },
    },
  };
}
