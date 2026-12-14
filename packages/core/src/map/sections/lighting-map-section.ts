// The lightingMap section (ADR-0032): the lighting regions' mask (light-regions.ts). Like the
// Editor, no file when nothing is painted. Beside Kept terrain an unpainted one is the package's.

import type { MissionBlueprint } from "../../domain/mission-blueprint.js";
import { LIGHTING_MAP, lightingMapTga, lightRegionWarnings } from "../light-regions.js";
import type { OwnershipPlan } from "../ownership-plan.js";
import type { SectionResult } from "../package-sections.js";
import { unknownLightWarnings } from "../write-lights.js";

export type LightingMapInput = {
  /** The Blueprint: its lights and lighting regions. */
  readonly blueprint: MissionBlueprint;
};

export function lightingMapSection({ blueprint }: LightingMapInput, plan: OwnershipPlan): SectionResult {
  const lightingMap = lightingMapTga(blueprint);
  return {
    operations: lightingMap ? [{ kind: "write", file: LIGHTING_MAP, content: lightingMap }] : plan.owner("lightingMap") === "package" ? [] : [{ kind: "remove", file: LIGHTING_MAP }],
    warnings: [...unknownLightWarnings(blueprint), ...lightRegionWarnings(blueprint)],
  };
}
