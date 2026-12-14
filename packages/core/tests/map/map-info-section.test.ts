// The mapInfo section (src/map/sections/map-info-section.ts, ADR-0032), alone: its operations
// applied to a package in a temp folder, a compiled one and one beside Kept terrain whose MapInfo
// the Blueprint's bounds.playable patches in place.
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type { MissionBlueprint } from "../../src/domain/mission-blueprint.js";
import { missionPackageMode } from "../../src/domain/mission-package-mode.js";
import { planOwnership } from "../../src/map/ownership-plan.js";
import { PackageOutput } from "../../src/map/package-output.js";
import { applyOperations, packageView } from "../../src/map/package-sections.js";
import { mapInfoBounds } from "../../src/map/patch-map-info.js";
import { readMapInfoFields } from "../../src/map/read-map-info-fields.js";
import { mapInfoSection } from "../../src/map/sections/map-info-section.js";
import { rasterizeTerrain } from "../../src/terrain/rasterize.js";
import { CrossingBlueprintSchema, crossingRaw } from "../support/workspaces.js";

const blueprint = CrossingBlueprintSchema.parse(crossingRaw);
const terrain = rasterizeTerrain(blueprint, { limitCliffSets: true });
const FILES = ["DocumentHeader", "DocumentInfo", "MapInfo", "Minimap.tga"];

let dir: string | undefined;
afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
  dir = undefined;
});

/** The section's result for `mission` in `dir`, applied to the package there; returns the result and the record. */
async function compile(mission: MissionBlueprint, packageMode: ReturnType<typeof missionPackageMode>, previousRecord?: { version: 1; entries: [] }) {
  const plan = planOwnership({ blueprint: mission, outputDir: dir!, melee: false, packageMode });
  const result = await mapInfoSection({ blueprint: mission, terrain, units: [], dependencies: ["bnet:Liberty (Campaign)/0.0/999,file:Campaigns/Liberty.SC2Campaign"], reveals: false, ...(previousRecord ? { previousRecord } : {}) }, plan, packageView(dir!));
  const out = new PackageOutput(dir!, previousRecord);
  await applyOperations(out, result.operations, [result]);
  return { result, record: await out.finish() };
}

describe("the mapInfo section", () => {
  it("writes MapInfo, the minimap, DocumentInfo and DocumentHeader of a compiled package, the Mission's under Black Mask", async () => {
    dir = await mkdtemp(path.join(tmpdir(), "sc2-adjutant-map-info-section-"));

    const { result, record } = await compile(blueprint, missionPackageMode(blueprint));

    expect((await readdir(dir)).sort()).toEqual(FILES);
    expect(readMapInfoFields(await readFile(path.join(dir, "MapInfo"))).fog).toBe("Black");
    expect(await readFile(path.join(dir, "DocumentInfo"), "utf8")).toContain("Liberty.SC2Campaign");
    expect(record.entries.flatMap((entry) => (entry.kind === "file" ? [entry.path] : [])).sort()).toEqual(FILES);
    expect(result.components?.map((component) => component.type)).toEqual(["info", "mapi"]);
  });

  it("beside Kept terrain writes none of them, and patches the Kept MapInfo's playable area in place, off the record", async () => {
    dir = await mkdtemp(path.join(tmpdir(), "sc2-adjutant-map-info-section-"));
    await compile(blueprint, missionPackageMode(blueprint));
    const documentInfo = await readFile(path.join(dir, "DocumentInfo"));
    const beside = { ...blueprint, zones: [], bounds: { playable: [20, 20, 100, 90] } } as MissionBlueprint;

    const { result, record } = await compile(beside, { terrain: "beside-kept", conversation: "kept" }, { version: 1, entries: [] });

    expect(result.operations.filter((operation) => operation.kind === "write")).toEqual([]);
    expect(result.operations.map((operation) => operation.kind)).toEqual(["keep", "patch-kept", "patch-kept"]);
    expect(mapInfoBounds(await readFile(path.join(dir, "MapInfo")))).toEqual([20, 20, 100, 90]);
    expect(await readFile(path.join(dir, "DocumentInfo"))).toEqual(documentInfo);
    expect(record.entries.map((entry) => entry.kind)).toEqual(["map-bounds"]);
  });
});
