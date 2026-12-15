// Whether first-run setup is done on this computer, kept in localStorage. Name and character are
// not here: main holds them (the account's when signed in, userData/identity.json when signed
// out) and sends them with the ladder data. Earlier versions kept the name and character here
// too; `legacyIdentity` reads them once so data/index.ts can hand them to main.
import { useSyncExternalStore } from "react";
import type { PlayerIdentity } from "../../shared/view-models";

const KEY = "prepair.profile.v1";

export interface LocalProfile {
  setupComplete: boolean;
}

function parsed(): unknown {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function read(): LocalProfile | null {
  const value = parsed();
  if (typeof value !== "object" || value === null) return null;
  if (!("setupComplete" in value) || typeof value.setupComplete !== "boolean") return null;
  return { setupComplete: value.setupComplete };
}

/** The name and character an earlier version saved here, if any. */
export function legacyIdentity(): PlayerIdentity | null {
  const value = parsed();
  if (typeof value !== "object" || value === null) return null;
  if (!("name" in value) || typeof value.name !== "string" || !value.name.trim()) return null;
  if (!("character" in value) || (value.character !== "crab" && value.character !== "turtle")) {
    return null;
  }
  return { name: value.name.trim(), character: value.character };
}

let current = read();
const listeners = new Set<() => void>();

export function saveProfile(profile: LocalProfile): void {
  localStorage.setItem(KEY, JSON.stringify(profile));
  current = profile;
  for (const listener of listeners) listener();
}

/** Whether first-run setup is done, for code outside React. */
export function setupComplete(): boolean {
  return current?.setupComplete ?? false;
}

/** The saved profile, or null before first-run setup has saved one. */
export function useProfile(): LocalProfile | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => current,
  );
}
