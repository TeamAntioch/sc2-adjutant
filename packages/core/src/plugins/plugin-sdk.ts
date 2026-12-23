// What a Plugin's code imports from core, as `@team-antioch/sc2-adjutant/plugin-sdk`: the plugin API, the typed GUI
// trigger primitives (ADR-0002) that Mechanics build their triggers from, the types a Mechanic
// contributes its own primitives with, the types a Campaign Pack names its Screenplays with, the
// types a Style Pack's rules fill the dresser's and painter's slots with, and what a Host
// Adapter's capabilities take, return and read and write images with, the Capture Tour watch it
// hands a running game to (ADR-0031), and the WhiteoutFlakes
// viewer driver the macOS and Windows Host Adapters render and export models with, the CASC
// extractor's game-file reads, and the terrain heights the height-tuner Utility makes.

export { type TourRecorder, type TourWatch, type TourWorld, VIDEO_STOPS_FILE, watchTour } from "../capture/capture-tour.js";
export { type GameSystem, ownedGame, QUIT_GRACE_SECONDS, quitForeignGames, quitOwnedGame, refuseForeignGame, sameGame, stillRuns } from "../host/game-ownership.js";
export {
  CAPTURE_MAPS_FOLDER,
  FOREIGN_GAME_REFUSAL,
  type GameProcess,
  type CaptureTourRequest,
  type CaptureTourResult,
  type EditorCheckFailed,
  type HostContext,
  modelNotFound,
  type ChoosePieces,
  type CliffPileShape,
  type CliffTexturePair,
  type ConnectionState,
  type CutsceneSourceKind,
  defineMechanic,
  type Footprint,
  type LineNamingContext,
  type Mechanic,
  type MechanicConnectionChange,
  type MechanicContext,
  type MechanicEntryContext,
  type MechanicGameData,
  type MechanicMomentRef,
  type MechanicIssue,
  type MechanicPlacedUnit,
  type MechanicPrimitives,
  type MechanicThreat,
  type MechanicThreatContext,
  type MechanicTriggerContext,
  type MechanicTriggers,
  type NamingTemplate,
  type PilePiece,
  type PileRole,
  type PluginCode,
  type PluginLight,
  type ScaleRange,
  type ScreenplayNamingContext,
  type ScreenplayRequest,
  type ScreenplaySource,
  type Schedule,
  type ShorePileShape,
  type StampedComposite,
  type StyleRandom,
  type StyleRule,
  type StyleRuleSlot,
  type StyleRuleSlots,
  type ThreatConsequence,
} from "./plugin-api.js";
export type { CliffPile, DressingMember } from "../domain/mission-blueprint.js";
export { slugId } from "../domain/mission-blueprint.js";
export { COUNTDOWN_TELEGRAPH } from "../domain/threat.js";
export { findPackageFile, packageAssetRoots, type PackageFile } from "../catalog/package-files.js";
export { readM3MaterialTextures, readM3TexturePaths, type M3LayerSlot, type M3MaterialTextures } from "../catalog/m3-textures.js";
export { readPng, type RgbaImage } from "../preview/read-png.js";
export { exportGltfWithViewer, exportWithViewer, renderWithViewer, stageModel, type TexturePlacement, type ViewerRun, viewerRendererKey, WorkerPool } from "../host/whiteoutflakes.js";
export { writeRgbaPng } from "../preview/write-png.js";
export { regionIdForZone } from "../map/region-ids.js";
export { stableObjectId } from "../map/stable-object-id.js";
export {
  behaviorLink,
  block,
  call,
  callValue,
  pickedUnit,
  setLighting,
  stableElementId,
  triggeringUnit,
  triggerVariable,
  turnOffCurrentTrigger,
  USER_PLAYER,
} from "../triggers/build-mission-triggers.js";
export { compare, debugMessage, type DebugPiece, ifThen, runTrigger, titleWords, unitIsAlive } from "../triggers/trigger-builders.js";
export { NTVE_FUNCTIONS, NTVE_PRESETS, SUB_FUNCTIONS, type FunctionDef, type ParamDef, type PresetDef, type SubFunctionDef } from "../triggers/trigger-catalog.js";
export type { ElementId, Trigger, TriggerBlock, TriggerCall, TriggerParam, TriggerVariable } from "../triggers/trigger-model.js";
// For a Utility that builds test maps (anim-testbed): the game's packages' ids, the Workspace's own
// sounds and recorded animations, a model's clips, writing a script into a map, and running a
// capture tour through the Editor Broker.
export { packageEntries, packageName, type PackageEntries } from "../map/game-packages.js";
export { gameUnitIds } from "../catalog/tech-catalog.js";
export { readM3Sequences, type M3Sequence } from "../catalog/m3-sequences.js";
export { catalogModelAnims, type ModelAnims } from "../catalog/model-anims.js";
export { definedSounds, workspaceSounds } from "../mods/sound-mix.js";
export { withCustomScript, withCustomScriptInMapScript } from "../triggers/custom-script.js";
export { writeMapScript } from "../triggers/write-map-script.js";
export { workspaceFor, workspaceRootFor, type Workspace } from "./workspace.js";
export { loadHost, requireCapability } from "../host/host.js";
export { loadMachineConfig } from "../host/machine-config.js";
export { runBrokeredCapture } from "../capture/editor-broker-client.js";
// For a Utility that builds terrain test maps (height-tuner): compiling a generated Blueprint, the
// terrain files it then repaints, a texture's red channel rewritten at every mip, and the machine's
// paths (the game's install, the cache).
export { compileMission } from "../map/compile-mission.js";
export { readT3TerrainXml } from "../terrain/read-t3-terrain-xml.js";
export { readT3TextureMasks } from "../terrain/read-t3-texture-masks.js";
export { writeT3TextureMasks } from "../terrain/write-t3-texture-masks.js";
export { writeT3SyncTextureInfo } from "../terrain/write-t3-sync-texture-info.js";
export { TEXELS_PER_CELL } from "../terrain/texture-grid.js";
export { ddsLayout, decodeDds, recolourDdsAt, type DdsImage } from "../catalog/dds.js";
export { CASC_TOOL_VARIABLE, cascTool, extract, filesByLowerPath, findExtracted, gameFile, readGameFile, STOCK_MODS, storagePattern } from "../host/casc.js";
export { correlation, downsampled, flattenBands, type Height, meanOf, readRed, type RedReading, zeroShare } from "../catalog/heights.js";
export {
  DEFAULT_VARIANTS,
  MAX_VARIANTS,
  needsNormalMap,
  parseHeightStep,
  parseVariant,
  parseVariants,
  type Variant,
  VARIANT_KINDS,
  type VariantKind,
  variantLabel,
  variantName,
  variantRecipe,
  variantSuffix,
} from "../catalog/height-variants.js";
export { heightOf, type NormalHeights, readNormalHeights, tunedNormalMap, withHeight } from "../catalog/height-normal-map.js";
export { hostContext } from "../host/machine-config.js";
