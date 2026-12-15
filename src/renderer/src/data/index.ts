// The renderer's data API. Screens import view models only from here.
// Ranks, RR and activity come from the ladder snapshot main derives from the local attempt log and
// syncs with the partner (getLadder, ladderChanged). Until the player is paired, the partner is
// sample data, as are lessons read, recall matches passed and the rest of ./sample.ts.
// A subconcept's rows come from main (getSubconceptPage), drills, exercises and questions from the
// drill engine (getDrills), and their completion from its attempt log (getDrillCompletion).
// Content files never reach the renderer.
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { CURRICULUM_MAP } from "../../../content/map";
import type {
  AttemptRequest,
  AttemptResult,
  LadderSnapshot,
  SubconceptDrills,
} from "../../../shared/ipc";
import { playerStanding, START_RANK } from "../../../shared/ladder";
import type {
  LadderView,
  PairView,
  PlacementView,
  PlayerIdentity,
  ProfileView,
  RecallOutcome,
  ShellView,
  SubconceptPlace,
  SubconceptView,
  TodayView,
  Track,
} from "../../../shared/view-models";
import { useProfile } from "../profile";
import * as sample from "./sample";

/** A subconcept's drill views, or why they could not load. */
export type DrillsLoad = { drills: SubconceptDrills } | { error: string };

interface Store extends sample.Pages {
  sample: sample.SampleState;
  drills: Readonly<Record<string, DrillsLoad>>;
  /** Null until main first answers. */
  ladder: LadderSnapshot | null;
}

let store: Store = {
  sample: sample.initialState,
  pages: {},
  completions: {},
  drills: {},
  ladder: null,
};
const listeners = new Set<() => void>();

function set(next: Store): void {
  if (next === store) return;
  store = next;
  for (const listener of listeners) listener();
}

function useStore(): Store {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => store,
  );
}

// The ladder snapshot: asked for once, then kept current by main's pushes.
window.prepair.on("ladderChanged", (ladder) => set({ ...store, ladder }));
void window.prepair.getLadder().then(
  (ladder) => {
    if (!store.ladder) set({ ...store, ladder });
  },
  (e: unknown) => console.error(`The ladder did not load: ${message(e)}`),
);

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** Loads not yet answered, so each is asked for once. */
const loading = new Set<string>();

/** Loads what is missing of a subconcept's page and attempt-log completion in parallel. */
function ensureSubconcept(id: string): void {
  if (!id) return;
  if (!(id in store.pages) && !loading.has(`page:${id}`)) {
    loading.add(`page:${id}`);
    void window.prepair
      .getSubconceptPage(id)
      .catch((e: unknown) => {
        console.error(`The page of ${id} did not load: ${message(e)}`);
        return null;
      })
      .then((page) => {
        loading.delete(`page:${id}`);
        set({ ...store, pages: { ...store.pages, [id]: page } });
      });
  }
  ensureCompletions([id]);
}

/** Loads attempt-log completions for any missing subconcepts in a single IPC call. */
function ensureCompletions(ids: readonly string[]): void {
  const missing = [
    ...new Set(
      ids.filter((id) => id && !(id in store.completions) && !loading.has(`completion:${id}`)),
    ),
  ];
  if (missing.length === 0) return;
  for (const id of missing) loading.add(`completion:${id}`);
  void window.prepair
    .getDrillCompletions(missing)
    .catch((e: unknown) => {
      console.error(`The attempt log did not load: ${message(e)}`);
      return Object.fromEntries(
        missing.map((id) => [id, { subconceptId: id, total: 0, completed: 0, items: [] }]),
      );
    })
    .then((loaded) => {
      for (const id of missing) loading.delete(`completion:${id}`);
      if (Object.keys(loaded).length > 0) {
        set({ ...store, completions: { ...store.completions, ...loaded } });
      }
    });
}

