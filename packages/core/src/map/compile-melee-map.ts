// Compiles a Melee Map Blueprint into a Map Package the Editor calls Melee (#213): what the
// `compile-melee-map` CLI and the MCP server's `compile_melee_map` tool both run. The blueprint's
// half is turned into the whole map (#214, rotate-half.ts); the melee orchestrator (melee-package.ts)
// writes its terrain and resource bases, keeping to the rotation, with the players, start
// locations, trigger and catalogs a melee map must have. Every resource
// base is the standard melee base, each main's ramp the diagonal ramp with a plate at its foot
// (#215, melee-mains.ts). The melee checks run on what's drawn and written (#216,
// melee-checks.ts, melee-status.ts): an error stops the build with nothing written to `outputDir`,
// and the distance report and its warnings come back with the map.

import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, cp, readdir, readFile, rm } from "node:fs/promises";
import path from "node:path";

import { type MeleeMapBlueprint, MeleeMapBlueprintSchema } from "../domain/melee-map-blueprint.js";
import { MainRampError } from "../terrain/rasterize.js";
import { formatIssues } from "../util/format-issues.js";
import { packageModes } from "../util/package-file-mode.js";
import { townHallSpot } from "./expand-placements.js";
import type { MeleeReport } from "./melee-checks.js";
import { meleeMains, withRotatedMains } from "./melee-mains.js";
import { type MeleeFinding, MeleeRuleError, meleeError } from "./melee-rules.js";
import { forbiddenFeatures, meleeStatusReasons, readMeleePackage } from "./melee-status.js";
import { rotateHalf } from "./rotate-half.js";
import { writeMeleePackage } from "./melee-package.js";

export type CompileMeleeMapOptions = {
  /** Timestamp recorded in each component's .version file; defaults to now. */
  readonly savedAt?: Date;
};

export type CompiledMeleeMap = {
  /** The whole map: the half and its rotation. */
  readonly blueprint: MeleeMapBlueprint;
  /** Advice from drawing the terrain and placing the units. */
  readonly warnings: readonly string[];
  /** The distance report, with the melee rules' warnings. */
  readonly report: MeleeReport;
};

export async function compileMeleeMap(blueprintPath: string, outputDir: string, options: CompileMeleeMapOptions = {}): Promise<CompiledMeleeMap> {
  return writeMeleeMap(await readMeleeMapBlueprint(blueprintPath), outputDir, options);
}

/**
 * Writes a parsed Melee Map Blueprint's Map Package to `outputDir`: its half and the half turned
 * 180°. Throws a MeleeRuleError, writing nothing there, if the map breaks a melee rule.
 */
export async function writeMeleeMap(half: MeleeMapBlueprint, outputDir: string, options: CompileMeleeMapOptions = {}): Promise<CompiledMeleeMap> {
  const halfMains = meleeMains(half);
  const { blueprint, symmetry } = rotateHalf(half);
  const mains = withRotatedMains(halfMains, symmetry);
  const starts = startLocations(blueprint);
  // Written beside the target first, and copied over it only once the written map passes.
  const staging = path.join(path.dirname(path.resolve(outputDir)), `.${path.basename(outputDir)}.${randomUUID()}.tmp`);
  try {
    const { warnings, report } = await writeMeleePackage({ blueprint, symmetry, mains, starts, outputDir: staging, savedAt: options.savedAt ?? new Date() });
    const written = await readMeleePackage(staging);
    const errors: MeleeFinding[] = [
      ...meleeStatusReasons(written).map((reason): MeleeFinding => ({ rule: "melee-status", object: "the map", message: reason })),
      ...forbiddenFeatures(written.objects),
    ];
    if (errors.length > 0) throw new MeleeRuleError(errors);
    // Each file keeps the mode it has in the package, a new one the package's (cp gives them the staging copy's).
    const modes = packageModes(outputDir);
    const files = (await readdir(staging, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile()).map((entry) => path.relative(staging, path.join(entry.parentPath, entry.name)));
    const wanted = await Promise.all(files.map(async (file) => [file, await modes.modeFor(path.join(outputDir, file))] as const));
    await cp(staging, outputDir, { recursive: true, force: true });
    for (const [file, mode] of wanted) await chmod(path.join(outputDir, file), mode);
    // The writer removes a stale no-pathing layer from its own folder; do the same here.
    if (!existsSync(path.join(staging, "CellAttribute_Pnp"))) await rm(path.join(outputDir, "CellAttribute_Pnp"), { force: true });
    return { blueprint, warnings, report };
  } catch (error) {
    if (error instanceof MainRampError) meleeError("main-ramp", `main ${error.mainId}`, error.detail);
    throw error;
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

export async function readMeleeMapBlueprint(blueprintPath: string): Promise<MeleeMapBlueprint> {
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(blueprintPath, "utf8"));
  } catch (error) {
    throw new Error(`Can't read the Melee Map Blueprint ${blueprintPath}: ${(error as Error).message}`, { cause: error });
  }
  const parsed = MeleeMapBlueprintSchema.safeParse(raw);
  if (!parsed.success) throw new Error(`Invalid Melee Map Blueprint ${blueprintPath}: ${formatIssues(parsed.error, "(blueprint)")}`);
  return parsed.data;
}

/** Each start base's town-hall centre, in `starts` order: where MeleeInitUnits puts each player's town hall. */
function startLocations(blueprint: MeleeMapBlueprint): { x: number; y: number }[] {
  return blueprint.starts.map((id) => {
    const [x, y] = townHallSpot(blueprint.placements.find((placement) => placement.id === id)!.params.at);
    return { x, y };
  });
}
