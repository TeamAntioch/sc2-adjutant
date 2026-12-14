// The mapInfo section (ADR-0032): MapInfo and Minimap.tga, with DocumentInfo and DocumentHeader.
// Written whole when the compile owns them; beside Kept terrain they are the package's, and only the
// Blueprint's bounds.playable patches MapInfo's playable area, and the minimap, in place (ADR-0015).

import { enemyPlayers } from "../../ai/enemy-ai.js";
import type { LoadedTriggerScene } from "../../cutscene/trigger-scene.js";
import type { CompileRecord, CompileRecordEntry } from "../../domain/compile-record.js";
import type { GroundBlueprint } from "../../domain/ground-blueprint.js";
import type { MissionBlueprint } from "../../domain/mission-blueprint.js";
import { MAPINFO_FOG } from "../../domain/unexplored-areas.js";
import { boundsFindings } from "../../layout/bounds-checks.js";
import type { TerrainRasterizationResult } from "../../terrain/rasterize.js";
import { type MapInfoOptions, type MapInfoPlayer, writeMapInfo } from "../../terrain/write-map-info.js";
import { keptMaskWarnings } from "../../triggers/beat-reveals.js";
import { type EditorChange, type EditorDecisions, editorDecision } from "../editor-changes.js";
import type { PlacedUnit } from "../expand-placements.js";
import { assumedPlayableBounds, playableBounds, playableMarginWarnings } from "../map-bounds.js";
import type { OwnershipPlan } from "../ownership-plan.js";
import type { PackageOperation, PackageView, SectionResult } from "../package-sections.js";
import { MAP_BOUNDS_ENTRY_NAME, type MapBoundsEntry, mapInfoBounds, maskMinimap, patchMapInfoBounds, planKeptBounds } from "../patch-map-info.js";
import { readMapInfo } from "../read-map-info.js";
import { stableObjectId } from "../stable-object-id.js";
import { writeDocumentHeader } from "../write-document-header.js";
import { writeDocumentInfoXml } from "../write-document-info-xml.js";
import { writeMinimapTga } from "../write-minimap-tga.js";
import { dominantTextureLayers } from "./terrain-section.js";

export type MapInfoInput = {
  /** The Blueprint: its id, title, size, tileset, Unexplored Areas, bounds and Beats. */
  readonly blueprint: MissionBlueprint;
  /** The terrain as drawn, for the minimap. */
  readonly terrain: TerrainRasterizationResult;
  /** The units the map places, whose players are its Computer players. */
  readonly units: readonly PlacedUnit[];
  /** The map's dependencies, the Blueprint's with what its doodads need. */
  readonly dependencies: readonly string[];
  /** Whether the compile's triggers reveal what a Beat points at: beside Kept terrain the package's Unexplored Areas must allow it. */
  readonly reveals: boolean;
  readonly triggerScenes?: readonly LoadedTriggerScene[];
  readonly previousRecord?: CompileRecord;
  readonly decisions?: EditorDecisions;
};