/** Reads a subconcept's completion from the attempt log again. */
function refreshCompletion(id: string): Promise<void> {
  if (loading.has(`completion:${id}`)) return Promise.resolve();
  loading.add(`completion:${id}`);
  return window.prepair
    .getDrillCompletion(id)
    .catch((e: unknown) => {
      // An unreadable log counts as no attempts, so the page still shows.
      console.error(`The attempt log of ${id} did not load: ${message(e)}`);
      return { subconceptId: id, total: 0, completed: 0, items: [] };
    })
    .then((completion) => {
      loading.delete(`completion:${id}`);
      set({ ...store, completions: { ...store.completions, [id]: completion } });
    });
}

/** Loads the subconcepts given, as an effect of the component that needs them. */
function useEnsure(ids: readonly string[]): void {
  const key = ids.join(" ");
  useEffect(() => {
    for (const id of key.split(" ")) ensureSubconcept(id);
  }, [key]);
}

/** Loads only attempt-log completions for the subconcepts given, in one batched call. */
function useEnsureCompletions(ids: readonly string[]): void {
  const key = ids.join(" ");
  useEffect(() => {
    ensureCompletions(key ? key.split(" ") : []);
  }, [key]);
}

/** Before setup has saved a profile, the local player shows with placeholder identity. */
const fallbackIdentity: PlayerIdentity = { name: "You", character: "crab" };

/** The standing shown before main's first snapshot arrives: the start of the ladder. */
const startStanding = playerStanding(fallbackIdentity, START_RANK, 0, {
  dsa: 0,
  "system-design": 0,
});

/** Both players: the local one from the ladder snapshot and profile, the partner once paired. */
function usePlayers() {
  const profile = useProfile();
  const data = useStore();
  const name = profile?.name || fallbackIdentity.name;
  const character = profile?.character ?? fallbackIdentity.character;
  const ladder = data.ladder;
  const me = useMemo(
    () => ({ ...(ladder?.me ?? startStanding), name, character }),
    [ladder, name, character],
  );
  const pair = ladder?.pair ?? null;
  const account = ladder?.account ?? null;
  // The partner sees the name and character set up on this machine.
  useEffect(() => {
    if (account && profile?.setupComplete) pushIdentity(account, profile);
  }, [account, profile]);
  return {
    me,
    data,
    partner: pair?.partner ?? sample.partner,
    myActivity: ladder?.myActivity ?? [],
    partnerActivity: pair?.partnerActivity ?? sample.partnerActivity,
    pair,
  };
}

export function useShell(): ShellView {
  const { me, partner } = usePlayers();
  return { me, partner, dueCount: sample.due.length };
}

export function useToday(): TodayView {
  const { me, partner, partnerActivity, data } = usePlayers();
  useEnsure([sample.HASH_TRACKING_ID]);
  return {
    me,
    partner,
    due: sample.due,
    next: sample.nextStep(data.sample, data),
    partnerActivity,
  };
}

export function useLadder(track: Track): LadderView {
  const { me, partner, data } = usePlayers();
  // Only non-mastered in-progress subconcepts need completion data to determine their current step.
  useEnsureCompletions(sample.inProgressIds(data.sample));
  return useMemo(
    () => sample.ladder(data.sample, data, me, partner, track),
    [data, me, partner, track],
  );
}

/** Where a subconcept sits in the curriculum, or null for an id the curriculum does not list. */
export function subconceptPlace(id: string): SubconceptPlace | null {
  for (const track of Object.keys(CURRICULUM_MAP) as Track[]) {
    for (const { tier, patterns } of CURRICULUM_MAP[track]) {
      for (const pattern of patterns) {
        const found = pattern.subconcepts.find((s) => s.id === id);
        if (found) return { id, name: found.name, track, tier, pattern: pattern.name };
      }
    }
  }
  return null;
}

/**
 * The subconcept page: undefined while its page or completion loads, null for a subconcept that
 * has no content file yet.
 */
