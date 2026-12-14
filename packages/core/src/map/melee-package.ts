// A melee map's package (#213), compiled by its own orchestrator (ADR-0032): the terrain, pathing,
// lighting map, objects with the start locations, MapInfo and the cosmetic catalogs, the sections
// a Mission's package has too, beside the stock Melee Initialization trigger. It reads the Melee
// Map Blueprint's ground (meleeGround), never a Mission Blueprint, so no Mission rule runs in it.

import { existsSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";

import { blueprintCatalog } from "../catalog/catalog-layer.js";
import { type MeleeMapBlueprint, meleeGround, meleePlayableBounds } from "../domain/melee-map-blueprint.js";
import { MAPINFO_FOG } from "../domain/unexplored-areas.js";
import { gameTriggerLibraries } from "../mods/library-galaxy.js";
import { rasterizeTerrain, terrainHeightAt } from "../terrain/rasterize.js";
import type { Rot180 } from "../terrain/symmetry.js";
import type { MapInfoPlayer } from "../terrain/write-map-info.js";
import { meleeInitializationTriggers } from "../triggers/melee-triggers.js";
import { nativeCallWarnings } from "../triggers/native-calls.js";
import { checkMeleeMap, type MeleeReport } from "./melee-checks.js";
import { type MeleeMain, placeMeleeUnits } from "./melee-mains.js";
import { MeleeRuleError } from "./melee-rules.js";
import { planOwnership } from "./ownership-plan.js";
import { PackageOutput } from "./package-output.js";
import { applyOperations, combineSections, packageView, type RanSection, type SectionName, type SectionResult } from "./package-sections.js";
import { componentListSection } from "./sections/component-list-section.js";
import { lightingMapSection } from "./sections/lighting-map-section.js";
import { compiledMapInfo } from "./sections/map-info-section.js";
import { missionDataSection } from "./sections/mission-data-section.js";
import { objectsSection } from "./sections/objects-section.js";
import { pathingSection } from "./sections/pathing-section.js";
import { terrainSection } from "./sections/terrain-section.js";
import { stockTriggersSection } from "./sections/triggers-section.js";
import { VOID_MOD } from "./write-document-info-xml.js";

export type MeleePackageInput = {
  /** The whole map: the half and its rotation (#214). */
  readonly blueprint: MeleeMapBlueprint;
  /** The rotation the two halves keep to: the terrain and resource bases are drawn to match. */
  readonly symmetry: Rot180;
  /** The mains (#215): a ramp connection up onto one is always the Editor's diagonal ramp. */
  readonly mains: readonly MeleeMain[];
  /** Each spawn's start location, at its town hall's centre: Player 1's first. */
  readonly starts: readonly { readonly x: number; readonly y: number }[];
  readonly outputDir: string;
  /** Timestamp recorded in each component's .version file. */
  readonly savedAt: Date;
};

/**
 * Writes a melee map's package to `outputDir`: User players with any race and a random start and no
 * Computer players, a StartLoc point at each start, the stock Melee Initialization trigger, and only
 * the cosmetic catalogs (melee research §4). The map's units are the standard bases and plates, and
 * a drawn map that breaks a melee rule throws a MeleeRuleError before anything is written. Returns
 * the distance report, and advice for the author that didn't stop the compile.
 */
export async function writeMeleePackage(input: MeleePackageInput): Promise<{ readonly warnings: readonly string[]; readonly report: MeleeReport }> {
  const { blueprint, symmetry, mains, starts, outputDir } = input;
  const ground = meleeGround(blueprint);
  const plan = planOwnership({ blueprint: ground, outputDir, packageMode: { terrain: "compiled" } });
  const catalog = blueprintCatalog(ground);
  const terrain = rasterizeTerrain(ground, { symmetry, diagonalRampsOnto: new Set(mains.map((main) => main.zoneId)), limitCliffSets: true });
  const placed = placeMeleeUnits(blueprint, mains, terrain, symmetry);
  const checked = checkMeleeMap({ blueprint, mains, terrain, units: placed.units, starts, symmetry });
  if (checked.errors.length > 0) throw new MeleeRuleError(checked.errors);
  // Void (Mod) alone, as on every ladder map: the game adds the multiplayer balance mods for melee.
  const dependencies = [VOID_MOD];
  // A melee map has no Mission's descriptions: its summary, or its title, stands for them.
  const description = blueprint.summary ?? blueprint.title;
  const players: MapInfoPlayer[] = [
    { id: 0, controller: "Neutral" },
    // Race Any and a random start are MapInfo's blanks: no race name and start location 0.
    ...starts.map((_, index) => ({ id: index + 1, controller: "User" as const, team: -1 })),
    { id: 15, controller: "Hostile" },
  ];
  const pkg = packageView(outputDir);

  await mkdir(outputDir, { recursive: true });
  const ran: RanSection[] = [];
  const run = async (name: SectionName, result: SectionResult | Promise<SectionResult>): Promise<void> => void ran.push({ name, result: await result });
  await run("terrain", terrainSection({ blueprint: ground, terrain, catalog }, plan, pkg));
  // A melee map has no dressing: nothing but its own units stands on the ground.
  await run("pathing", pathingSection({ blueprint: ground, terrain, doodads: [], catalog, includeDoodads: true }, plan));
  await run("lightingMap", lightingMapSection({ blueprint: ground }, plan));
  await run("mapInfo", {
    operations: compiledMapInfo({
      blueprint: ground,
      terrain,
      dependencies,
      playableBounds: meleePlayableBounds(blueprint),
      // A Melee Map starts grey (Grey Mask), which Map Status requires (docs/reference/editor-and-engine.md, "Unexplored areas").
      mapInfo: { fogType: MAPINFO_FOG.grey, players, speedMode: 0, hideErrorsDuringTest: false },
      descriptions: { name: blueprint.title, long: description, short: description },
      // The Editor numbers these by the player's place in MapInfo, not its id.
      playerNames: Object.fromEntries(players.map((player, index) => [`MapInfo/Player${String(index).padStart(2, "0")}/Name`, playerName(player)])),
    }),
    components: [
      { type: "info", path: "DocumentInfo" },
      { type: "mapi", path: "MapInfo" },
    ],
  });
  await run(
    "objects",
    objectsSection(
      {
        blueprint: ground,
        dressing: { doodads: [], warnings: [] },
        placed,
        startLocations: starts,
        groundAt: (x, y) => terrainHeightAt(terrain, ground.mapSize.width, x, y),
        catalog,
        includeObjects: true,
      },
      plan,
      pkg,
    ),
  );
  // The stock Melee Initialization trigger, which any other trigger, or this one changed, makes Custom.
  await run(
    "triggers",
    stockTriggersSection({
      triggers: meleeInitializationTriggers(),
      mapName: blueprint.title,
      nameStrings: { "DocInfo/Name": blueprint.title, "DocInfo/DescLong": description, "DocInfo/DescShort": description },
      by: "the melee map's name and trigger",
    }),
  );
  // Only core's cosmetic catalogs, which a map the Editor calls Melee may carry (melee-status.ts).
  await run(
    "missionData",
    missionDataSection(
      {
        blueprint: ground,
        compilesData: true,
        mechanicData: [],
        cinematicLights: [],
        ...(terrain.textureSets ? { textureSets: terrain.textureSets } : {}),
        handedOver: ran.flatMap(({ result }) => (result.catalogs ? [result.catalogs] : [])),
        gameData: {},
        writesStrings: true,
      },
      plan,
    ),
  );
  await run("componentList", componentListSection({ components: ran.flatMap(({ result }) => result.components ?? []), savedAt: input.savedAt }, plan));

  const { operations } = combineSections(ran);
  const out = new PackageOutput(outputDir);
  await applyOperations(out, operations, ran.map(({ result }) => result));
  await out.finish(undefined, {});
  // The map script as written, its calls against the game's functions (#170): the game compiles it on every load.
  const mapScript = path.join(outputDir, "MapScript.galaxy");
  const callWarnings = existsSync(mapScript) ? nativeCallWarnings(await readFile(mapScript, "utf8"), gameTriggerLibraries()) : [];
  return { warnings: [...ran.flatMap(({ result }) => result.warnings ?? []), ...callWarnings], report: checked.report };
}

/** A player's name as the Editor gives it. */
function playerName(player: MapInfoPlayer): string {
  return player.controller === "Neutral" ? "Neutral" : player.controller === "Hostile" ? "Hostile" : `Player ${player.id}`;
}
