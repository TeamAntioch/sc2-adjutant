// The triggers section (src/map/sections/triggers-section.ts, ADR-0032), alone: its operations
// applied to a package in a temp folder.
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { missionPackageMode } from "../../src/domain/mission-package-mode.js";
import { GAME_STRINGS } from "../../src/map/map-catalogs.js";
import { planOwnership } from "../../src/map/ownership-plan.js";
import { PackageOutput } from "../../src/map/package-output.js";
import { applyOperations, packageView, type SectionResult } from "../../src/map/package-sections.js";
import { type TriggersInput, triggersSection } from "../../src/map/sections/triggers-section.js";
import { meleeInitializationTriggers } from "../../src/triggers/melee-triggers.js";
import { CrossingBlueprintSchema, crossingRaw } from "../support/workspaces.js";

// Without its script: the conversation is the conversation section's.
const { script: _script, ...screenplay } = (crossingRaw as { screenplay: Record<string, unknown> }).screenplay;
const blueprint = CrossingBlueprintSchema.parse({ ...crossingRaw, screenplay });

let dir: string | undefined;
afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
  dir = undefined;
});

/** The section's result in a fresh temp package, applied to it; returns the result and the record. */
async function compile(input: Partial<TriggersInput>): Promise<{ readonly result: SectionResult; readonly entries: readonly string[] }> {
  dir = await mkdtemp(path.join(tmpdir(), "sc2-adjutant-triggers-section-"));
  const plan = planOwnership({ blueprint, outputDir: dir, melee: false, packageMode: missionPackageMode(blueprint) });
  const result = await triggersSection({ blueprint, resolved: blueprint, writes: true, builds: true, blueprintTriggers: new Set(), ...input }, plan, packageView(dir));
  const out = new PackageOutput(dir);
  await applyOperations(out, result.operations, [result]);
  const record = await out.finish();
  return { result, entries: record.entries.map((entry) => entry.kind) };
}

describe("the triggers section", () => {
  it("writes the Mission's Triggers, MapScript.galaxy and TriggerStrings, and hands its game strings to the map's catalogs", async () => {
    const { result, entries } = await compile({});

    expect((await readdir(dir!, { recursive: true })).map((file) => file.split(path.sep).join("/")).filter((file) => !file.endsWith("LocalizedData") && !file.endsWith(".SC2Data")).sort()).toEqual([
      "MapScript.galaxy",
      "Triggers",
      "enUS.SC2Data/LocalizedData/TriggerStrings.txt",
    ]);
    expect(await readFile(path.join(dir!, "MapScript.galaxy"), "utf8")).toContain("void InitTriggers ()");
    expect(entries).toContain("trigger");
    expect(entries).toContain("galaxy-block");
    expect(result.catalogs?.strings(GAME_STRINGS)["DocInfo/Name"]).toBe(blueprint.title);
    expect(result.components?.map((component) => component.type)).toEqual(["text", "trig"]);
  });

  it("writes a stock trigger document in place of the Mission's, with none of the Mission's warnings", async () => {
    const { result } = await compile({ override: meleeInitializationTriggers(), builds: false });

    expect(await readFile(path.join(dir!, "MapScript.galaxy"), "utf8")).toContain("MeleeInitResources");
    expect(result.warnings).toEqual([]);
  });

  it("writes nothing when the compile writes no triggers", async () => {
    const { result } = await compile({ writes: false, builds: false });

    expect(result.operations).toEqual([]);
    expect(await readdir(dir!)).toEqual([]);
  });
});
