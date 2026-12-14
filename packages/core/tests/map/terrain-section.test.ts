// The terrain section (src/map/sections/terrain-section.ts, ADR-0032), alone: its operations applied
// to a package in a temp folder, a compiled one and one beside Kept ground.
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { blueprintCatalog } from "../../src/catalog/catalog-layer.js";
import { missionPackageMode } from "../../src/domain/mission-package-mode.js";
import { planOwnership } from "../../src/map/ownership-plan.js";
import { PackageOutput } from "../../src/map/package-output.js";
import { applyOperations, packageView } from "../../src/map/package-sections.js";
import { terrainSection } from "../../src/map/sections/terrain-section.js";
import type { ZonesBesideKept } from "../../src/map/zones-beside-kept.js";
import { rasterizeTerrain } from "../../src/terrain/rasterize.js";
import { CrossingBlueprintSchema, crossingRaw } from "../support/workspaces.js";

const blueprint = CrossingBlueprintSchema.parse(crossingRaw);
const T3_FILES = ["t3CellFlags", "t3HeightMap", "t3SyncCliffLevel", "t3SyncHeightMap", "t3SyncTextureInfo", "t3Terrain.xml", "t3TextureMasks", "t3Water"];

let dir: string | undefined;
afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
  dir = undefined;
});

describe("the terrain section", () => {
  it("writes every t3 file of a compiled package, on the record, with the terrain component", async () => {
    dir = await mkdtemp(path.join(tmpdir(), "sc2-adjutant-terrain-section-"));
    const plan = planOwnership({ blueprint, outputDir: dir, melee: false, packageMode: missionPackageMode(blueprint) });
    const terrain = rasterizeTerrain(blueprint, { limitCliffSets: true });

    const result = await terrainSection({ blueprint, terrain, catalog: blueprintCatalog(blueprint) }, plan, packageView(dir));
    const out = new PackageOutput(dir);
    await applyOperations(out, result.operations, [result]);
    const record = await out.finish();

    expect((await readdir(dir)).sort()).toEqual(T3_FILES);
    expect(record.entries.flatMap((entry) => (entry.kind === "file" ? [entry.path] : [])).sort()).toEqual(T3_FILES);
    expect(result.components).toEqual([{ type: "terr", path: "t3Terrain.xml" }]);
  });

  it("beside Kept ground keeps the package's t3 files, producing no write of them", async () => {
    dir = await mkdtemp(path.join(tmpdir(), "sc2-adjutant-terrain-section-"));
    const beside = { ...blueprint, zones: [] };
    const plan = planOwnership({ blueprint: beside, outputDir: dir, melee: false, packageMode: { terrain: "beside-kept", conversation: "kept" } });
    for (const file of T3_FILES) await writeFile(path.join(dir, file), `the Editor's ${file}`);
    const terrain = rasterizeTerrain(blueprint, { limitCliffSets: true });
    // No generating Zone: nothing is written into the Kept ground.
    const zones = { entries: [], files: {}, textureSetsChanged: false, textureSets: [], textureSetTerrain: [], keptSetTilesets: [], doodadHeights: new Map(), terrain } as unknown as ZonesBesideKept["zones"];

    const result = await terrainSection({ blueprint: beside, terrain, besideKept: { zones, changes: [], warnings: [], hiddenCells: undefined }, catalog: blueprintCatalog(blueprint), previousRecord: { version: 1, entries: [] } }, plan, packageView(dir));
    const out = new PackageOutput(dir, { version: 1, entries: [] });
    await applyOperations(out, result.operations, [result]);
    const record = await out.finish();

    expect(result.operations.filter((operation) => operation.kind === "write")).toEqual([]);
    expect(result.operations).toContainEqual({ kind: "keep", files: expect.arrayContaining(T3_FILES) });
    for (const file of T3_FILES) expect(await readFile(path.join(dir, file), "utf8")).toBe(`the Editor's ${file}`);
    expect(record.entries).toEqual([]);
  });
});
