// Builds ../index.html from mock.html: inlines the app's tokens and styles and its two bundled
// fonts, so the result is one file with no network requests.
// Run from the repo root: node design/mocks/vertical-space/src/build.mjs
// The fonts come from node_modules/@fontsource-variable; set FONTS_ROOT to another checkout's
// root when this one has no node_modules.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const here = new URL(".", import.meta.url).pathname;
const root = join(here, "../../../..");
const read = (p) => readFileSync(join(root, p), "utf8");

const fontsRoot = process.env.FONTS_ROOT ?? root;
const font = (family, file) => {
  const data = readFileSync(join(fontsRoot, "node_modules/@fontsource-variable", file)).toString("base64");
  return `@font-face{font-family:"${family}";font-style:normal;font-display:block;font-weight:100 900;src:url(data:font/woff2;base64,${data}) format("woff2-variations")}`;
};
const fonts =
  font("Host Grotesk Variable", "host-grotesk/files/host-grotesk-latin-wght-normal.woff2") +
  font("JetBrains Mono Variable", "jetbrains-mono/files/jetbrains-mono-latin-wght-normal.woff2");

const css = read("src/renderer/src/styles/tokens.css") + read("src/renderer/src/styles/app.css");

const html = readFileSync(join(here, "mock.html"), "utf8")
  .replace("/*FONTS*/", () => fonts)
  .replace("/*APP_CSS*/", () => css);
writeFileSync(join(here, "../index.html"), html);
console.log(`index.html: ${(html.length / 1024).toFixed(0)} KB`);
