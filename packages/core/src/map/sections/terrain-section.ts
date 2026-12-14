// The terrain section (ADR-0032): the t3 terrain files, their cell flags and water. Compiled whole
// when the compile owns the terrain; beside Kept ground, the generating Zones' cells written into
// the package's own files (zones-beside-kept.ts), whose files the package keeps.

import type { Catalog } from "../../catalog/catalog-layer.js";
import { missionTextures } from "../../catalog/tileset-textures.js";
import { type CompileRecord, type CompileRecordEntry, entryName } from "../../domain/compile-record.js";
import type { MissionBlueprint } from "../../domain/mission-blueprint.js";
import { readCellFlagCells } from "../../kept-terrain/kept-cliffs.js";
import { setBoundaryWarnings } from "../../kept-terrain/set-boundaries.js";
import { writeTextureSetXml } from "../../kept-terrain/texture-sets.js";
import { CELL_FLAG_HIDDEN } from "../../terrain/cliffs.js";
import { hiddenCellMask, writeHiddenBit } from "../../terrain/hidden-cells.js";
import { type TerrainRasterizationResult, terraceNotes } from "../../terrain/rasterize.js";
import { blockOf } from "../../terrain/texture-grid.js";
import { writeT3CellFlags } from "../../terrain/write-t3-cell-flags.js";
import { heightQuantization, writeT3HeightMap } from "../../terrain/write-t3-height-map.js";
import { writeT3SyncCliffLevel } from "../../terrain/write-t3-sync-cliff-level.js";
import { writeT3SyncHeightMap } from "../../terrain/write-t3-sync-height-map.js";
import { writeT3SyncTextureInfo } from "../../terrain/write-t3-sync-texture-info.js";
import { writeT3TerrainXml } from "../../terrain/write-t3-terrain-xml.js";
import { texelMasks, writeT3TextureMasks } from "../../terrain/write-t3-texture-masks.js";
import { catalogEntries } from "../catalog-entries.js";
import type { EditorChange, EditorDecisions } from "../editor-changes.js";
import { hiddenCells } from "../hidden-cells-changes.js";
import { MapCatalogs } from "../map-catalogs.js";
import type { OwnershipPlan } from "../ownership-plan.js";
import type { PackageOperation, PackageView, SectionResult } from "../package-sections.js";
import { skyWarnings } from "../write-sky.js";
import { t3WaterBuffer, waterWarnings } from "../write-water.js";
import { TERRAIN_DATA, type ZonesBesideKept } from "../zones-beside-kept.js";
import { setDoodadHeights } from "../edit-kept-objects.js";

export type TerrainInput = {
  /** The Blueprint the terrain was drawn from: its tileset, size, textures, hidden cells, water and sky. */
  readonly blueprint: MissionBlueprint;
  /** The terrain as drawn: the generator's, or beside Kept ground the package's with the Zones in it. */
  readonly terrain: TerrainRasterizationResult;
  /** Beside Kept ground, the generating Zones written into the package's terrain. */
  readonly besideKept?: ZonesBesideKept;
  readonly catalog: Catalog;
  readonly previousRecord?: CompileRecord;
  readonly decisions?: EditorDecisions;
};

