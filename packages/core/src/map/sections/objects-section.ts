// The objects section (ADR-0032): the Mission's Anchors, a melee map's start locations, placed
// units and dressing in Objects, merged by object beside the Kept ones, a doodad Anchor with the
// Editor's Id written over the Kept doodad it adopted. Each doodad type is checked against the Catalog.

import { enemyAiSettings, unitAi } from "../../ai/enemy-ai.js";
import type { Catalog } from "../../catalog/catalog-layer.js";
import { catalogModelAnims } from "../../catalog/model-anims.js";
import { checkDoodad, unknownPlacedDoodads } from "../../catalog/stock-catalog.js";
import { type CompileRecord, recordedIds } from "../../domain/compile-record.js";
import type { GroundBlueprint } from "../../domain/ground-blueprint.js";
import { isPlaced, type MissionBlueprint } from "../../domain/mission-blueprint.js";
import type { PlacedDoodad } from "../../dressing/expand-dressing.js";
import { anchorDoodadDefaults } from "../anchor-doodad-defaults.js";
import type { PlacedUnit } from "../expand-placements.js";
import type { OwnershipPlan } from "../ownership-plan.js";
import type { PackageOperation, PackageView, SectionResult } from "../package-sections.js";
import { anchorObjectId, stableObjectId } from "../stable-object-id.js";
import { compositeActors, compositeActorWarnings } from "../write-composite-actors.js";
import { writeObjectsXml } from "../write-objects-xml.js";

export type ObjectsInput = {
  /** The Blueprint: its Anchors, Composites and enemy AI. */
  readonly blueprint: GroundBlueprint & Partial<Pick<MissionBlueprint, "enemyAi">>;
  /** A melee map's start locations, at each spawn's town-hall centre: Player 1's first. */
  readonly startLocations?: readonly { readonly x: number; readonly y: number }[];
  /** The dressing's doodads, standing on the terrain, and what its expansion warned. */
  readonly dressing: { readonly doodads: readonly PlacedDoodad[]; readonly warnings: readonly string[] };
  /** The units the placements expand to, and what they warned. */
  readonly placed: { readonly units: readonly PlacedUnit[]; readonly warnings: readonly string[] };
  /** The ground's height at a point, where a doodad Anchor with no z stands. */
  readonly groundAt: (x: number, y: number) => number;
  readonly catalog: Catalog;
  /** Whether the package has objects: a terrain-only package has none. */
  readonly includeObjects: boolean;
  readonly previousRecord?: CompileRecord;
};

export async function objectsSection(input: ObjectsInput, plan: OwnershipPlan, pkg: PackageView): Promise<SectionResult> {
  const { blueprint, dressing, placed, groundAt, catalog, previousRecord } = input;
  const anchors = blueprint.anchors ?? [];
  const operations: PackageOperation[] = [{ kind: "adopt-objects", ids: anchors.flatMap((anchor) => (anchor.editorId !== undefined ? [anchor.editorId] : [])) }];
  // Doodads a recipe makes from a model are the map's own, not the catalog's.
  const actors = compositeActors(blueprint);
  const warnings = [...dressing.warnings, ...compositeActorWarnings(actors, await catalogModelAnims(catalog)), ...placed.warnings];
  if (!input.includeObjects) return { operations, warnings };

  const ownActors = new Set(actors.map((actor) => actor.id));
  for (const anchor of anchors) {
    if (anchor.kind === "doodad") checkDoodad(catalog, anchor.id, anchor.doodadType, anchor.variation);
  }
  for (const doodad of dressing.doodads) if (!ownActors.has(doodad.type)) checkDoodad(catalog, doodad.id, doodad.type, doodad.variation);
  // The Kept doodads the Editor placed (not the last compile's, checked above): each type must be a doodad, or the Editor shows a placeholder.
  if (plan.besideKept) {
    const compiledObjects = previousRecord ? recordedIds(previousRecord, "object") : new Set<number>();
    warnings.push(...unknownPlacedDoodads((await pkg.text("Objects")) ?? "", catalog, compiledObjects));
  }
  const aiSettings = enemyAiSettings(blueprint.enemyAi);
  const none = { pitch: undefined, roll: undefined, scale: undefined, unitType: undefined, player: undefined, pointType: undefined, cameraTarget: undefined, cameraValues: undefined, doodadType: undefined, variation: undefined, tint: undefined, forcePlacement: undefined, resources: undefined, flags: undefined, ai: undefined };
  operations.push({
    kind: "write",
    file: "Objects",
    as: "objects",
    content: writeObjectsXml({
      // Nothing for a Wave's unit's Anchor, which has no position: its send creates the unit.
      anchors: [
        ...anchors.filter(isPlaced).map((anchor) => ({
          id: anchorObjectId(anchor),
          name: anchor.name,
          zoneId: anchor.zoneId,
          kind: anchor.kind,
          // Doodads sit at the absolute terrain height; units use 0 (snap to ground).
          position: {
            x: anchor.position.x,
            y: anchor.position.y,
            z: anchor.position.z ?? (anchor.kind === "doodad" ? groundAt(anchor.position.x, anchor.position.y) : 0),
          },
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
        ...(input.startLocations ?? []).map((start, index) => ({
          ...none,
          id: stableObjectId(`${blueprint.id}/start/${index}`),
          name: `Start Location ${String(index + 1).padStart(3, "0")}`,
          zoneId: "",
          kind: "point" as const,
          position: { x: start.x, y: start.y, z: 0 },
          rotation: 0,
          pointType: "StartLoc",
        })),
        // Resource bases and encounter groups with `at`, as placed units.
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
        // Dressing doodads (DL-05, DL-06), placed at the terrain height like doodad anchors.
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
  });
  return { operations, warnings, components: [{ type: "plob", path: "Objects" }] };
}
