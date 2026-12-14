// Compiles a Mission's Map Package (ADR-0010, ADR-0032): the orchestrator of its Package Part
// sections (sections/), which it runs in a declared order on the ground they share, checks for one
// writer per file and per strings key, and applies to PackageOutput.

import { existsSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";

import { blueprintCatalog } from "../catalog/catalog-layer.js";
import { missingDoodadDependencies } from "../catalog/stock-catalog.js";
import type { TimedTriggerScene } from "../cutscene/trigger-scene.js";
import { type CompileRecord, recordedIds } from "../domain/compile-record.js";
import type { MissionBlueprint } from "../domain/mission-blueprint.js";
import { missionPackageMode } from "../domain/mission-package-mode.js";
import { expandDressing } from "../dressing/expand-dressing.js";
import { type Derive, machineDerive } from "../host/derive.js";
import { emptyMachineConfig } from "../host/machine-config.js";
import type { VoiceFormat } from "../host/voice-files.js";
import type { DoodadFile } from "../mods/custom-doodads.js";
import { EquivalenceCheck } from "../mods/equivalence.js";
import { type GameLibrary, gameTriggerLibraries } from "../mods/library-galaxy.js";
import { replaceKeptLessRemovals } from "../mods/removals.js";
import type { SwapSlot } from "../mods/texture-swaps.js";
import { bindLikeOriginal, type CampaignLibrary } from "../plugins/plugin-api.js";
import type { Script } from "../script/name-script.js";
import { rasterizeTerrain, type TerrainRasterizationResult, terrainHeightAt } from "../terrain/rasterize.js";
import type { Rot180 } from "../terrain/symmetry.js";
import { vertexHeightAt } from "../study/terrain-grid.js";
import { PATHING_FILE } from "../terrain/write-cell-attribute.js";
import { boundsRegions } from "../triggers/beat-bounds.js";
import { type AuthoredTriggers, hasAuthoredTriggers } from "../triggers/blueprint-triggers.js";
import { buildMechanicGameData, buildMissionTriggers } from "../triggers/build-mission-triggers.js";
import { nativeCallWarnings } from "../triggers/native-calls.js";
import type { TriggerDocument } from "../triggers/trigger-model.js";
import { waveWarningRegions } from "../triggers/wave-triggers.js";
import { describeUnusedKept, type EditorDecisions, UNWRITTEN } from "./editor-changes.js";
import type { PlacedUnit } from "./expand-placements.js";
import { expandPlacements } from "./expand-placements.js";
import { resolveKeptReferences } from "./kept-references.js";
import { writeMeleePackage } from "./legacy-melee-package.js";
import type { MissionDeclared } from "./mission-declared.js";
import { type OwnershipPlan, planOwnership } from "./ownership-plan.js";
import { PackageOutput } from "./package-output.js";
import { applyOperations, combineSections, type PackageView, packageView, type RanSection, type SectionName, type SectionResult } from "./package-sections.js";
import { readRegionsXml } from "./read-regions-xml.js";
import { componentListSection } from "./sections/component-list-section.js";
import { conversationSection } from "./sections/conversation-section.js";
import { cutscenesSection } from "./sections/cutscenes-section.js";
import { declaredContentSection } from "./sections/declared-content-section.js";
import { doodadCatalogsSection } from "./sections/doodad-catalogs-section.js";
import { lightingMapSection } from "./sections/lighting-map-section.js";
import { mapInfoSection } from "./sections/map-info-section.js";
import { missionDataSection } from "./sections/mission-data-section.js";
import { compositeActors } from "./write-composite-actors.js";
import { objectsSection } from "./sections/objects-section.js";
import { pathingSection } from "./sections/pathing-section.js";
import { regionsSection } from "./sections/regions-section.js";
import { terrainSection } from "./sections/terrain-section.js";
import { triggersSection } from "./sections/triggers-section.js";
import { DEFAULT_DEPENDENCIES } from "./write-document-info-xml.js";
import { missionRegions, numberRegions } from "./write-regions-xml.js";
import { zonesBesideKept } from "./zones-beside-kept.js";

export type WriteMapPackageOptions = {
  readonly blueprint: MissionBlueprint;
  readonly outputDir: string;
  readonly includeObjects?: boolean;
  readonly includeRegions?: boolean;
  /** Writes Triggers, MapScript.galaxy and localized strings; outcome triggers reference placed Objects. */
  readonly includeTriggers?: boolean;
  /** Replaces the triggers built from the blueprint (implies includeTriggers). */
  readonly triggers?: TriggerDocument;
  /**
   * Extra catalog files for Base.SC2Data/GameData, e.g. { "LightData.xml": "<Catalog>…" }: their entries go in
   * beside the compile's own, an entry it writes too refused. Given for a melee map, they replace its cosmetic catalogs.
   */
  readonly gameData?: Readonly<Record<string, string>>;
  /** The screenplay's parsed script, its voice files and their format in the package, .ogg unless given (required when the blueprint references a script). */
  readonly script?: { readonly script: Script; readonly audioDir: string; readonly voiceFormat?: VoiceFormat };
  /** Encodes a .wav voice file to Ogg Vorbis; ffmpeg, cached by content in the system's temporary folder, by default. */
  readonly derive?: Derive;
  /** The Campaign Mod's library, which the Mechanics' triggers may call (mods/library.ts). */
  readonly library?: CampaignLibrary;
  /** The libraries in reach of the map, which its triggers' calls are written from: the game's and its Workspace dependency mods' (librariesInReach); the game's alone when left out. */
  readonly libraries?: Readonly<Record<string, GameLibrary>>;
  readonly dependencies?: readonly string[];
  /** Cutscene Editor files written to Base.SC2Data/Cutscenes/<name>.SC2Cutscene, by name: the Mission's Cinematics. */
  readonly cutscenes?: Readonly<Record<string, string>>;
  /** The Light ids those Cinematics switch to: a Plugin's Light among them goes into LightData. */
  readonly cinematicLights?: readonly string[];
  /** The Blueprint's own trigger elements, read from its `triggers` files, and its `triggerFolders` (ADR-0026): compiled beside the concepts' triggers. */
  readonly authoredTriggers?: AuthoredTriggers;
  /** The Mission's trigger scenes, checked and timed (cutscene/trigger-scene.ts); the Blueprint's `screenplay.script.triggerScenes` need them. */
  readonly triggerScenes?: readonly TimedTriggerScene[];
  /** Timestamp recorded in each component's .version file; defaults to now. */
  readonly savedAt?: Date;
  /** Playable bounds [left, bottom, right, top], in place of the Blueprint's (map-bounds.ts playableBounds): a melee map's. */
  readonly playableBounds?: readonly [number, number, number, number];
  /**
   * Writes a melee map (#213) instead of a Mission: User players with any race and a random start
   * and no Computer players, a StartLoc point at each start, the stock Melee Initialization trigger
   * in place of the blueprint's, and only the cosmetic catalogs (melee research §4).
   */
  readonly melee?: MeleeOptions;
  /**
   * The last compile's record (ADR-0010). With one, the package is merged: what the record lists
   * is replaced and everything else is left byte for byte. Without, every file is written whole.
   */
  readonly previousRecord?: CompileRecord;
  /** Saves the record: before the package is written (with the previous record's entries too, in case the compile is cut short) and after. */
  readonly saveRecord?: (record: CompileRecord) => Promise<void>;
  /**
   * What the author decided for Compiled Content the Editor changed (editor-changes.ts): kept or
   * discarded, by entry name. A change with no decision stops the compile before it writes anything.
   */
  readonly decisions?: EditorDecisions;
  /** Only compares the record with the package, throwing EditorChangesError as the compile would, and writes nothing. */
  readonly dryRun?: boolean;
  /** The files of the Blueprint's own doodads (missionDoodadFiles), each written at its storage path: given whenever it has any. */
  readonly doodadFiles?: readonly DoodadFile[];
  /** The slot of each of a Blueprint doodad's swaps (missionDoodadFiles), by its id: given for every doodad that swaps textures. */
  readonly doodadSwaps?: ReadonlyMap<string, readonly SwapSlot[]>;
  /**
   * The Campaign Mod's doodad types, when the map's dependencies don't load the Campaign Mod (its
   * `dependency`): a placed one is warned about, naming the dependency to add, since the Editor shows
   * a placeholder for it. Core's doodad catalog knows only the game's, so missingDoodadDependencies can't.
   */
  readonly unloadedModDoodads?: { readonly dependency: string; readonly types: ReadonlySet<string> };
  /**
   * The Blueprint's Declared Content (domain/declared-content.ts), read from its folder
   * (readMissionDeclared): merged in beside what the compile writes, as a mod's compile writes it.
   * Given whenever the Blueprint declares any, or a doodad of its own has a name.
   */
  readonly declared?: MissionDeclared;
};

export type MeleeOptions = {
  /** Each spawn's start location, at its town hall's centre: Player 1's first. */
  readonly startLocations: readonly { readonly x: number; readonly y: number }[];
  /** The rotation the blueprint's two halves keep to (#214): the terrain and resource bases are drawn to match. */
  readonly symmetry?: Rot180;
  /** The mains (#215): a ramp connection up onto one is always the Editor's diagonal ramp. */
  readonly diagonalRampsOnto?: ReadonlySet<string>;
  /** Places the map's units on the drawn terrain in place of the Mission placements (#215: standard bases, plates). */
  readonly placeUnits?: (terrain: TerrainRasterizationResult) => { readonly units: readonly PlacedUnit[]; readonly warnings: readonly string[] };
};

/**
 * The options with CellAttribute_Pnp on the previous record when the last compile wrote none (it
 * painted nothing) but the package has one: a layer the author painted in the Editor since, which
 * the compile now decides on, or that sync brings back, as any Compiled file the Editor changed.
 * Its fingerprint is no file's (UNWRITTEN), so it reads as changed unless nothing is painted in it.
 * Beside Kept ground the file is the package's.
 */
function pathingOnRecord(options: WriteMapPackageOptions, plan: OwnershipPlan): WriteMapPackageOptions {
  const record = options.previousRecord;
  if (!record || plan.owner("pathing") === "package" || !existsSync(path.join(options.outputDir, PATHING_FILE))) return options;
  const listed = (entries: readonly { readonly kind: string; readonly path?: string }[]): boolean => entries.some((entry) => entry.kind === "file" && entry.path === PATHING_FILE);
  if (listed(record.entries) || listed(record.kept ?? [])) return options;
  return { ...options, previousRecord: { ...record, entries: [...record.entries, { kind: "file", path: PATHING_FILE, fingerprint: UNWRITTEN }] } };
}

/**
 * Writes the package; returns advice for the author that didn't stop the compile. A Mission's
 * package is compiled by its Package Part sections (package-sections.ts, ADR-0032), run in the
 * order below: each returns its operations, and nothing is applied until every section has run and
 * one writer per file and per strings key is checked. A melee map is still the old writer's (#247).
 */
export async function writeMapPackage(given: WriteMapPackageOptions): Promise<{ readonly warnings: readonly string[]; readonly record: CompileRecord }> {
  if (given.melee) return writeMeleePackage(given);
  // How the package is compiled and who owns each part of it, decided once; the sections below ask them.
  const packageMode = missionPackageMode(given.blueprint);
  const plan = planOwnership({ blueprint: given.blueprint, outputDir: given.outputDir, melee: false, packageMode });
  const options = pathingOnRecord(given, plan);
  const {
    blueprint,
    outputDir,
    includeObjects = false,
    includeRegions = false,
    triggers: override,
    includeTriggers: triggersRequested = override !== undefined,
    script: scriptRequested,
    cutscenes = {},
    previousRecord,
    decisions,
  } = options;

  // A Blueprint with Kept terrain keeps its package's terrain, map info and triggers (ADR-0010): the
  // compile writes only what the Blueprint declares beside them, its triggers spliced in beside the
  // Kept ones.
  // Compiled against the Catalog the Blueprint was validated against, its Campaign Mod's entries with the game's.
  const catalog = blueprintCatalog(blueprint);
  const pkg = packageView(outputDir);
  const packageRefusal = plan.packageRefusal(previousRecord !== undefined, pkg.has("MapInfo"));
  if (packageRefusal) throw new Error(packageRefusal);
  // Kept References are what the Mission's triggers call in the package, so they matter only to a
  // compile that builds them, and only in the Mission's own package: its record keeps the Kept
  // triggers they name from being written over, and elsewhere what they name isn't there.
  const buildsMissionTriggers = triggersRequested && !override;
  // The Blueprint's own triggers' element Ids (ADR-0026): a reference or a hold naming one names nothing in the package.
  const blueprintTriggers = new Set((options.authoredTriggers?.triggers ?? []).map(({ trigger }) => trigger.id));
  const referencesRefusal = plan.keptReferencesRefusal(buildsMissionTriggers, previousRecord !== undefined, blueprintTriggers);
  if (referencesRefusal) throw new Error(referencesRefusal);
  // Each Kept Reference found in the package, a Kept trigger or variable called by the Editor's names.
  // A trigger reference may name one of the Blueprint's own triggers instead, by the same element Id (ADR-0026).
  const resolved = buildsMissionTriggers ? await resolveKeptReferences(blueprint, outputDir, (options.authoredTriggers?.triggers ?? []).map(({ trigger }) => trigger)) : blueprint;
  // Beside Kept terrain the package keeps its own conversation, so the Screenplay's script plays no
  // line, unless it has been converted to the Screenplay (map/mission-conversation.ts): then the
  // compile writes it over the Kept one, and its lines play.
  const conversion = packageMode.conversation === "converted" ? blueprint.screenplay.script?.conversion : undefined;
  const script = packageMode.conversation === "kept" ? undefined : scriptRequested;
  const besideKeptTriggers =
    plan.besideKept && buildsMissionTriggers
      ? conversion
        ? buildMissionTriggers(resolved, {
            ...(script ? { script: script.script } : {}),
            // A converted conversation's imported lines play their imported Sounds.
            importedSounds: conversion.importedSounds,
            ...(options.library ? { library: options.library } : {}),
            ...(options.triggerScenes ? { triggerScenes: options.triggerScenes } : {}),
          })
        : buildMissionTriggers(bindLikeOriginal({ ...resolved, screenplay: { ...resolved.screenplay, script: undefined } }, resolved), options.library ? { library: options.library } : {})
      : undefined;
  // The Blueprint's own triggers are compiled with the Mission's, never into a stock trigger's map.
  const authored = buildsMissionTriggers && hasAuthoredTriggers(options.authoredTriggers) ? options.authoredTriggers : undefined;
  const includeTriggers = plan.writesTriggers(triggersRequested, authored !== undefined || (besideKeptTriggers !== undefined && besideKeptTriggers.triggers.length + besideKeptTriggers.variables.length > 0));
  const triggersRefusal = plan.triggersRefusal(includeTriggers, pkg.has("Triggers"));
  if (triggersRefusal) throw new Error(triggersRefusal);
  // Beside Kept terrain an unconverted conversation is the package's own, and the compile warns (compileMission).
  if (blueprint.screenplay.script && includeTriggers && !override && !script && packageMode.conversation !== "kept") {
    throw new Error("The blueprint's screenplay references a script; pass `script` to writeMapPackage");
  }

  // The ground every section stands on. Beside Kept ground the terrain is the package's: Zones that
  // generate theirs write it cell by cell into it (src/map/zones-beside-kept.ts), and the dressing and
  // units stand on it as written. With no generating Zone, nothing is generated: Kept Zones get no
  // generated ground or dressing.
  const besideKept = plan.besideKept ? await zonesBesideKept(outputDir, blueprint, previousRecord!, decisions) : undefined;
  const terrain = besideKept?.zones.terrain ?? rasterizeTerrain(blueprint, { limitCliffSets: true });
  const dressing = besideKept?.zones.dressing ?? expandDressing(blueprint, terrain);
  // Beside Kept ground the ground is the package's with the Zones written in, not the generator's alone.
  const groundAt = (x: number, y: number): number =>
    besideKept ? vertexHeightAt(besideKept.zones.heights, blueprint.mapSize.width + 1, x, y) : terrainHeightAt(terrain, blueprint.mapSize.width, x, y);
  const placed = expandPlacements(blueprint, terrain);
  const { dependencies, warnings: dependencyWarnings } = mapDependencies(blueprint, dressing.doodads, options);
  // Compiled regions keep their numbers unless a Kept region holds one; the triggers follow (ADR-0010).
  const regions = includeRegions ? missionRegions(blueprint, dressing.setPieces, waveWarningRegions(blueprint), boundsRegions(blueprint)) : [];
  const regionIds = numberRegions(regions.length, await keptRegionIds(pkg, previousRecord));
  const declared = options.declared;
  const record = previousRecord ? { previousRecord } : {};

  await mkdir(outputDir, { recursive: true });
  // The sections, in their declared order: the order their operations are applied in, and their warnings given.
  const ran: RanSection[] = [];
  const run = async (name: SectionName, result: SectionResult | Promise<SectionResult>): Promise<void> => void ran.push({ name, result: await result });
  await run("terrain", terrainSection({ blueprint, terrain, ...(besideKept ? { besideKept } : {}), catalog, ...record, ...(decisions ? { decisions } : {}) }, plan, pkg));
  await run("pathing", pathingSection({ blueprint, terrain, doodads: dressing.doodads, catalog, includeDoodads: includeObjects }, plan));
  await run("lightingMap", lightingMapSection({ blueprint }, plan));
  await run(
    "mapInfo",
    mapInfoSection(
      {
        blueprint,
        terrain,
        units: placed.units,
        dependencies,
        ...(options.playableBounds ? { playableBounds: options.playableBounds } : {}),
        reveals: includeTriggers && !override && blueprint.beats.some((beat) => beat.reveals.length > 0),
        ...(options.triggerScenes ? { triggerScenes: options.triggerScenes } : {}),
        ...record,
        ...(decisions ? { decisions } : {}),
      },
      plan,
      pkg,
    ),
  );
  await run("cutscenes", cutscenesSection({ cutscenes }));
  await run("objects", objectsSection({ blueprint, dressing, placed, groundAt, catalog, includeObjects, ...record }, plan, pkg));
  if (includeRegions) await run("regions", regionsSection({ regions, ids: regionIds }));
  await run(
    "triggers",
    triggersSection(
      {
        blueprint,
        resolved,
        writes: includeTriggers,
        builds: buildsMissionTriggers,
        ...(override ? { override } : {}),
        ...(besideKeptTriggers ? { besideKept: besideKeptTriggers } : {}),
        ...(authored ? { authored } : {}),
        blueprintTriggers,
        ...(script ? { script: script.script } : {}),
        ...(options.library ? { library: options.library } : {}),
        ...(options.libraries ? { libraries: options.libraries } : {}),
        ...(options.triggerScenes ? { triggerScenes: options.triggerScenes } : {}),
        ...(includeRegions ? { regions: { regions, ids: regionIds } } : {}),
        ...record,
      },
      plan,
      pkg,
    ),
  );
  await run(
    "conversation",
    conversationSection(
      { ...(script ? { script } : {}), ...(conversion && script ? { conversion } : {}), writesTriggers: includeTriggers, cutscenes, derive: options.derive ?? machineDerive(emptyMachineConfig()), ...record },
      pkg,
    ),
  );
  await run("doodadCatalogs", doodadCatalogsSection({ blueprintId: blueprint.id, doodads: includeObjects ? blueprint.doodads : [], ...(options.doodadFiles ? { files: options.doodadFiles } : {}), ...(options.doodadSwaps ? { swaps: options.doodadSwaps } : {}) }));
  // Each Plugin Mechanic's buildGameData hook runs once for this compile, for its catalogs, strings and hotkeys.
  // Beside Kept terrain the map's data is Kept Content, edited in place: the compile writes none.
  const compilesData = includeTriggers && !override && plan.owner("missionData") === "compile";
  await run(
    "missionData",
    missionDataSection(
      {
        blueprint,
        compilesData,
        mechanicData: compilesData ? buildMechanicGameData(blueprint) : [],
        cinematicLights: options.cinematicLights ?? [],
        ...(terrain.textureSets ? { textureSets: terrain.textureSets } : {}),
        handedOver: ran.flatMap(({ result }) => (result.catalogs ? [result.catalogs] : [])),
        ...(declared ? { declared } : {}),
        gameData: options.gameData ?? {},
        writesStrings: includeTriggers,
      },
      plan,
    ),
  );
  // A Blueprint doodad's type would name a Composite's actor too. The catalogs refuse the clash when they hold the Composites'
  // actors, which only a compile that writes the Mission's data adds: this refuses it in a package that writes none.
  const compositeIds = new Set(compositeActors(blueprint).map((actor) => actor.id));
  const clash = (includeObjects ? blueprint.doodads : []).find((doodad) => compositeIds.has(doodad.id));
  if (clash) throw new Error(`The Blueprint's doodad ${clash.id} has the id of a Composite's actor: give one of them another id`);
  if (declared) {
    // The files the sections before it write, each one writer, for its includes list and Accepted Removals.
    const written = new Map(combineSections(ran).operations.flatMap((operation) => (operation.kind === "write" ? [[operation.file, operation] as const] : [])));
    await run("declaredContent", declaredContentSection({ declared, written, ...record }, pkg));
  }
  await run("componentList", componentListSection({ components: ran.flatMap(({ result }) => result.components ?? []), savedAt: options.savedAt ?? new Date() }, plan));

  // One writer per file and per strings key, over every section's operations, before any is applied.
  const { operations, converts } = combineSections(ran);
  // The Equivalence Check every Kept part a section writes over is converted under: a converted
  // conversation's, the Blueprint's own triggers', its Declared Content's.
  const equivalence = (conversion && script) || authored || declared ? new EquivalenceCheck(blueprint.acceptedDifferences, "Mission Blueprint") : undefined;
  for (const { result } of ran) for (const { item, reason, by } of result.gone ?? []) equivalence!.expectGone(item, reason, by);
  const out = new PackageOutput(
    outputDir,
    previousRecord,
    decisions,
    // A whole strings file the Declared Content writes is compared with its Kept original less its Accepted Removals, as a mod's is.
    equivalence && declared ? replaceKeptLessRemovals(equivalence.replaceKept, declared.removals) : equivalence?.replaceKept,
    {},
    equivalence ? (name) => converts.has(name) : undefined,
  );
  await applyOperations(out, operations, ran.map(({ result }) => result));
  const written = await out.finish(options.dryRun ? undefined : options.saveRecord, { dryRun: options.dryRun ?? false, ...(equivalence ? { beforeWrite: () => equivalence.assertPassed() } : {}) });
  // The map script as written, Kept parts and all, its calls against the functions in reach (#170): the game compiles it on every load.
  const mapScript = path.join(outputDir, "MapScript.galaxy");
  const callWarnings = includeTriggers && !options.dryRun && existsSync(mapScript) ? nativeCallWarnings(await readFile(mapScript, "utf8"), options.libraries ?? gameTriggerLibraries()) : [];

  return {
    record: written,
    warnings: [
      ...out.unusedKept.map((entry) => describeUnusedKept(entry, blueprint)),
      ...(equivalence?.unneeded ?? []).map(({ item }) => `acceptedDifferences names ${item}, which the compile writes as the Editor had it: the difference is gone, so it can come out`),
      ...(besideKept?.warnings ?? []),
      ...dependencyWarnings,
      ...ran.flatMap(({ result }) => result.warnings ?? []),
      ...callWarnings,
    ],
  };
}

/**
 * The map's dependencies, the Blueprint's with those its doodads need. Doodads from campaign
 * packages need their campaign as a dependency, or the Editor shows them as unknown: what's missing
 * is added, and said so.
 */
function mapDependencies(
  blueprint: MissionBlueprint,
  dressing: readonly { readonly type: string }[],
  options: Pick<WriteMapPackageOptions, "dependencies" | "unloadedModDoodads">,
): { readonly dependencies: readonly string[]; readonly warnings: readonly string[] } {
  // DocumentInfo and DocumentHeader must agree; the game resolves dependencies from the header.
  const declaredDependencies = options.dependencies ?? blueprint.dependencies ?? DEFAULT_DEPENDENCIES;
  const doodadTypes = [...blueprint.anchors.flatMap((anchor) => (anchor.kind === "doodad" && anchor.doodadType ? [anchor.doodadType] : [])), ...dressing.map((doodad) => doodad.type)];
  // A custom mod (a file: dependency) may bring them in through its own dependencies, which we
  // can't see: then only warn.
  const missing = missingDoodadDependencies(doodadTypes, declaredDependencies);
  const customMod = declaredDependencies.find((dependency) => dependency.startsWith("file:"));
  const add = customMod ? [] : [...missing.keys()].filter((dependency) => !dependency.startsWith("("));
  const warnings = [...missing].map(([dependency, types]) =>
    dependency.startsWith("(")
      ? `Doodads ${types.join(", ")} come from a package with no known dependency ${dependency.slice(1, -1)}; add it in the Editor.`
      : customMod
        ? `Doodads ${types.join(", ")} need ${dependency}; check that ${customMod} brings it in, or add it to the blueprint's dependencies.`
        : `Added dependency ${dependency} for doodads ${types.join(", ")}.`,
  );
  const unloaded = options.unloadedModDoodads;
  const ownTypes = new Set(blueprint.doodads.map((doodad) => doodad.id));
  const needMod = unloaded ? [...new Set(doodadTypes)].filter((type) => unloaded.types.has(type) && !ownTypes.has(type)) : [];
  if (unloaded && needMod.length > 0) {
    warnings.push(`Doodads ${needMod.join(", ")} are the Campaign Mod's, which the map doesn't load: add ${unloaded.dependency} to the Blueprint's dependencies, or the Editor shows a placeholder for each.`);
  }
  return { dependencies: [...declaredDependencies, ...add], warnings };
}

/** The ids of the package's Kept regions: those in its Regions that the previous compile didn't write. None without a record. */
async function keptRegionIds(pkg: PackageView, previousRecord: CompileRecord | undefined): Promise<Set<number>> {
  const regions = previousRecord ? await pkg.text("Regions") : undefined;
  if (!previousRecord || regions === undefined) return new Set();
  // A region the author kept from the compile holds its own number: the Blueprint still declares it there.
  const recorded = recordedIds(previousRecord, "region");
  return new Set(readRegionsXml(regions).flatMap((region) => (recorded.has(region.id) ? [] : [region.id])));
}
