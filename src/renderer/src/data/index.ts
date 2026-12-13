// The renderer's data API. Screens import view models only from here.
// Everything is backed by ./sample.ts today; a later milestone replaces that with Convex
// queries and mutations behind these same functions.
import { useMemo, useSyncExternalStore } from "react";
import type { Grade } from "../../../ai-host/grade";
import type {
  LadderView,
  PairView,
  PlacementView,
  PlayerIdentity,
  ProfileView,
  RecallOutcome,
  ShellView,
  SubconceptView,
  TodayView,
  Track,
} from "../../../shared/view-models";
import { useProfile } from "../profile";
import * as sample from "./sample";

let state = sample.initialState;
const listeners = new Set<() => void>();

function useSampleState(): sample.SampleState {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => state,
  );
}

/** Before setup has saved a profile, the local player shows with placeholder identity. */
const fallbackIdentity: PlayerIdentity = { name: "You", character: "crab" };

function useMe() {
  const profile = useProfile();
  const sampleState = useSampleState();
  const name = profile?.name || fallbackIdentity.name;
  const character = profile?.character ?? fallbackIdentity.character;
  const me = useMemo(
    () => sample.myStanding(sampleState, { name, character }),
    [sampleState, name, character],
  );
  return { me, sampleState };
}

export function useShell(): ShellView {
  const { me } = useMe();
  return { me, partner: sample.partner, dueCount: sample.due.length };
}

export function useToday(): TodayView {
  const { me, sampleState } = useMe();
  return {
    me,
    partner: sample.partner,
    due: sample.due,
    next: sample.nextStep(sampleState),
    partnerActivity: sample.partnerActivity,
  };
}

export function useLadder(track: Track): LadderView {
  const { me, sampleState } = useMe();
  return useMemo(() => sample.ladder(sampleState, me, track), [sampleState, me, track]);
}

/** The subconcept page, or null for a subconcept that has no content yet. */
export function useSubconcept(id: string): SubconceptView | null {
  const sampleState = useSampleState();
  return useMemo(
    () => (id === sample.HASH_TRACKING_ID ? sample.hashTracking(sampleState) : null),
    [id, sampleState],
  );
}

export function usePair(): PairView {
  const { me, sampleState } = useMe();
  return {
    me,
    partner: sample.partner,
    activity: [...sampleState.myActivity, ...sample.partnerActivity].sort((a, b) => b.at - a.at),
    partnerNotes: sample.partnerLatestNotes,
  };
}

export function useProfileMeta(): ProfileView {
  return {
    ...sample.profileMeta,
    partner: { name: sample.partner.name, character: sample.partner.character },
  };
}

export function usePlacement(): PlacementView {
  return sample.placement;
}

/** Records a graded recall match and returns what it did to the player's rank. */
export function recordRecallMatch(subconceptId: string, grade: Grade): RecallOutcome {
  if (subconceptId !== sample.HASH_TRACKING_ID) {
    throw new Error(`No sample progress for subconcept ${subconceptId}`);
  }
  const applied = sample.applyRecall(state, grade);
  state = applied.state;
  for (const listener of listeners) listener();
  return applied.outcome;
}
