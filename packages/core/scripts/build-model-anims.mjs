#!/usr/bin/env node
// Regenerates data/model-anims.json whole: the animations of every model in the ModelData a Mission
// on Void Story loads (CAMPAIGN_CATALOGS, from the pinned sc2-game-data mirror), read from the
// install's own .m3 and .m3a files. It takes about a minute.
//
//   pnpm --filter @team-antioch/sc2-adjutant run build
//   SC2_CASC_TOOL=<extractor> node packages/core/scripts/build-model-anims.mjs <StarCraft II folder> [--missing <file>]
//
// The model files are about 6 GB, so they're extracted in parts into a scratch folder, each part
// deleted once read (ADR-0027: none of it is kept or committed). It prints how the entries it
// replaces differ, and counts the models it couldn't record; --missing writes each one with its
// reason to a file.
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { readM3Sequences } from "../dist/catalog/m3-sequences.js";
import { bundledModelAnims, CAMPAIGN_CATALOGS, campaignModelData, MODEL_ANIMS_PATH, packModelAnims } from "../dist/catalog/model-anims.js";
import { modelAnimsChanges, StorageAnims, stockModelAnims } from "../dist/catalog/stock-model-anims.js";
import { extractInto, scratchFolder, storageArgument, storagePath } from "./casc-tool.mjs";

const install = storageArgument("build-model-anims.mjs", "[--missing <file>]");
const missingAt = process.argv.indexOf("--missing");
const missingFile = missingAt > 0 ? process.argv[missingAt + 1] : undefined;
if (missingAt > 0 && !missingFile) {
  console.error("--missing takes the file to write");
  process.exit(2);
}

/** The parts of Assets/ extracted together: each of these folders' own, then everything else's. */
const PARTS = [["Units"], ["Buildings", "Portraits"], ["StoryModeCharacters", "StoryModeProps", "StoryModeScenes", "StoryModeSets"], ["Doodads"]];
const separator = "[\\\\/]";
const mods = `(?:${CAMPAIGN_CATALOGS.map((mod) => storagePath(...mod.split("/"))).join("|")})${separator}${storagePath("base.sc2assets", "Assets")}${separator}`;
const folders = (names) => `(?:${names.join("|")})${separator}`;
const patterns = [...PARTS.map(folders), `(?!${folders(PARTS.flat())})`].map((part) => `^${mods}${part}.*\\.m3a?$`);

const storage = new StorageAnims();
const scratch = scratchFolder("model-anims");
/** Extracts one part, adds what its files hold to `storage`, and deletes them. */
async function readPart(pattern, number) {
  const folder = path.join(scratch, `part-${number}`);
  await mkdir(folder);
  await extractInto(install, [pattern], folder);
  let read = 0;
  for (const entry of await readdir(folder, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath, entry.name);
    const at = path.relative(folder, file).split(path.sep).join("/");
    try {
      storage.add(at, { anims: readM3Sequences(await readFile(file)) });
    } catch (error) {
      storage.add(at, { error: error.message });
    }
    read++;
  }
  await rm(folder, { recursive: true, force: true });
  // An extractor that matches nothing would otherwise drop every model in the part.
  if (read === 0) throw new Error(`The extractor gave no files for ${pattern}`);
  console.log(`part ${number} of ${patterns.length}: ${read} files`);
}
// Two at a time: an extraction uses one core, and more would hold more of the 6 GB on disk at once.
const waiting = [...patterns.entries()];
await Promise.all(
  [1, 2].map(async () => {
    for (let next = waiting.shift(); next; next = waiting.shift()) await readPart(next[1], next[0] + 1);
  }),
);

const { anims, missing, partial } = stockModelAnims(await campaignModelData(scratch), storage);
const before = await bundledModelAnims();
await writeFile(MODEL_ANIMS_PATH, packModelAnims(anims));

const changes = modelAnimsChanges(before, anims);
if (changes.length) console.log(`${changes.length} of the ${Object.keys(before).length} models recorded before changed:\n${changes.map((line) => `  ${line}`).join("\n")}`);
if (storage.conflicts.size) console.log(`Files that differ between mods, the last loaded read:\n${[...storage.conflicts].map((file) => `  ${file}`).join("\n")}`);
if (partial.length) console.log(`Recorded without a RequiredAnims file:\n${partial.map(({ id, file, reason }) => `  ${id}: ${file} ${reason}`).join("\n")}`);
const unreadable = missing.filter(({ reason }) => !reason.startsWith("the install has no "));
if (unreadable.length) console.log(`Not recorded:\n${unreadable.map(({ id, reason }) => `  ${id}: ${reason}`).join("\n")}`);
console.log(`Not recorded, their files not in the install: ${missing.length - unreadable.length} models${missingFile ? "" : " (--missing <file> lists them)"}`);
if (missingFile) await writeFile(missingFile, missing.map(({ id, reason }) => `${id}: ${reason}\n`).sort().join(""));
console.log(`${Object.keys(anims).length} models -> ${path.relative(process.cwd(), MODEL_ANIMS_PATH)}`);
