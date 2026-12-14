// The local player's name, character and whether first-run setup is done.
// Kept in localStorage until there is a backend; nothing else in the renderer touches storage.
import { useSyncExternalStore } from "react";

const KEY = "prepair.profile.v1";

export interface LocalProfile {
  name: string;
  character: "crab" | "turtle";
  setupComplete: boolean;
}

function parseProfile(value: unknown): LocalProfile | null {
  if (typeof value !== "object" || value === null) return null;
  if (!("name" in value) || typeof value.name !== "string") return null;
  if (!("character" in value) || (value.character !== "crab" && value.character !== "turtle")) {
    return null;
  }
  if (!("setupComplete" in value) || typeof value.setupComplete !== "boolean") return null;
  return { name: value.name, character: value.character, setupComplete: value.setupComplete };
}

function read(): LocalProfile | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    return parseProfile(JSON.parse(raw));
  } catch {
    return null;
  }
}

let current = read();
const listeners = new Set<() => void>();

export function saveProfile(profile: LocalProfile): void {
  localStorage.setItem(KEY, JSON.stringify(profile));
  current = profile;
  for (const listener of listeners) listener();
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
