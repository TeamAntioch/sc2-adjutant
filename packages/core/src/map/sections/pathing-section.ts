// The pathing section (ADR-0032): CellAttribute_Pnp, the painted "no pathing" over dug pools, under
// solid doodads and the author's own (map/compiled-pathing.ts). Like the Editor, no file when nothing
// is painted. Beside Kept terrain the file is the package's.

import type { Catalog } from "../../catalog/catalog-layer.js";
import type { MissionBlueprint } from "../../domain/mission-blueprint.js";
import type { TerrainRasterizationResult } from "../../terrain/rasterize.js";
import { PATHING_FILE, writeCellAttribute } from "../../terrain/write-cell-attribute.js";
import { compiledPathing, pathingCutWarnings, pathWidthWarnings } from "../compiled-pathing.js";
import type { OwnershipPlan } from "../ownership-plan.js";
import type { PackageOperation, SectionResult } from "../package-sections.js";

export type PathingInput = {
  /** The Blueprint: its pools, paths and pathingPaint. */
  readonly blueprint: MissionBlueprint;
  readonly terrain: TerrainRasterizationResult;
  /** The dressing's doodads, whose footprints block pathing. */
  readonly doodads: Parameters<typeof compiledPathing>[2];
  readonly catalog: Catalog;
  /** Whether the package has the objects that place doodads: without them, they block nothing. */
  readonly includeDoodads: boolean;
};

export function pathingSection(input: PathingInput, plan: OwnershipPlan): SectionResult {
  const { blueprint, terrain } = input;
  const kept = plan.keptFilesOf("pathing");
  const operations: PackageOperation[] = kept.length > 0 ? [{ kind: "keep", files: kept }] : [];
  if (plan.owner("pathing") === "package") {
    return {
      operations,
      warnings: blueprint.pathingPaint?.length ? ["pathingPaint isn't compiled beside Kept ground, whose CellAttribute_Pnp is the package's: paint pathing there in the Editor, or with edit_kept_terrain's block-pathing and clear-pathing"] : [],
    };
  }
  const pathing = compiledPathing(blueprint, terrain, input.doodads, input.catalog, { includeDoodads: input.includeDoodads });
  const cut = new Set<string>();
  const warnings = [...pathing.warnings, ...pathingCutWarnings(blueprint, terrain, pathing, cut), ...pathWidthWarnings(blueprint, terrain, pathing, cut)];
  if (pathing.cells.some((value) => value !== 0)) operations.push({ kind: "write", file: PATHING_FILE, content: writeCellAttribute(pathing.cells) });
  else operations.push({ kind: "remove", file: PATHING_FILE });
  return { operations, warnings };
}
