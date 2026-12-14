// The missionData section (ADR-0032): the map-local catalogs, game strings and hotkeys, built by entry
// in the map catalogs builder (map-catalogs.ts). Its own contributors are core's cosmetic data, the
// Mechanics, a generated map's texture sets, the Declared Content's entries and the gameData option;
// the sections before it hand theirs over (the Kept texture sets, the triggers' strings, the
// conversation, the Blueprint's doodads). Written whole when the compile owns the Mission's data,
// else merged by entry beside the Kept ones.

import { GAME_DATA_DIR } from "../../domain/declared-content.js";
import type { MissionBlueprint } from "../../domain/mission-blueprint.js";
import { textureSetTerrainEntries } from "../../kept-terrain/texture-sets.js";
import type { GeneratedTextureSets } from "../../terrain/generated-texture-sets.js";
import type { MechanicGameDataMade } from "../../triggers/build-mission-triggers.js";
import { writeStringsFile } from "../../triggers/write-trigger-strings.js";
import { addCoreCosmetic, addMechanicData, catalogsMode, GAME_HOTKEYS, GAME_STRINGS, MapCatalogs } from "../map-catalogs.js";
import { addDeclaredCatalogs, type MissionDeclared } from "../mission-declared.js";
import type { OwnershipPlan } from "../ownership-plan.js";
import type { PackageOperation, SectionResult } from "../package-sections.js";
import { TERRAIN_DATA } from "../zones-beside-kept.js";

export type MissionDataInput = {
  /** The Blueprint, whose cosmetic data (Lights, water, Composites, the tileset's override) core writes. */
  readonly blueprint: MissionBlueprint;
  /** Whether the compile writes the Mission's data: core's cosmetic data and the Mechanics' come with the Blueprint's triggers, and beside Kept terrain the map's data is Kept. */
  readonly compilesData: boolean;
  /** Each Mechanic's buildGameData, run once for this compile. */
  readonly mechanicData: MechanicGameDataMade;
  /** The Light ids the Cinematics switch to: a Plugin's Light among them is written too. */
  readonly cinematicLights: readonly string[];
  /** A generated map's own texture sets, each tileset's textures in a CTerrain override. */
  readonly textureSets?: GeneratedTextureSets;
  /** The entries and strings the sections before this one contributed, in their order. */
  readonly handedOver: readonly MapCatalogs[];
  /** The Declared Content, whose catalog entries are a contributor. */
  readonly declared?: MissionDeclared;
  /** A caller's own catalog files, by GameData file name. */
  readonly gameData: Readonly<Record<string, string>>;
  /** Whether the map's GameStrings are written: they come with its triggers. */
  readonly writesStrings: boolean;
};

export function missionDataSection(input: MissionDataInput, plan: OwnershipPlan): SectionResult {
  const catalogs = new MapCatalogs();
  if (input.compilesData) addCoreCosmetic(catalogs, input.blueprint, input.cinematicLights);
  addMechanicData(catalogs, input.mechanicData);
  // Each set's tileset lists its textures in a map-local CTerrain override, or the Editor swaps them for the tileset's own (ADR-0016).
  if (input.textureSets) catalogs.addEntries(TERRAIN_DATA, textureSetTerrainEntries(input.textureSets.plan), "the Blueprint's texture sets");
  for (const handed of input.handedOver) catalogs.add(handed);
  // The Blueprint's Declared Content's catalog entries, beside the compile's own (mission-declared.ts).
  if (input.declared) addDeclaredCatalogs(catalogs, input.declared);
  // A caller's own catalog files are a contributor too, by entry like the rest.
  for (const [fileName, content] of Object.entries(input.gameData)) catalogs.addCatalog(`${GAME_DATA_DIR}${fileName}`, content, "the gameData option");

  // Written whole when the compile owns the Mission's data, else merged by entry beside the Kept ones.
  const files = catalogs.files(catalogsMode(plan));
  const operations: PackageOperation[] = files.map((file) => ({ kind: "write", file: file.path, content: file.content, as: file.kind }));
  if (input.writesStrings) operations.push({ kind: "write", file: GAME_STRINGS, content: writeStringsFile(catalogs.strings(GAME_STRINGS)), as: "strings" });
  const hotkeys = catalogs.strings(GAME_HOTKEYS);
  if (Object.keys(hotkeys).length > 0) operations.push({ kind: "write", file: GAME_HOTKEYS, content: writeStringsFile(hotkeys), as: "strings" });
  return {
    operations,
    components: [...(files.length > 0 ? [{ type: "gada", path: "GameData" }] : []), ...(input.writesStrings ? [{ type: "text", path: "GameText", locale: "enUS" }] : [])],
  };
}
