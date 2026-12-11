import { copyFile, readFile } from "node:fs/promises";

// A single browser build is authoritative for development and public release assets.
const read = name => readFile(new URL(name, import.meta.url));
const [manifest, companion, root, nested, lock, versions] = await Promise.all(
  ["manifest.json", "calendar-companion/manifest.json", "package.json", "calendar-companion/package.json", "package-lock.json", "versions.json"]
    .map(async name => JSON.parse(await read(name)))
);
if (manifest.id !== "yoofloe" || manifest.isDesktopOnly !== false ||
    [root, nested, lock, lock.packages[""]].some(pkg => pkg.version !== manifest.version) ||
    JSON.stringify(manifest) !== JSON.stringify(companion) || versions[manifest.version] !== manifest.minAppVersion)
  throw Error("The manifests, packages, lockfile and Obsidian compatibility feed must agree.");
if (!(await read("styles.css")).equals(await read("calendar-companion/styles.css")))
  throw Error("The public styles and companion styles differ.");
await import("./calendar-companion/build.mjs");
for (const name of ["main.js", "manifest.json", "styles.css"]) {
  await copyFile(new URL(`./calendar-companion/dist/${name}`, import.meta.url), new URL(`./${name}`, import.meta.url));
}
