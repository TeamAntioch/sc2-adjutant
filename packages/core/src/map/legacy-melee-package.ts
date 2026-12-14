// A melee map's package (#213), written by writeMapPackage's old single-function path, cut to what
// a melee map uses: until the melee ticket (#247) makes melee an orchestrator of its own over the
// terrain, objects, MapInfo and catalogs sections (ADR-0032), it stays here, behind writeMapPackage's
// `melee` option.

import { existsSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";

import { enemyAiSettings, unitAi } from "../ai/enemy-ai.js";
import { gameTriggerLibraries } from "../mods/library-galaxy.js";
import { nativeCallWarnings } from "../triggers/native-calls.js";
import { renumberRegions } from "../triggers/renumber-regions.js";
import { describeUnusedKept } from "./editor-changes.js";

import { blueprintCatalog } from "../catalog/catalog-layer.js";
import { checkDoodad, missingDoodadDependencies } from "../catalog/stock-catalog.js";
import { missionTextures } from "../catalog/tileset-textures.js";
import type { CompileRecord } from "../domain/compile-record.js";
import { GAME_DATA_DIR } from "../domain/declared-content.js";
import { isPlaced } from "../domain/mission-blueprint.js";
import { expandDressing } from "../dressing/expand-dressing.js";
import { compiledPathing, pathingCutWarnings, pathWidthWarnings } from "./compiled-pathing.js";
import { catalogModelAnims } from "../catalog/model-anims.js";
import { setBoundaryWarnings } from "../kept-terrain/set-boundaries.js";
import { textureSetTerrainEntries, writeTextureSetXml } from "../kept-terrain/texture-sets.js";
import { hiddenCellMask, writeHiddenBit } from "../terrain/hidden-cells.js";
import { rasterizeTerrain, terraceNotes, terrainHeightAt } from "../terrain/rasterize.js";
import { blockOf } from "../terrain/texture-grid.js";
import { writeCellAttribute } from "../terrain/write-cell-attribute.js";
import { type MapInfoPlayer, writeMapInfo } from "../terrain/write-map-info.js";
import { writeT3CellFlags } from "../terrain/write-t3-cell-flags.js";
import { heightQuantization, writeT3HeightMap } from "../terrain/write-t3-height-map.js";
import { writeT3SyncCliffLevel } from "../terrain/write-t3-sync-cliff-level.js";
import { writeT3SyncHeightMap } from "../terrain/write-t3-sync-height-map.js";
import { writeT3SyncTextureInfo } from "../terrain/write-t3-sync-texture-info.js";
import { writeT3TerrainXml } from "../terrain/write-t3-terrain-xml.js";
import { texelMasks, writeT3TextureMasks } from "../terrain/write-t3-texture-masks.js";
import { meleeInitializationTriggers } from "../triggers/melee-triggers.js";
import { writeMapScript } from "../triggers/write-map-script.js";
import { triggerNameStrings, triggerTextStrings, writeStringsFile } from "../triggers/write-trigger-strings.js";
import { writeTriggersXml } from "../triggers/write-triggers-xml.js";
import { MAPINFO_FOG } from "../domain/unexplored-areas.js";
import { anchorDoodadDefaults } from "./anchor-doodad-defaults.js";
import { hiddenCells } from "./hidden-cells-changes.js";
import { LIGHTING_MAP, lightingMapTga, lightRegionWarnings } from "./light-regions.js";
import { addCoreCosmetic, catalogsMode, GAME_HOTKEYS, GAME_STRINGS, MapCatalogs } from "./map-catalogs.js";
import { assumedPlayableBounds } from "./map-bounds.js";
import { planOwnership } from "./ownership-plan.js";
import { PackageOutput } from "./package-output.js";
import { anchorObjectId, stableObjectId } from "./stable-object-id.js";
import { compositeActors, compositeActorWarnings } from "./write-composite-actors.js";
import { componentVersionFileName, writeComponentVersion } from "./write-component-version.js";
import { writeDocumentHeader } from "./write-document-header.js";
import { DEFAULT_DEPENDENCIES, writeDocumentInfoXml } from "./write-document-info-xml.js";
import { unknownLightWarnings } from "./write-lights.js";
import type { WriteMapPackageOptions } from "./write-map-package.js";
import { writeMinimapTga } from "./write-minimap-tga.js";
import { writeObjectsXml } from "./write-objects-xml.js";
import { missionRegions, numberRegions, writeRegionsXml } from "./write-regions-xml.js";
import { skyWarnings } from "./write-sky.js";
import { t3WaterBuffer, waterWarnings } from "./write-water.js";
import { boundsRegions } from "../triggers/beat-bounds.js";
import { waveWarningRegions } from "../triggers/wave-triggers.js";

/** The catalogs a melee map may carry and stay Melee: the ladder maps' cosmetic ones, and ActorData's Doodad Composites (tested 2026-10-31). */
const MELEE_CATALOGS = new Set(["LightData.xml", "WaterData.xml", "TerrainData.xml", "ActorData.xml"]);

/**
 * Writes a melee map: User players with any race and a random start and no Computer players, a
 * StartLoc point at each start, the stock Melee Initialization trigger, and only the cosmetic
 * catalogs (melee research §4). Returns advice for the author that didn't stop the compile.
 */
export async function writeMeleePackage(options: WriteMapPackageOptions): Promise<{ readonly warnings: readonly string[]; readonly record: CompileRecord }> {
  const melee = options.melee!;
  const { blueprint, outputDir, includeObjects = false, includeRegions = false, savedAt = new Date() } = options;
  const plan = planOwnership({ blueprint, outputDir, melee: true, packageMode: { terrain: "compiled", conversation: "screenplay" } });
  // DocumentInfo and DocumentHeader must agree; the game resolves dependencies from the header.
  const declaredDependencies = options.dependencies ?? blueprint.dependencies ?? DEFAULT_DEPENDENCIES;
  const catalog = blueprintCatalog(blueprint);
  const symmetry = melee.symmetry;
  const terrain = rasterizeTerrain(blueprint, { symmetry, diagonalRampsOnto: melee.diagonalRampsOnto, limitCliffSets: true });
  const dressing = expandDressing(blueprint, terrain);
  const groundAt = (x: number, y: number): number => terrainHeightAt(terrain, blueprint.mapSize.width, x, y);
  const placed = melee.placeUnits ? melee.placeUnits(terrain) : { units: [], warnings: [] };
  // Doodads from campaign packages need their campaign as a dependency, or the Editor shows them
  // as unknown: add what's missing, and say so. A custom mod (a file: dependency) may bring them in
  // through its own dependencies, which we can't see: then only warn.
  const doodadTypes = [...blueprint.anchors.flatMap((anchor) => (anchor.kind === "doodad" && anchor.doodadType ? [anchor.doodadType] : [])), ...dressing.doodads.map((doodad) => doodad.type)];
  const missing = missingDoodadDependencies(doodadTypes, declaredDependencies);
  const customMod = declaredDependencies.find((dependency) => dependency.startsWith("file:"));
  const add = customMod ? [] : [...missing.keys()].filter((dependency) => !dependency.startsWith("("));
  const dependencies = [...declaredDependencies, ...add];
  const dependencyWarnings = [...missing].map(([dependency, types]) =>
    dependency.startsWith("(")
      ? `Doodads ${types.join(", ")} come from a package with no known dependency ${dependency.slice(1, -1)}; add it in the Editor.`
      : customMod
        ? `Doodads ${types.join(", ")} need ${dependency}; check that ${customMod} brings it in, or add it to the blueprint's dependencies.`
        : `Added dependency ${dependency} for doodads ${types.join(", ")}.`,
  );
  const tilesetId = blueprint.tilesetId ?? "KorhalCityEx2";
  const { width, height } = blueprint.mapSize;
  const cellCount = width * height;

  await mkdir(outputDir, { recursive: true });
  const out = new PackageOutput(outputDir, options.previousRecord, options.decisions);

  const quantization = heightQuantization(terrain.heights, terrain.cliffHeights);
  const textureSets = terrain.textureSets;
  const textureNames = missionTextures(catalog, blueprint);
  const terrainXml = writeT3TerrainXml({ tilesetId, width, height, textureSetIndex: 0, cliffCells: terrain.cliffCells, cliffSets: terrain.cliffSets, textures: textureNames, ramps: terrain.ramps, terrainObjects: terrain.terrainObjects, catalog, quantization });
  out.write("t3Terrain.xml", textureSets ? writeTextureSetXml(terrainXml, textureSets.before, textureSets.plan) : terrainXml);
  out.write("t3HeightMap", writeT3HeightMap({ width, height, heights: terrain.heights, cliffHeights: terrain.cliffHeights, cliffLevels: terrain.vertexCliffLevels, quantization }));
  out.write("t3SyncHeightMap", writeT3SyncHeightMap({ width, height, syncHeights: terrain.syncHeights, cliffLevels: terrain.vertexCliffLevels }));
  out.write("t3SyncCliffLevel", writeT3SyncCliffLevel({ width, height, syncCliff: terrain.syncCliff }));
  out.write("t3TextureMasks", writeT3TextureMasks({ width, height, textureWeights: terrain.textureWeights, texelWeights: terrain.texelWeights }));
  const dominantTextureIndices = new Uint32Array(cellCount);
  for (let cell = 0; cell < cellCount; cell++) {
    let dominantLayer = 0;
    let dominantWeight = -1;
    for (let layer = 0; layer < 8; layer++) {
      const weight = terrain.textureWeights[cell * 8 + layer] ?? 0;
      if (weight > dominantWeight) {
        dominantWeight = weight;
        dominantLayer = layer;
      }
    }
    dominantTextureIndices[cell] = dominantLayer;
  }
  const setTextures = textureSets?.plan.textures;
  out.write(
    "t3SyncTextureInfo",
    writeT3SyncTextureInfo({
      width,
      height,
      textureSetCount: setTextures?.setCount ?? 1,
      textureNames: setTextures?.syncNames ?? textureNames,
      dominantTextureIndices,
      textureSetIndices: setTextures ? Uint32Array.from({ length: cellCount }, (_, cell) => setTextures.blockSets[blockOf(setTextures.blocksPerRow, cell % width, Math.floor(cell / width))]!) : new Uint32Array(cellCount).fill(0),
    }),
  );
  const textureSetWarnings = textureSets
    ? [...textureSets.warnings, ...setBoundaryWarnings(textureSets.plan, { ...textureSets.plan.textures, masks: texelMasks(width, height, terrain.texelWeights) }, terrain.cellFlags)]
    : [];
  const hidden = hiddenCells({ width, height, field: hiddenCellMask(blueprint, width, height), packageFlags: undefined, record: options.previousRecord, decisions: options.decisions });
  out.addChanges(hidden.changes);
  if (hidden.entry) out.recordEntries([hidden.entry]);
  out.write("t3CellFlags", writeT3CellFlags({ width, height, flags: writeHiddenBit(terrain.cellFlags, hidden.hidden, hidden.writable) }));
  out.write("t3Water", t3WaterBuffer(blueprint));
  const pathing = compiledPathing(blueprint, terrain, dressing.doodads, catalog, { includeDoodads: includeObjects });
  const cut = new Set<string>();
  const pathingWarnings = [...pathing.warnings, ...pathingCutWarnings(blueprint, terrain, pathing, cut), ...pathWidthWarnings(blueprint, terrain, pathing, cut)];
  if (pathing.cells.some((value) => value !== 0)) out.write("CellAttribute_Pnp", writeCellAttribute(pathing.cells));
  else await out.remove("CellAttribute_Pnp");

  const playable = options.playableBounds ?? assumedPlayableBounds(blueprint);
  out.write("Minimap.tga", writeMinimapTga({ width, height, dominantLayers: dominantTextureIndices, playableBounds: playable }));
  const lightingMap = lightingMapTga(blueprint);
  if (lightingMap) out.write(LIGHTING_MAP, lightingMap);
  else await out.remove(LIGHTING_MAP);
  const players: MapInfoPlayer[] = [
    { id: 0, controller: "Neutral" },
    // Race Any and a random start are MapInfo's blanks: no race name and start location 0.
    ...melee.startLocations.map((_, index) => ({ id: index + 1, controller: "User" as const, team: -1 })),
    { id: 15, controller: "Hostile" },
  ];
  // A Melee Map starts grey (Grey Mask), which Map Status requires (docs/reference/editor-and-engine.md, "Unexplored areas").
  out.write("MapInfo", writeMapInfo({ width, height, tilesetId, fogType: MAPINFO_FOG.grey, playableBounds: playable, players, speedMode: 0, hideErrorsDuringTest: false }));
  out.write("DocumentInfo", writeDocumentInfoXml({ dependencies }));
  out.write(
    "DocumentHeader",
    writeDocumentHeader({
      dependencies,
      documentId: stableObjectId(blueprint.id),
      attributes: {
        "DocInfo/Name": blueprint.title,
        "DocInfo/DescLong": blueprint.summary ?? blueprint.setting,
        "DocInfo/DescShort": blueprint.setting,
        // The Editor numbers these by the player's place in MapInfo, not its id.
        ...Object.fromEntries(players.map((player, index) => [`MapInfo/Player${String(index).padStart(2, "0")}/Name`, playerName(player)])),
      },
    }),
  );

  // Same order as an Editor-saved map's ComponentList.
  const components: { type: string; path: string; locale?: string }[] = [];
  const catalogs = new MapCatalogs();
  // A melee map has the stock trigger, so core's cosmetic data comes here unless the caller gives its own gameData.
  if (options.gameData === undefined) addCoreCosmetic(catalogs, blueprint);
  if (textureSets) catalogs.addEntries(`${GAME_DATA_DIR}TerrainData.xml`, textureSetTerrainEntries(textureSets.plan), "the Blueprint's texture sets");
  for (const [fileName, content] of Object.entries(options.gameData ?? {})) catalogs.addCatalog(`${GAME_DATA_DIR}${fileName}`, content, "the gameData option");
  const catalogFiles = catalogs.files(catalogsMode(plan));
  const customData = catalogFiles.map((file) => file.path.slice(GAME_DATA_DIR.length)).filter((fileName) => !MELEE_CATALOGS.has(fileName));
  if (customData.length > 0) throw new Error(`A melee map can't carry ${customData.join(", ")}: the Editor would call it Custom`);
  if (catalogFiles.length > 0) {
    for (const file of catalogFiles) out.write(file.path, file.content, file.kind);
    components.push({ type: "gada", path: "GameData" });
  }
  components.push({ type: "text", path: "GameText", locale: "enUS" }, { type: "info", path: "DocumentInfo" }, { type: "mapi", path: "MapInfo" }, { type: "trig", path: "Triggers" }, { type: "terr", path: "t3Terrain.xml" });

  if (includeObjects) {
    // Doodads a recipe makes from a model are the map's own, not the catalog's.
    const ownActors = new Set(compositeActors(blueprint).map((actor) => actor.id));
    for (const anchor of blueprint.anchors) {
      if (anchor.kind === "doodad") checkDoodad(catalog, anchor.id, anchor.doodadType, anchor.variation);
    }
    for (const doodad of dressing.doodads) if (!ownActors.has(doodad.type)) checkDoodad(catalog, doodad.id, doodad.type, doodad.variation);
    const aiSettings = enemyAiSettings(blueprint.enemyAi);
    const none = { pitch: undefined, roll: undefined, scale: undefined, unitType: undefined, player: undefined, pointType: undefined, cameraTarget: undefined, cameraValues: undefined, doodadType: undefined, variation: undefined, tint: undefined, forcePlacement: undefined, resources: undefined, flags: undefined, ai: undefined };
    out.write(
      "Objects",
      writeObjectsXml({
        anchors: [
          ...blueprint.anchors.filter(isPlaced).map((anchor) => ({
            ...none,
            id: anchorObjectId(anchor),
            name: anchor.name,
            zoneId: anchor.zoneId,
            kind: anchor.kind,
            position: { x: anchor.position.x, y: anchor.position.y, z: anchor.position.z ?? (anchor.kind === "doodad" ? groundAt(anchor.position.x, anchor.position.y) : 0) },
            rotation: anchor.rotation ?? (anchor.kind === "doodad" ? anchorDoodadDefaults(anchor.id).rotation : 0),
            pitch: anchor.pitch,
            roll: anchor.roll,
            scale: (anchor.scale ?? (anchor.kind === "doodad" ? anchorDoodadDefaults(anchor.id).scale : undefined)) as number | readonly [number, number, number] | undefined,
            unitType: anchor.unitType,
            player: anchor.player,
            pointType: anchor.pointType,
            cameraTarget: anchor.cameraTarget,
            cameraValues: anchor.cameraValues,
            doodadType: anchor.doodadType,
            variation: anchor.variation,
            tint: anchor.tint,
            forcePlacement: anchor.forcePlacement,
            resources: anchor.resources,
            flags: anchor.flags,
            // Enemy heroes and camp Sentries stay home and aren't rebuilt.
            ai: anchor.kind === "unit" && anchor.unitType && anchor.player !== undefined && anchor.player >= 2 ? unitAi(aiSettings, anchor.unitType) : undefined,
          })),
          // A melee map's start locations, named as the Editor names them.
          ...melee.startLocations.map((start, index) => ({
            ...none,
            id: stableObjectId(`${blueprint.id}/start/${index}`),
            name: `Start Location ${String(index + 1).padStart(3, "0")}`,
            zoneId: "",
            kind: "point" as const,
            position: { x: start.x, y: start.y, z: 0 },
            rotation: 0,
            pointType: "StartLoc",
          })),
          // Resource bases and plates, as placed units.
          ...placed.units.map((unit) => ({
            ...none,
            id: stableObjectId(unit.id),
            name: unit.id,
            zoneId: unit.zoneId,
            kind: "unit" as const,
            position: { x: unit.x, y: unit.y, z: 0 },
            rotation: unit.rotation,
            unitType: unit.unitType,
            player: unit.player,
            resources: unit.resources,
            ai: unit.ai,
          })),
          ...dressing.doodads.map((doodad) => ({
            ...none,
            id: stableObjectId(doodad.id),
            name: doodad.id,
            zoneId: doodad.setPieceId ?? "",
            kind: "doodad" as const,
            position: { x: doodad.x, y: doodad.y, z: doodad.z },
            rotation: doodad.rotation,
            pitch: doodad.pitch,
            roll: doodad.roll,
            scale: doodad.scale,
            doodadType: doodad.type,
            variation: doodad.variation,
            tint: doodad.tint,
            forcePlacement: doodad.forcePlacement,
            flags: doodad.flags ? [...doodad.flags] : undefined,
          })),
        ],
      }),
      "objects",
    );
    components.push({ type: "plob", path: "Objects" });
  }

  const regions = includeRegions ? missionRegions(blueprint, dressing.setPieces, waveWarningRegions(blueprint), boundsRegions(blueprint)) : [];
  const regionIds = numberRegions(regions.length, new Set());
  if (includeRegions) {
    out.write("Regions", writeRegionsXml({ regions, ids: regionIds }), "regions");
    components.push({ type: "regi", path: "Regions" });
  }

  // The stock Melee Initialization trigger in place of the Mission's.
  const stock = meleeInitializationTriggers();
  const triggers = includeRegions ? renumberRegions(stock, regionIds, regions.flatMap((region, index) => (region.source.kind === "bounds" ? [regionIds[index]!] : []))) : stock;
  out.write("Triggers", writeTriggersXml(triggers), "triggers");
  out.write("MapScript.galaxy", writeMapScript({ mapName: blueprint.title, triggers, ...(options.libraries ? { libraries: options.libraries } : {}) }), "mapscript");
  catalogs.addStrings(GAME_STRINGS, { "DocInfo/Name": blueprint.title, "DocInfo/DescLong": blueprint.summary ?? blueprint.setting, "DocInfo/DescShort": blueprint.setting, ...triggerTextStrings(triggers) }, "the Mission's name and triggers");
  out.write(GAME_STRINGS, writeStringsFile(catalogs.strings(GAME_STRINGS)), "strings");
  out.write("enUS.SC2Data/LocalizedData/TriggerStrings.txt", writeStringsFile(triggerNameStrings(triggers)), "strings");
  const hotkeys = catalogs.strings(GAME_HOTKEYS);
  if (Object.keys(hotkeys).length > 0) out.write(GAME_HOTKEYS, writeStringsFile(hotkeys), "strings");

  for (const component of components) out.write(componentVersionFileName(component.path), writeComponentVersion({ type: component.type, savedAt }), "version");
  const componentLines = components.map((component) => `  <DataComponent Type="${component.type}"${component.locale ? ` Locale="${component.locale}"` : ""}>${component.path}</DataComponent>`);
  out.write("ComponentList.SC2Components", `<?xml version="1.0" encoding="utf-8"?>\n<Components>\n  <Optimized/>\n${componentLines.join("\n")}\n</Components>\n`, plan.componentListKind);

  const record = await out.finish(options.dryRun ? undefined : options.saveRecord, { dryRun: options.dryRun ?? false });
  // The map script as written, its calls against the functions in reach (#170): the game compiles it on every load.
  const mapScript = path.join(outputDir, "MapScript.galaxy");
  const callWarnings = !options.dryRun && existsSync(mapScript) ? nativeCallWarnings(await readFile(mapScript, "utf8"), options.libraries ?? gameTriggerLibraries()) : [];
  return {
    record,
    warnings: [
      ...out.unusedKept.map((entry) => describeUnusedKept(entry, blueprint)),
      ...dependencyWarnings,
      ...terrain.textureWarnings,
      ...textureSetWarnings,
      ...terrain.terrainObjectWarnings,
      ...terraceNotes(terrain.terraces),
      ...dressing.warnings,
      ...compositeActorWarnings(compositeActors(blueprint), await catalogModelAnims(catalog)),
      ...pathingWarnings,
      ...placed.warnings,
      ...callWarnings,
      ...unknownLightWarnings(blueprint),
      ...lightRegionWarnings(blueprint),
      ...skyWarnings(blueprint, terrain.syncCliff),
      ...waterWarnings(blueprint, terrain),
    ],
  };
}

/** A player's name as the Editor gives it. */
function playerName(player: MapInfoPlayer): string {
  return player.controller === "Neutral" ? "Neutral" : player.controller === "Hostile" ? "Hostile" : `Player ${player.id}`;
}
