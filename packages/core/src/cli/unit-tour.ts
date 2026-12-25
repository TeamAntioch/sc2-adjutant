// The unit tour (capture/unit-tour.ts): films the game's units and their Skins in the game, for a
// units gallery.
//
//   npm run unit-tour -- film <units.json> --base <map> --out <folder> [--lighting <id>]
//     films each look the list names ([{"unit": "Stalker", "skin": "StalkerTaldarim"}, ...], with
//     structure, powered, size, settle and death where they apply) on a copy of <map>, the effect tour's base
//     (npm run effect-tour -- base), and cuts <folder>/stills, <folder>/clips and index.html.
//   npm run unit-tour -- cut <folder>
//     cuts a filmed folder's stills and clips again, without the game.
//   npm run unit-tour -- script <units.json>
//     prints the Galaxy a list films with, to check before it's filmed.

import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";

import { cutUnits, filmUnits, type TourUnit, type UnitTourResult, unitTourScript } from "../capture/unit-tour.js";
import { loadHost, requireCapability } from "../host/host.js";
import { loadMachineConfig } from "../host/machine-config.js";

const USAGE = ["Usage: unit-tour film <units.json> --base <map> --out <folder> [--lighting <id>]", "       unit-tour cut <folder>", "       unit-tour script <units.json>"].join("\n");

const log = (line: string): void => console.log(line);

function report({ filmed, missing }: UnitTourResult): void {
  log(`${filmed.length} looks filmed${missing.length ? `; ${missing.length} not: ${missing.join(", ")}` : ""}`);
  if (missing.length) process.exitCode = 1;
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { base: { type: "string" }, out: { type: "string" }, lighting: { type: "string" } } });
  const [command, target] = positionals;
  if (!target) throw new Error(USAGE);
  if (command === "cut") return report(await cutUnits(target, log));
  if (command !== "film" && command !== "script") throw new Error(USAGE);
  const units = JSON.parse(await readFile(target, "utf8")) as TourUnit[];
  if (command === "script") return log(unitTourScript(units));
  if (!values.base || !values.out) throw new Error(USAGE);
  const host = await loadHost(await loadMachineConfig());
  requireCapability(host, "editor.captureTour", "Filming units");
  requireCapability(host, "editor.recordTour", "Filming units");
  report(await filmUnits(host, { units, base: values.base, out: values.out, log, ...(values.lighting ? { lighting: values.lighting } : {}) }));
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
