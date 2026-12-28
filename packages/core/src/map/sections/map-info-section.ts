// The mapInfo section (ADR-0032): MapInfo and Minimap.tga, with DocumentInfo and DocumentHeader.
// Written whole when the compile owns them; beside Kept terrain they are the package's, and only what
// the Blueprint sets is patched in place: bounds.playable in MapInfo and the minimap (ADR-0015), and
// unexploredAreas in MapInfo (map/kept-unexplored-areas.ts).

import type { Buffer } from "node:buffer";

import { enemyPlayers } from "../../ai/enemy-ai.js";
import type { LoadedTriggerScene } from "../../cutscene/trigger-scene.js";
import { type CompileRecord, type CompileRecordEntry, UNEXPLORED_AREAS_ENTRY_NAME } from "../../domain/compile-record.js";
import type { GroundBlueprint } from "../../domain/ground-blueprint.js";
import type { MissionBlueprint } from "../../domain/mission-blueprint.js";
import { fogLabelOf, MAPINFO_FOG } from "../../domain/unexplored-areas.js";
import { boundsFindings } from "../../layout/bounds-checks.js";
import type { TerrainRasterizationResult } from "../../terrain/rasterize.js";
import { type MapInfoOptions, type MapInfoPlayer, writeMapInfo } from "../../terrain/write-map-info.js";
import { keptMaskWarnings } from "../../triggers/beat-reveals.js";
import { type EditorChange, type EditorDecisions, editorDecision } from "../editor-changes.js";
import type { PlacedUnit } from "../expand-placements.js";
import { keptUnexploredAreas, planKeptFog, unexploredAreasEntries } from "../kept-unexplored-areas.js";
import { assumedPlayableBounds, playableBounds, playableMarginWarnings } from "../map-bounds.js";
import type { OwnershipPlan } from "../ownership-plan.js";
import type { PackageOperation, PackageView, SectionResult } from "../package-sections.js";
import { MAP_BOUNDS_ENTRY_NAME, type MapBoundsEntry, mapInfoBounds, maskMinimap, patchMapInfoBounds, patchMapInfoFog, planKeptBounds } from "../patch-map-info.js";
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
  /** Whether the compile's triggers reveal what a Beat points at: beside Kept terrain the package's Unexplored Areas may not show it. */
  readonly reveals: boolean;
  readonly triggerScenes?: readonly LoadedTriggerScene[];
  readonly previousRecord?: CompileRecord;
  readonly decisions?: EditorDecisions;
};

