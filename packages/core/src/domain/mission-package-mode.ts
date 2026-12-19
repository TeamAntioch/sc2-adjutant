// How a Mission's Map Package is compiled, decided once from its Blueprint (ADR-0032). The
// ownership plan, the trigger builder, the checker and the converter read it instead of each
// working it out again.

import { hasKeptTerrain } from "./mission-blueprint.js";

/**
 * - terrain: "compiled", the compile writes the whole package; "beside-kept", the package keeps its
 *   terrain, map info and triggers as the Editor saved them, and the compile writes beside them
 *   (no Zones, or Zones that say how their ground is made).
 * - conversation: "screenplay", the compile writes it from the Screenplay; "kept", the package
 *   keeps its own and the Screenplay's script plays no line; "converted", the package's own has
 *   been converted to the Screenplay (convert-screenplay), so the compile writes it over the Kept
 *   one and its imported lines play their Kept Sounds. Only a package beside Kept terrain has a
 *   conversation of its own, so only it is "kept" or "converted".
 */
export type MissionPackageMode = {
  readonly terrain: "compiled" | "beside-kept";
  readonly conversation: "screenplay" | "kept" | "converted";
};

/** The parts of a Mission Blueprint its package mode is decided from. */
export type MissionPackageModeInput = {
  readonly zones: readonly { readonly terrain?: "generate" | "kept" | undefined }[];
  /** None on a map with no story (a melee map's ground): its package is compiled whole, or not at all. */
  readonly screenplay?: { readonly script?: { readonly conversion?: unknown } | undefined };
};

/** How the package of the Mission `blueprint` describes is compiled. */
export function missionPackageMode(blueprint: MissionPackageModeInput): MissionPackageMode {
  if (!hasKeptTerrain(blueprint)) return { terrain: "compiled", conversation: "screenplay" };
  return { terrain: "beside-kept", conversation: blueprint.screenplay?.script?.conversion ? "converted" : "kept" };
}
