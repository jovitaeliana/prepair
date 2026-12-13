// URLs for the bundled art: rank emblems, the two characters and the app mark.
// Vite copies each file into the build, so the strict CSP (img-src 'self') covers them.
import type { CharacterId, Rank } from "../../shared/view-models";
import appIcon from "./assets/app-icon.svg";
import crab from "./assets/characters/crab.png";
import turtle from "./assets/characters/turtle.png";

export { appIcon };

const full = import.meta.glob<string>("../../../assets/ranks/*.svg", {
  eager: true,
  query: "?url",
  import: "default",
});
const small = import.meta.glob<string>("../../../assets/ranks/small/*.svg", {
  eager: true,
  query: "?url",
  import: "default",
});

/** The emblem for a rank. Small cuts are drawn for 16 to 24 px. */
export function rankEmblem(rank: Rank, size: "full" | "small" = "full"): string {
  const name = `${rank.tier}-${rank.subtier}.svg`;
  const url =
    size === "small"
      ? small[`../../../assets/ranks/small/${name}`]
      : full[`../../../assets/ranks/${name}`];
  if (!url) throw new Error(`No rank emblem ${size} ${name}`);
  return url;
}

export const characterArt: Record<CharacterId, string> = { crab, turtle };

export const characterLabel: Record<CharacterId, string> = { crab: "Crab", turtle: "Turtle" };
