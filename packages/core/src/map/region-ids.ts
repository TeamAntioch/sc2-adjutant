// What a Mission's regions are and the numbers its triggers know them by: shared by the Regions
// writer (write-regions-xml.ts) and the triggers that name the regions, so neither reads the other.

import type { MissionBlueprint, RegionLook } from "../domain/mission-blueprint.js";

/** A region to write: its Editor name and how it's drawn. Written in order, numbered from 1 unless `ids` says otherwise. */
export type WrittenRegion = { readonly name: string } & RegionLook;

/** What made a region, so sync can tell a zone's trigger area from a set piece's label or the author's own. */
export type RegionSource =
  | { readonly kind: "zone"; readonly zoneId: string }
  | { readonly kind: "set-piece"; readonly setPieceId: string }
  /** A Wave's warning circle around one target's aim point (ADR 0008). */
  | { readonly kind: "wave-warning"; readonly waveId: string; readonly zoneId: string }
  /** A Beat's camera bounds, playable area or camera transition, given by Zones or as a rectangle (ADR-0015). */
  | { readonly kind: "bounds"; readonly beatId: string; readonly role: "playable" | "camera" | "transition" }
  | { readonly kind: "region"; readonly regionId: string };

/** Regions are numbered from 1 in zone order; triggers reference them by this id. */
export function regionIdForZone(zones: readonly { readonly id: string }[], zoneId: string): number {
  const index = zones.findIndex((zone) => zone.id === zoneId);
  if (index < 0) throw new Error(`Unknown zone id: ${zoneId}`);
  return index + 1;
}

/**
 * How many regions missionRegions writes before the Beats' bounds regions, given the Waves'
 * warning circles: the Zones', the circles, one per set piece (one per set-piece Placement) and the
 * author's own. The triggers number the bounds regions from here.
 */
export function regionsBeforeBounds(blueprint: Pick<MissionBlueprint, "zones" | "placements" | "regions">, waveWarnings: number): number {
  return blueprint.zones.length + waveWarnings + blueprint.placements.filter((placement) => placement.kind === "set-piece").length + blueprint.regions.length;
}
