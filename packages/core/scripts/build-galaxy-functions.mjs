#!/usr/bin/env node
// Regenerates data/galaxy-functions.json: every function the game's own Galaxy gives a map script,
// for the native-call check (src/triggers/native-calls.ts), by name with how many arguments it takes:
//
//   natives   each `native` the core mod's TriggerLibs declare. natives.galaxy leaves some out:
//             AI.galaxy and Tactical/TacticalAI.galaxy declare theirs, and natives_missing.galaxy,
//             which the mirror's keepers write, lists the ones no game file declares
//             (Blizzard's maps call those too: CutsceneFade, StatEventSend).
//   functions each function those files, NativeLib and SwarmLib define or declare, but a static
//             one, which only its own file can call (AICampaignStart, SoundPlay, libNtve_gf_…).
//
// Read from the pinned mirror of the game's data, sc2-arcade-watcher/sc2-game-data at COMMIT, or from
// a local clone of it at that commit given as the first argument. On a new pin, check that FILES
// still names every file with a `native` in it.
//
// Usage: node packages/core/scripts/build-galaxy-functions.mjs [<sc2-game-data clone>]

import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPOSITORY = "sc2-arcade-watcher/sc2-game-data";
const COMMIT = "7be894538d6eac77a9583acfeb5f721e273beee4";
const OUTPUT = fileURLToPath(new URL("../data/galaxy-functions.json", import.meta.url));
const CORE = "mods/core.sc2mod/base.sc2data";
const FILES = [
  ...["natives", "natives_missing", "NativeLib_h", "NativeLib", "AI", "BaseAI", "BuildAI", "CampaignAI", "Computer", "DebugAI", "MeleeAI", "MeleeBuildAI", "MeleeHighAI", "MeleeLowAI", "MeleeWaveAI", "RequirementsAI", "SharedAI"],
  ...["TacticalAI", "TactCampAI", "TactProtAI", "TactTerrAI", "TactZergAI"].map((name) => `Tactical/${name}`),
].map((name) => `${CORE}/TriggerLibs/${name}.galaxy`);
FILES.push(...["SwarmLib_h", "SwarmLib"].map((name) => `mods/swarm.sc2mod/base.sc2data/TriggerLibs/${name}.galaxy`));

const local = process.argv[2];

async function read(relative) {
  if (local) return readFile(path.join(local, relative), "utf8");
  const response = await fetch(`https://raw.githubusercontent.com/${REPOSITORY}/${COMMIT}/${relative}`);
  if (!response.ok) throw new Error(`Fetching ${relative} failed: ${response.status} ${response.statusText}`);
  return response.text();
}

const natives = new Map();
const functions = new Map();
for (const [file, text] of await Promise.all(FILES.map(async (file) => [file, await read(file)]))) {
  // Strings before comments, so a // inside one doesn't start a comment.
  const code = text.replace(/"(?:\\.|[^"\\\n])*"|\/\/[^\n]*/g, (match) => (match.startsWith('"') ? '""' : ""));
  // A type, a name, parameters, then a body or a semicolon, from a line's start: never a call, whose name has no type before it.
  for (const [, native, type, name, params] of code.matchAll(/^[ \t]*(native[ \t]+)?([a-z]\w*(?:<\w+>)?(?:\[\w*\])*)\s+(\w+)\s*\(([^()]*)\)\s*[;{]/gm)) {
    if (["return", "else", "static"].includes(type)) continue;
    const count = params.trim() === "" ? 0 : params.split(",").length;
    const into = native ? natives : functions;
    if (into.has(name) && into.get(name) !== count) throw new Error(`${file}: ${name} takes ${count} arguments here and ${into.get(name)} in an earlier file`);
    into.set(name, count);
  }
}
for (const name of natives.keys()) functions.delete(name);

const byName = (map) => Object.fromEntries([...map].sort(([a], [b]) => (a < b ? -1 : 1)));
const build = (await read(`${CORE}/BuildId.txt`)).trim();
const source = `${REPOSITORY} at ${COMMIT}: the TriggerLibs of mods/core.sc2mod and mods/swarm.sc2mod`;
// One name per line, so a new pin's diff reads.
await writeFile(OUTPUT, `${JSON.stringify({ build, source, natives: byName(natives), functions: byName(functions) }, null, 1)}\n`);
console.log(`${natives.size} natives and ${functions.size} functions of ${build}\n-> ${path.relative(process.cwd(), OUTPUT)}`);
