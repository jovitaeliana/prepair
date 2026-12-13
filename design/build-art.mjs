// Inlines the hand-drawn art into the mocks so each mock stays a single file.
// Run: node design/build-art.mjs
// Reads design/characters/<name>.svg and design/app-icon/prepair.svg, and replaces the sprite
// between <!--art:start--> and <!--art:end--> in every mock that has the markers.
// Mocks then draw <svg class="ch"><use href="#ch-crab"/></svg> or <use href="#app-icon"/>.
// Gradient and clip ids inside each source file are already prefixed (crab-, turtle-, pp-),
// so they cannot collide once inlined together.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const design = dirname(fileURLToPath(import.meta.url));
const mockDir = join(design, "mocks");

function symbol(id, file) {
  const src = readFileSync(join(design, file), "utf8");
  const viewBox = src.match(/viewBox="([^"]+)"/)?.[1];
  const body = src
    .replace(/^[\s\S]*?<svg[^>]*>/, "")
    .replace(/<\/svg>\s*$/, "")
    .replace(/<title>[\s\S]*?<\/title>/, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/\n\s*/g, "");
  if (!viewBox) throw new Error(`${file}: no viewBox`);
  return `<symbol id="${id}" viewBox="${viewBox}">${body}</symbol>`;
}

const characters = readdirSync(join(design, "characters"))
  .filter((f) => f.endsWith(".svg"))
  .map((f) => symbol(`ch-${f.replace(/\.svg$/, "")}`, join("characters", f)));
const sprite = `<svg aria-hidden="true" style="position:absolute;width:0;height:0;overflow:hidden">${[...characters, symbol("app-icon", "app-icon/prepair.svg")].join("")}</svg>`;

let n = 0;
for (const f of readdirSync(mockDir)) {
  if (!f.endsWith(".html")) continue;
  const path = join(mockDir, f);
  const src = readFileSync(path, "utf8");
  if (!src.includes("<!--art:start-->")) continue;
  writeFileSync(
    path,
    src.replace(
      /<!--art:start-->[\s\S]*?<!--art:end-->/,
      `<!--art:start-->${sprite}<!--art:end-->`,
    ),
  );
  n++;
}
console.log(`inlined ${characters.length} characters and the app icon into ${n} pages`);