export function useSubconcept(id: string): SubconceptView | null | undefined {
  const data = useStore();
  useEnsure([id]);
  const page = data.pages[id];
  const completion = data.completions[id];
  const sampleState = data.sample;
  return useMemo(() => {
    if (page === null) return null;
    if (!page || !completion) return undefined;
    return sample.subconceptView(sampleState, page, {
      pages: { [id]: page },
      completions: { [id]: completion },
    });
  }, [id, page, completion, sampleState]);
}

/** A subconcept's drills, exercises and questions as the drill engine serves them. */
export function useDrills(id: string): DrillsLoad | undefined {
  const data = useStore();
  useEffect(() => {
    if (!id || id in store.drills || loading.has(`drills:${id}`)) return;
    loading.add(`drills:${id}`);
    void window.prepair
      .getDrills(id)
      .then(
        (drills): DrillsLoad => ({ drills }),
        (e: unknown): DrillsLoad => ({ error: message(e) }),
      )
      .then((load) => {
        loading.delete(`drills:${id}`);
        set({ ...store, drills: { ...store.drills, [id]: load } });
      });
  }, [id]);
  return data.drills[id];
}

/**
 * Submits an attempt to the drill engine, then reads the subconcept's completion again, so rows,
 * locks and the notes nudge follow the attempt log. Throws what the engine throws.
 */
export async function submitDrillAttempt(request: AttemptRequest): Promise<AttemptResult> {
  const id = request.subconceptId;
  const result = await window.prepair.submitDrillAttempt(request);
  const before = sample.finishedSections(store.sample, id, store);
  await refreshCompletion(id);
  set({ ...store, sample: sample.nudgeFinished(store.sample, id, before, store) });
  return result;
}

export function usePair(): PairView {
  const { me, partner, myActivity, partnerActivity, pair } = usePlayers();
  return {
    me,
    partner,
    activity: [...myActivity, ...partnerActivity].sort((a, b) => b.at - a.at),
    // Notes are not synced yet: a real partner's notes are never stood in for by sample text.
    partnerNotes: pair ? null : sample.partnerLatestNotes,
  };
}

export function useProfileMeta(): ProfileView {
  const { partner, pair } = usePlayers();
  return {
    ...sample.profileMeta,
    ...(pair && { pairedAt: pair.pairedAt, pairCode: pair.code }),
    partner: { name: partner.name, character: partner.character },
  };
}

/** The account and identity last sent, so each change is sent once however many hooks see it. */
let pushed = "";

function pushIdentity(account: PlayerIdentity & { email: string }, profile: PlayerIdentity): void {
  const name = profile.name.trim();
  if (!name || (account.name === name && account.character === profile.character)) return;
  const key = `${account.email}|${name}|${profile.character}`;
  if (key === pushed) return;
  pushed = key;
  syncIdentity({ name, character: profile.character });
}

/** Sends a changed name or character to the partner. Does nothing without an account. */
export function syncIdentity(identity: PlayerIdentity): void {
  window.prepair.updateAccount(identity).catch((e: unknown) => {
    console.error(`The new name did not reach the server: ${message(e)}`);
  });
}

export function usePlacement(): PlacementView {
  return sample.placement;
}

function setSample(next: sample.SampleState): void {
  if (next !== store.sample) set({ ...store, sample: next });
}

/**
 * What a graded recall match did to the player's rank; main recorded it in the ladder log when the
 * judge graded it. A pass opens the subconcept's next section. The match started from the
 * subconcept's page, so the page has loaded.
 */
export async function recallOutcome(subconceptId: string): Promise<RecallOutcome> {
  const result = await window.prepair.getRecallResult(subconceptId);
  if (result.passed) setSample(sample.passRecall(store.sample, subconceptId));
  return { ...result, easyUnlocked: store.pages[subconceptId]?.easyProblems ?? 0 };
}

/** Marks a Learn row of a subconcept read. */
export function markRead(subconceptId: string, key: string): void {
  setSample(sample.markRead(store.sample, subconceptId, key, store));
}

/** Puts away a subconcept's notes nudge. */
export function dismissNotesNudge(subconceptId: string): void {
  setSample(sample.dismissNudge(store.sample, subconceptId));
}