export async function terrainSection(input: TerrainInput, plan: OwnershipPlan, pkg: PackageView): Promise<SectionResult> {
  const { blueprint, terrain, besideKept, catalog, previousRecord, decisions } = input;
  const operations: PackageOperation[] = [];
  const entries: CompileRecordEntry[] = [];
  const changes: EditorChange[] = [];
  const catalogs = new MapCatalogs();
  const kept = plan.keptFilesOf("terrain");
  if (kept.length > 0) operations.push({ kind: "keep", files: kept });
  const { width, height } = blueprint.mapSize;
  const cellCount = width * height;

  if (besideKept) {
    const { zones } = besideKept;
    for (const entry of zones.entries) operations.push({ kind: "write-cells", file: entry.file, content: zones.files[entry.file], entries: [entry] });
    // Texture sets change lines and blocks beyond the Zones' cells (ADR-0016): written even with no cell to own.
    if (zones.textureSetsChanged) {
      for (const file of ["t3Terrain.xml", "t3SyncTextureInfo"] as const) if (!zones.entries.some((entry) => entry.file === file)) operations.push({ kind: "write-cells", file, content: zones.files[file], entries: [] });
    }
    entries.push(...zones.textureSets);
    // Each set's tileset lists its textures in a map-local CTerrain override, or the Editor swaps them for the tileset's own (ADR-0016).
    // Written whenever the last compile wrote one too, so a dropped set's override goes.
    const hadTerrain = (previousRecord?.entries ?? []).some((entry) => entry.kind === "catalog-entry" && entry.file === TERRAIN_DATA && entry.id.startsWith("CTerrain:"));
    if (zones.textureSetTerrain.length > 0 || hadTerrain) {
      // A kept set's override stays as the package has it: rewritten as it stands, so the merge doesn't drop the entry it recorded.
      const terrainData = zones.keptSetTilesets.length ? await pkg.text(TERRAIN_DATA) : undefined;
      const keptOverrides = terrainData
        ? catalogEntries(terrainData).filter((entry) => entry.className === "CTerrain" && entry.id !== undefined && zones.keptSetTilesets.includes(entry.id)).map((entry) => `    ${entry.text.trim()}`)
        : [];
      // Added even with none, so the file is merged and a dropped set's override goes.
      catalogs.addEntries(TERRAIN_DATA, zones.textureSetTerrain, "the Blueprint's texture sets");
      catalogs.addEntries(TERRAIN_DATA, keptOverrides, "the kept texture sets");
    }
    changes.push(...besideKept.changes);
    if (besideKept.hiddenCells) entries.push(besideKept.hiddenCells);
    if (zones.doodadHeights.size > 0) operations.push({ kind: "amend", file: "Objects", change: (text) => setDoodadHeights(text, zones.doodadHeights) });
  }

  // A generated map's own texture sets (ADR-0016): their names, slots and blocks written into the terrain as planned.
  const textureSets = terrain.textureSets;
  if (plan.owner("terrain") === "compile") {
    const tilesetId = blueprint.tilesetId ?? "KorhalCityEx2";
    // Ours when the heights fit it, else wider, as the Editor saves a map with high cliffs.
    const quantization = heightQuantization(terrain.heights, terrain.cliffHeights);
    const textureNames = missionTextures(catalog, blueprint);
    const terrainXml = writeT3TerrainXml({
      tilesetId,
      width,
      height,
      textureSetIndex: 0,
      cliffCells: terrain.cliffCells,
      cliffSets: terrain.cliffSets,
      textures: textureNames,
      ramps: terrain.ramps,
      terrainObjects: terrain.terrainObjects,
      catalog,
      quantization,
    });
    const write = (file: string, content: string | Uint8Array): void => void operations.push({ kind: "write", file, content });
    write("t3Terrain.xml", textureSets ? writeTextureSetXml(terrainXml, textureSets.before, textureSets.plan) : terrainXml);
    write("t3HeightMap", writeT3HeightMap({ width, height, heights: terrain.heights, cliffHeights: terrain.cliffHeights, cliffLevels: terrain.vertexCliffLevels, quantization }));
    write("t3SyncHeightMap", writeT3SyncHeightMap({ width, height, syncHeights: terrain.syncHeights, cliffLevels: terrain.vertexCliffLevels }));
    write("t3SyncCliffLevel", writeT3SyncCliffLevel({ width, height, syncCliff: terrain.syncCliff }));
    write("t3TextureMasks", writeT3TextureMasks({ width, height, textureWeights: terrain.textureWeights, texelWeights: terrain.texelWeights }));
    // With texture sets, set_count sets of 8 names, and each cell on its block's set.
    const setTextures = textureSets?.plan.textures;
    write(
      "t3SyncTextureInfo",
      writeT3SyncTextureInfo({
        width,
        height,
        textureSetCount: setTextures?.setCount ?? 1,
        textureNames: setTextures?.syncNames ?? textureNames,
        dominantTextureIndices: dominantTextureLayers(terrain, cellCount),
        textureSetIndices: setTextures
          ? Uint32Array.from({ length: cellCount }, (_, cell) => setTextures.blockSets[blockOf(setTextures.blocksPerRow, cell % width, Math.floor(cell / width))]!)
          : new Uint32Array(cellCount).fill(0),
      }),
    );

    // The hidden bit, as the Zones' hiddenCells say, but where the Editor changed it (src/map/hidden-cells-changes.ts).
    // A kept terrain file keeps t3CellFlags as the Editor saved it (PackageOutput), so the compile writes no bit of it.
    const discarded = Array.isArray(decisions?.discard) ? decisions.discard : [];
    const keptByAuthor = Array.isArray(decisions?.keep) ? decisions.keep : [];
    const flagsKept =
      (previousRecord?.kept ?? []).some((entry) => entry.kind === "file" && entry.path.startsWith("t3") && !discarded.includes(entryName(entry))) || keptByAuthor.some((name) => name.startsWith("file:t3"));
    const packageFlags = previousRecord ? await readCellFlagCells(pkg.root, width, height) : undefined;
    const hidden = hiddenCells({ width, height, field: hiddenCellMask(blueprint, width, height), packageFlags, record: previousRecord, decisions });
    if (!flagsKept) {
      changes.push(...hidden.changes);
      if (hidden.entry) entries.push(hidden.entry);
    }
    write(
      "t3CellFlags",
      writeT3CellFlags({
        width,
        height,
        // A cell the author kept takes the package's bit.
        flags: writeHiddenBit(packageFlags && hidden.writable.includes(0) ? writeHiddenBit(terrain.cellFlags, Uint8Array.from(packageFlags, (flags) => (flags & CELL_FLAG_HIDDEN ? 1 : 0))) : terrain.cellFlags, hidden.hidden, hidden.writable),
      }),
    );
    write("t3Water", t3WaterBuffer(blueprint));
  }

  // Where the sets meet, the boundary needs cover, as beside Kept ground (#539).
  const textureSetWarnings = textureSets
    ? [...textureSets.warnings, ...setBoundaryWarnings(textureSets.plan, { ...textureSets.plan.textures, masks: texelMasks(width, height, terrain.texelWeights) }, terrain.cellFlags)]
    : [];
  return {
    operations,
    entries,
    changes,
    catalogs,
    components: [{ type: "terr", path: "t3Terrain.xml" }],
    warnings: [
      ...terrain.textureWarnings,
      ...textureSetWarnings,
      ...terrain.terrainObjectWarnings,
      ...(besideKept ? [] : terraceNotes(terrain.terraces)),
      ...skyWarnings(blueprint, terrain.syncCliff),
      ...waterWarnings(blueprint, terrain),
    ],
  };
}

/** Each cell's heaviest texture layer: what t3SyncTextureInfo and the minimap show of it. */
export function dominantTextureLayers(terrain: Pick<TerrainRasterizationResult, "textureWeights">, cellCount: number): Uint32Array {
  const dominant = new Uint32Array(cellCount);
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
    dominant[cell] = dominantLayer;
  }
  return dominant;
}
