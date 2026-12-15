// Builds ../index.html from mock.html: inlines the app's tokens and styles, the rank emblems,
// the characters and the app icon, so the result is one file with no network requests.
// Run from the repo root: node design/mocks/games/src/build.mjs
import { readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";

const here = new URL(".", import.meta.url).pathname;
const root = join(here, "../../../..");
const read = (p) => readFileSync(join(root, p), "utf8");
const svgUri = (svg) => `data:image/svg+xml,${encodeURIComponent(svg.replace(/\s+/g, " "))}`;

const css = read("src/renderer/src/styles/tokens.css") + read("src/renderer/src/styles/app.css");

const assets = {};
for (const tier of ["silver", "gold", "platinum", "diamond", "master", "challenger"]) {
  for (const sub of [1, 2, 3]) {
    assets[`${tier}-${sub}`] = svgUri(read(`assets/ranks/${tier}-${sub}.svg`));
    assets[`s/${tier}-${sub}`] = svgUri(read(`assets/ranks/small/${tier}-${sub}.svg`));
  }
}
assets.icon = svgUri(read("src/renderer/src/assets/app-icon.svg"));
// Characters, scaled down to what the screens draw.
for (const c of ["crab", "turtle"]) {
  const out = join(tmpdir(), `games-mock-${c}.png`);
  execFileSync("sips", ["-Z", "112", join(root, `src/renderer/src/assets/characters/${c}.png`), "--out", out], { stdio: "ignore" });
  assets[c] = `data:image/png;base64,${readFileSync(out).toString("base64")}`;
}

const html = readFileSync(join(here, "mock.html"), "utf8")
  .replace("/*APP_CSS*/", () => css)
  .replace("/*ASSETS*/", () => `const ART = ${JSON.stringify(assets)};`);
writeFileSync(join(here, "../index.html"), html);
console.log(`index.html: ${(html.length / 1024).toFixed(0)} KB`);
