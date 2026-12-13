// The local player's name, character and whether first-run setup is done.
// Kept in localStorage until there is a backend; nothing else in the renderer touches storage.
import { useSyncExternalStore } from "react";
import { z } from "zod";

const KEY = "prepair.profile.v1";

const LocalProfileSchema = z.object({
  name: z.string(),
  character: z.enum(["crab", "turtle"]),
  setupComplete: z.boolean(),
});

export type LocalProfile = z.infer<typeof LocalProfileSchema>;

function read(): LocalProfile | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const parsed = LocalProfileSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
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