export async function mapInfoSection(input: MapInfoInput, plan: OwnershipPlan, pkg: PackageView): Promise<SectionResult> {
  const { blueprint, terrain, units, dependencies, reveals, previousRecord, decisions } = input;
  const operations: PackageOperation[] = [];
  const entries: CompileRecordEntry[] = [];
  const changes: EditorChange[] = [];
  const warnings: string[] = [];
  const kept = plan.keptFilesOf("mapInfo");
  if (kept.length > 0) operations.push({ kind: "keep", files: kept });
  const playable = assumedPlayableBounds(blueprint);

  if (plan.owner("mapInfo") === "compile") {
    const players: MapInfoPlayer[] = [
      { id: 0, controller: "Neutral" },
      { id: 1, controller: "User", team: -1 },
      // Players 2-14 that own units (the enemy) are computer players, red, no AI script.
      ...enemyPlayers(blueprint, units).map((id) => ({ id, controller: "Computer" as const, colorIndex: 1 })),
      { id: 15, controller: "Hostile" },
    ];
    operations.push(
      ...compiledMapInfo({
        blueprint,
        terrain,
        dependencies,
        playableBounds: playable,
        // Unexplored Areas: a Mission's start black (Black Mask) unless its Blueprint asks for grey or
        // the reduced radius, as Blizzard's campaign maps mostly do, and its Beats' reveals explore what
        // the story points at (docs/reference/editor-and-engine.md, "Unexplored areas").
        mapInfo: { fogType: MAPINFO_FOG[blueprint.unexploredAreas ?? "black"], players },
        descriptions: { name: blueprint.title, long: blueprint.summary ?? blueprint.setting, short: blueprint.setting },
        playerNames: { "MapInfo/Player00/Name": "Neutral", "MapInfo/Player01/Name": "Player 1", "MapInfo/Player15/Name": "Hostile" },
      }),
    );
  }

  // Beside Kept terrain the package's MapInfo, and so its Unexplored Areas, is the author's: the
  // warnings go by its fog string, not the Blueprint's. It's read when a Beat reveals something, or
  // the Blueprint asks for a mask the package may not have; a MapInfo that can't be read costs the
  // warnings, not the compile.
  const maskWarnings: string[] = [];
  if (plan.besideKept && (reveals || blueprint.unexploredAreas !== undefined)) {
    try {
      maskWarnings.push(...keptMaskWarnings(blueprint, readMapInfo((await pkg.read("MapInfo"))!).fogType, { reveals }));
    } catch (error) {
      const why = reveals ? ", so the Beats' reveals may only ping the minimap" : "";
      maskWarnings.push(`Couldn't read the package's Unexplored Areas from its MapInfo (${error instanceof Error ? error.message : String(error)})${why}: check Map > Map Options`);
    }
  }

  // Beside Kept terrain MapInfo is the package's, and the Blueprint's bounds.playable sets its playable area in place (ADR-0015).
  const patches = plan.owner("mapInfo") === "patch";
  const wanted = patches ? playableBounds(blueprint, { keptTerrain: true }) : playable;
  if (wanted) warnings.push(...playableMarginWarnings(blueprint, wanted));
  // Every map-bounds entry the record lists: a compile cut short leaves the last one's beside the new.
  const previous = (previousRecord?.entries ?? []).filter((entry): entry is MapBoundsEntry => entry.kind === "map-bounds");
  // The rectangle the map plays in: beside Kept terrain the package's, unless the Blueprint sets one.
  let mapRect = wanted;
  if (patches && (wanted || previous.length > 0)) {
    const mapInfo = (await pkg.read("MapInfo"))!;
    const current = mapInfoBounds(mapInfo);
    const boundsPlan = planKeptBounds({ current, previous, wanted, decision: editorDecision(decisions ?? {}, MAP_BOUNDS_ENTRY_NAME) });
    if (boundsPlan.change) changes.push(boundsPlan.change);
    if (boundsPlan.write) {
      operations.push({ kind: "patch-kept", file: "MapInfo", content: patchMapInfoBounds(mapInfo, boundsPlan.write) });
      // The Kept minimap is black outside the bounds it was drawn for: masked to the new ones, or redrawn by an Editor save.
      const kept = await pkg.read("Minimap.tga");
      const minimap = kept ? maskMinimap(kept, blueprint.mapSize, current, boundsPlan.write) : undefined;
      if (minimap?.content) operations.push({ kind: "patch-kept", file: "Minimap.tga", content: minimap.content });
      if (minimap?.warning) warnings.push(minimap.warning);
    }
    if (boundsPlan.entry) entries.push(boundsPlan.entry);
    if (boundsPlan.warning) warnings.push(boundsPlan.warning);
    mapRect = boundsPlan.write ?? current;
  } else if (patches) {
    // Only read for the checks: a MapInfo that can't be read costs them, not the compile.
    mapRect = await pkg
      .read("MapInfo")
      .then((buffer) => (buffer ? mapInfoBounds(buffer) : undefined))
      .catch(() => undefined);
  }
  if (mapRect) warnings.push(...boundsFindings(blueprint, mapRect, input.triggerScenes ?? []));

  return {
    operations,
    entries,
    changes,
    warnings: [...warnings, ...maskWarnings],
    components: [
      { type: "info", path: "DocumentInfo" },
      { type: "mapi", path: "MapInfo" },
    ],
  };
}

/** What a compiled package's MapInfo and DocumentHeader say of the map, beyond its ground. */
export type CompiledMapInfoInput = {
  /** The map's id, size and tileset. */
  readonly blueprint: Pick<GroundBlueprint, "id" | "mapSize" | "tilesetId">;
  /** The terrain as drawn, for the minimap. */
  readonly terrain: TerrainRasterizationResult;
  readonly dependencies: readonly string[];
  readonly playableBounds: readonly [number, number, number, number];
  /** MapInfo's players, Unexplored Areas and options. */
  readonly mapInfo: Omit<MapInfoOptions, "width" | "height" | "tilesetId" | "playableBounds">;
  /** The map's name and descriptions, as DocumentHeader gives them. */
  readonly descriptions: { readonly name: string; readonly long: string; readonly short: string };
  /** DocumentHeader's player names, by its `MapInfo/PlayerNN/Name` attribute. */
  readonly playerNames: Readonly<Record<string, string>>;
};

/** A compiled package's Minimap.tga, MapInfo, DocumentInfo and DocumentHeader, written whole: a Mission's or a melee map's. */
export function compiledMapInfo(input: CompiledMapInfoInput): PackageOperation[] {
  const { blueprint, terrain, dependencies, playableBounds, descriptions } = input;
  const { width, height } = blueprint.mapSize;
  return [
    // Not a component: the game draws it as the minimap (black without it).
    { kind: "write", file: "Minimap.tga", content: writeMinimapTga({ width, height, dominantLayers: dominantTextureLayers(terrain, width * height), playableBounds }) },
    { kind: "write", file: "MapInfo", content: writeMapInfo({ width, height, tilesetId: blueprint.tilesetId ?? "KorhalCityEx2", playableBounds, ...input.mapInfo }) },
    { kind: "write", file: "DocumentInfo", content: writeDocumentInfoXml({ dependencies }) },
    // The game client (Test Document) won't load a map without this; the Editor doesn't need it.
    {
      kind: "write",
      file: "DocumentHeader",
      content: writeDocumentHeader({
        dependencies,
        documentId: stableObjectId(blueprint.id),
        attributes: { "DocInfo/Name": descriptions.name, "DocInfo/DescLong": descriptions.long, "DocInfo/DescShort": descriptions.short, ...input.playerNames },
      }),
    },
  ];
}
