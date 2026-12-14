// Writes latest.json next to the update zip electron-builder made: the version and the zip's name,
// size and SHA-512, as the app's updater (src/main/updates.ts) reads them.
// Usage: bun scripts/release/manifest.ts [folder], where folder defaults to release/.
import { createHash } from "node:crypto";
import { createReadStream, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2] ?? "release";
const zips = readdirSync(dir).filter((name) => /^prepair-\d+\.\d+\.\d+-mac\.zip$/.test(name));
const [zip] = zips;
if (!zip || zips.length > 1) {
  throw new Error(
    `Expected one prepair-<version>-mac.zip in ${dir}, found ${zips.join(", ") || "none"}`,
  );
}
const hash = createHash("sha512");
for await (const chunk of createReadStream(join(dir, zip))) hash.update(chunk);
const manifest = {
  version: zip.replace(/^prepair-/, "").replace(/-mac\.zip$/, ""),
  zip,
  sha512: hash.digest("hex"),
  size: statSync(join(dir, zip)).size,
};
writeFileSync(join(dir, "latest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`${join(dir, "latest.json")}: ${manifest.version}, ${zip}, ${manifest.size} bytes`);
