// The parts of a Blueprint a map's ground is drawn from (ADR-0032): its terrain, and what stands on
// it or is painted over it. A Mission Blueprint is one; a Melee Map Blueprint's whole map is one too,
// with none of a Mission's water, Anchors, set pieces or lights. The rasterizer, the dressing and the
// sections a melee map shares with a Mission (terrain, pathing, objects, catalogs) read only these.

import type { MissionBlueprint } from "./mission-blueprint.js";

/** The terrain fields every map has. */
type Terrain = "id" | "mapSize" | "zones" | "ramps" | "terrainObjects" | "tilesetId" | "lighting" | "textures" | "texturePalette" | "cliffPalette" | "raggedCliffs" | "terrainSeed";

/** What a Mission may add to its ground, and a melee map doesn't have. */
type MissionGround = "water" | "dressing" | "paintRegions" | "textureSets" | "pathingPaint" | "sky" | "anchors" | "placements" | "composites" | "lights" | "lightRegions" | "transitions";

export type GroundBlueprint = Pick<MissionBlueprint, Terrain> & Partial<Pick<MissionBlueprint, MissionGround>>;
