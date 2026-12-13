// Labels and arithmetic for ranks, shared by the screens and the sample data.
import type { Rank, Tier, Track, TrackRank } from "../../shared/view-models";

const TIERS: readonly Tier[] = [
  "bronze",
  "silver",
  "gold",
  "platinum",
  "diamond",
  "master",
  "challenger",
];

export function tierLabel(tier: Tier): string {
  return tier.charAt(0).toUpperCase() + tier.slice(1);
}

export function rankLabel(rank: Rank): string {
  return `${tierLabel(rank.tier)} ${rank.subtier}`;
}

export function trackLabel(track: Track): string {
  return track === "dsa" ? "DSA" : "System design";
}

/** Positive when a is above b. */
export function compareRanks(a: Rank, b: Rank): number {
  return TIERS.indexOf(a.tier) - TIERS.indexOf(b.tier) || a.subtier - b.subtier;
}

/**
 * Adds RR, moving up a subtier at 100 in subtiers 1 and 2.
 * In subtier 3 RR stops at 100: the next tier needs a promotion game.
 */
export function addRr(rank: TrackRank, delta: number): TrackRank {
  let { subtier, rr } = rank;
  rr += delta;
  while (rr >= 100 && subtier < 3) {
    rr -= 100;
    subtier = subtier === 1 ? 2 : 3;
  }
  return { tier: rank.tier, subtier, rr: Math.max(0, Math.min(100, rr)) };
}

/** What the next 100 RR leads to: the next subtier, or the promotion game. */
export function nextGoal(rank: TrackRank): string {
  return rank.subtier === 3
    ? "the promotion game"
    : rankLabel({ tier: rank.tier, subtier: rank.subtier === 1 ? 2 : 3 });
}