export async function mapInfoSection(input: MapInfoInput, plan: OwnershipPlan, pkg: PackageView): Promise<SectionResult> {
  const { blueprint, terrain, units, dependencies, previousRecord, decisions } = input;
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

  // Beside Kept terrain MapInfo is the package's, and the Blueprint's bounds.playable sets its playable area in place (ADR-0015).
  const patches = plan.owner("mapInfo") === "patch";
  const wanted = patches ? playableBounds(blueprint, { keptTerrain: true }) : playable;
  if (wanted) warnings.push(...playableMarginWarnings(blueprint, wanted));
  // Every map-bounds entry the record lists: a compile cut short leaves the last one's beside the new.
  const previous = (previousRecord?.entries ?? []).filter((entry): entry is MapBoundsEntry => entry.kind === "map-bounds");
  // The rectangle the map plays in: beside Kept terrain the package's, unless the Blueprint sets one.
  let mapRect = wanted;
  // MapInfo with its bounds and Unexplored Areas patched; undefined while neither changes it.
  let patched: Buffer | undefined;
  if (patches && (wanted || previous.length > 0)) {
    const mapInfo = (await pkg.read("MapInfo"))!;
    const current = mapInfoBounds(mapInfo);
    const boundsPlan = planKeptBounds({ current, previous, wanted, decision: editorDecision(decisions ?? {}, MAP_BOUNDS_ENTRY_NAME) });
    if (boundsPlan.change) changes.push(boundsPlan.change);
    if (boundsPlan.write) {
      patched = patchMapInfoBounds(mapInfo, boundsPlan.write);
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
  const areas = patches ? keptFog(input, patched ?? (await pkg.read("MapInfo"))) : undefined;
  if (areas?.change) changes.push(areas.change);
  entries.push(...(areas?.entries ?? []));
  patched = areas?.content ?? patched;
  if (patched) operations.push({ kind: "patch-kept", file: "MapInfo", content: patched });

  return {
    operations,
    entries,
    changes,
    ...(areas?.kept ? { declares: [UNEXPLORED_AREAS_ENTRY_NAME] } : {}),
    warnings: [...warnings, ...(areas?.warnings ?? [])],
    components: [
      { type: "info", path: "DocumentInfo" },
      { type: "mapi", path: "MapInfo" },
    ],
  };
}

/**
 * The Unexplored Areas of a Kept MapInfo: the Blueprint's written when it sets one
 * (planKeptFog), and the warnings on what the map then has. A MapInfo that can't be read or
 * patched costs the setting, said in a warning, not the compile, and what the record lists stays.
 */
function keptFog(
  { blueprint, reveals, previousRecord, decisions = {} }: MapInfoInput,
  mapInfo: Buffer | undefined,
): { readonly content?: Buffer; readonly entries: readonly CompileRecordEntry[]; readonly change?: EditorChange; readonly kept?: boolean; readonly warnings: readonly string[] } {
  const wanted = blueprint.unexploredAreas === undefined ? undefined : MAPINFO_FOG[blueprint.unexploredAreas];
  const previous = unexploredAreasEntries(previousRecord);
  // Discarded by name, one kept before is the Blueprint's to write again.
  const wasKept = keptUnexploredAreas(previousRecord);
  const reowned = wasKept && Array.isArray(decisions.discard) && decisions.discard.includes(UNEXPLORED_AREAS_ENTRY_NAME);
  const kept = wasKept && !reowned;
  if (wanted === undefined && previous.length === 0 && !reveals) return { entries: [], warnings: [] };
  const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));
  let current: string;
  try {
    if (!mapInfo) throw new Error("it has none");
    current = readMapInfo(mapInfo).fogType;
  } catch (error) {
    const costs = [...(wanted === undefined ? [] : ["the Blueprint's unexploredAreas isn't written"]), ...(reveals ? ["the Beats' reveals may only ping the minimap"] : [])];
    return {
      entries: previous,
      kept: kept && wanted !== undefined,
      warnings: [`Couldn't read the package's Unexplored Areas from its MapInfo (${messageOf(error)})${costs.length > 0 ? `, so ${costs.join(" and ")}` : ""}: check Map > Map Options`],
    };
  }
  const plan = planKeptFog({ current, previous, wanted, kept, decision: editorDecision(decisions, UNEXPLORED_AREAS_ENTRY_NAME) });
  const change = plan.change ? { change: plan.change } : {};
  const after = (fog: string): string[] => (reveals ? keptMaskWarnings(blueprint, fog) : []);
  if (plan.write === undefined) return { entries: plan.entry ? [plan.entry] : [], ...change, kept: plan.kept ?? false, warnings: after(current) };
  try {
    return {
      content: patchMapInfoFog(mapInfo!, plan.write),
      entries: plan.entry ? [plan.entry] : [],
      ...change,
      warnings: [...(plan.warning && !reowned ? [plan.warning] : []), ...after(plan.write)],
    };
  } catch (error) {
    return {
      entries: previous,
      ...change,
      warnings: [`Couldn't set the package's Unexplored Areas to ${fogLabelOf(plan.write)} (${messageOf(error)}), so it stays ${fogLabelOf(current)}: set it in the Editor (Map > Map Options)`, ...after(current)],
    };
  }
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
