// The triggers section (ADR-0032): Triggers, MapScript.galaxy and TriggerStrings, the Mission's
// triggers spliced in beside the Kept ones through the map triggers model (triggers/map-triggers.ts), the
// Blueprint's own triggers among them (ADR-0026), a converted one in place of its Kept original under
// the Equivalence Check; the game strings the triggers show, handed to the map's catalogs; and the
// Kept triggers a hold switches off (ADR-0014).

import type { TimedTriggerScene } from "../../cutscene/trigger-scene.js";
import type { CompileRecord, CompileRecordEntry } from "../../domain/compile-record.js";
import { recordedIds } from "../../domain/compile-record.js";
import type { MissionBlueprint } from "../../domain/mission-blueprint.js";
import type { GameLibrary } from "../../mods/library-galaxy.js";
import type { CampaignLibrary } from "../../plugins/plugin-api.js";
import type { Script } from "../../script/name-script.js";
import { boundsWarnings } from "../../triggers/beat-bounds.js";
import { beatOrderWarnings } from "../../triggers/beat-order.js";
import { revealWarnings } from "../../triggers/beat-reveals.js";
import type { AuthoredTriggers } from "../../triggers/blueprint-triggers.js";
import { buildMechanicWarnings, buildMissionTriggers } from "../../triggers/build-mission-triggers.js";
import { holdBlueprintTriggers, keptHolds, type KeptHoldEntry } from "../../triggers/kept-holds.js";
import { MapTriggers } from "../../triggers/map-triggers.js";
import { renumberRegions } from "../../triggers/renumber-regions.js";
import { recordedItemKeys } from "../../triggers/splice-triggers.js";
import type { TriggerDocument } from "../../triggers/trigger-model.js";
import { waveWarnings } from "../../triggers/wave-triggers.js";
import { triggerTextStrings, writeStringsFile } from "../../triggers/write-trigger-strings.js";
import { TRIGGER_STRINGS } from "../editor-changes.js";
import { refuseKeptScriptNames } from "../kept-references.js";
import { GAME_STRINGS, MapCatalogs } from "../map-catalogs.js";
import type { OwnershipPlan } from "../ownership-plan.js";
import type { PackageOperation, PackageView, SectionResult } from "../package-sections.js";
import type { missionRegions } from "../write-regions-xml.js";

export type TriggersInput = {
  /** The Blueprint: its title, Beats, Waves and Mechanics, for the triggers' warnings. */
  readonly blueprint: MissionBlueprint;
  /** The Blueprint with its Kept References resolved: what the triggers are built from. */
  readonly resolved: MissionBlueprint;
  /** Whether the compile writes triggers (the ownership plan's writesTriggers). */
  readonly writes: boolean;
  /** Whether the compile builds the Mission's own triggers: asked for, and no stock document in their place. */
  readonly builds: boolean;
  /** A stock trigger document written in place of the Mission's own (a test map's). */
  readonly override?: TriggerDocument;
  /** Beside Kept terrain, the Mission's triggers as built to splice in beside the Kept ones. */
  readonly besideKept?: TriggerDocument;
  /** The Blueprint's own trigger elements (ADR-0026), compiled with the Mission's. */
  readonly authored?: AuthoredTriggers;
  /** The Element Ids of the Blueprint's own triggers: a hold naming one is switched off in its body. */
  readonly blueprintTriggers: ReadonlySet<string>;
  readonly script?: Script;
  readonly library?: CampaignLibrary;
  readonly libraries?: Readonly<Record<string, GameLibrary>>;
  readonly triggerScenes?: readonly TimedTriggerScene[];
  /** The regions the package writes and their numbers, which the triggers follow; none when it writes no regions. */
  readonly regions?: { readonly regions: ReturnType<typeof missionRegions>; readonly ids: readonly number[] };
  readonly previousRecord?: CompileRecord;
};

export async function triggersSection(input: TriggersInput, plan: OwnershipPlan, pkg: PackageView): Promise<SectionResult> {
  const { blueprint, resolved, override, authored, blueprintTriggers, previousRecord } = input;
  const operations: PackageOperation[] = [];
  const entries: CompileRecordEntry[] = [];
  const converts: string[] = [];
  const warnings: string[] = [];
  const catalogs = new MapCatalogs();
  const library = input.library ? { library: input.library } : {};
  const libraries = input.libraries ? { libraries: input.libraries } : {};

  // The package's triggers, opened once: the Kept elements the compile's go in beside (triggers/map-triggers.ts).
  const model = await MapTriggers.open((file) => pkg.text(file));
  let held = false;

  if (input.writes) {
    const built =
      override ??
      input.besideKept ??
      buildMissionTriggers(resolved, { ...(input.script ? { script: input.script } : {}), ...library, ...(input.triggerScenes ? { triggerScenes: input.triggerScenes } : {}) });
    // A Beat's bounds regions are named by their source, from where they were written.
    const regions = input.regions;
    const triggers = regions ? renumberRegions(built, regions.ids, regions.regions.flatMap((region, index) => (region.source.kind === "bounds" ? [regions.ids[index]!] : []))) : built;
    if (previousRecord) {
      // A Compiled trigger the author kept is the compile's own name, which it no longer writes.
      const compiled = recordedItemKeys([...previousRecord.entries, ...(previousRecord.kept ?? [])], ["trigger", "variable"]);
      await refuseKeptScriptNames(pkg.root, compiled, triggers);
    }
    model.addConcepts(triggers, { mapName: blueprint.title, ...libraries, ...(authored ? { uses: MapTriggers.librariesOf(authored) } : {}) });
    // The Blueprint's own triggers go in beside the compile's, among the Kept elements they may name (ADR-0026).
    // A hold on a Blueprint trigger (one converted from Kept) switches its start off in its body, as a hold does a Kept one's in the package (ADR-0014).
    const withAuthored = authored ? model.addAuthored({ ...authored, triggers: holdBlueprintTriggers(authored.triggers, keptHolds(resolved)) }, { ...libraries, ...(previousRecord ? { record: previousRecord } : {}) }) : undefined;
    // Written where the package has them, a converted one in place of its Kept original, under the Equivalence Check.
    for (const { kind, id, blocks } of withAuthored?.converted ?? []) {
      converts.push(`${kind}:${id}`);
      for (const block of blocks) converts.push(`galaxy:MapScript.galaxy:${block}`);
    }
    const compiled = model.compiled()!;
    operations.push({ kind: "write", file: "Triggers", content: compiled.triggers, as: "triggers" });
    operations.push({ kind: "write", file: "MapScript.galaxy", content: compiled.script, as: "mapscript" });
    // Core's game strings, beside the Mechanics' (the missionData section's), by key.
    catalogs.addStrings(
      GAME_STRINGS,
      {
        // Beside Kept terrain the map's name and descriptions are the package's own.
        ...(plan.owner("missionData") === "package" ? {} : { "DocInfo/Name": blueprint.title, "DocInfo/DescLong": blueprint.summary ?? blueprint.setting, "DocInfo/DescShort": blueprint.setting }),
        ...triggerTextStrings(triggers),
        ...withAuthored?.gameStrings[GAME_STRINGS],
      },
      "the Mission's name and triggers",
    );
    operations.push({ kind: "write", file: TRIGGER_STRINGS, content: writeStringsFile({ ...model.conceptNames(), ...withAuthored?.triggerStrings }), as: "strings" });
    // A Blueprint trigger's words in another locale's GameStrings.
    for (const [file, strings] of Object.entries(withAuthored?.gameStrings ?? {})) if (file !== GAME_STRINGS) operations.push({ kind: "write", file, content: writeStringsFile(strings), as: "strings" });
  }

  // A held Kept trigger's start is switched off in the package, and back on once no hold keeps it (ADR-0014).
  const previousHolds = (previousRecord?.entries ?? []).filter((entry): entry is KeptHoldEntry => entry.kind === "kept-hold");
  const holds = keptHolds(resolved);
  // A hold whose call sits in a Blueprint trigger is switched off in its body (holdBlueprintTriggers), so only the others need the package's Kept triggers.
  const anyHoldInPackage = holds.some((hold) => !blueprintTriggers.has((hold.from ?? hold.trigger).id)) || previousHolds.some((entry) => !blueprintTriggers.has(entry.trigger));
  if (input.builds && anyHoldInPackage) {
    const holdsRefusal = plan.holdsRefusal(pkg.has("Triggers"));
    if (holdsRefusal) throw new Error(holdsRefusal);
    // Merged with the Compiled triggers when there are any; written as they are when the compile writes none.
    const result = model.hold(holds, { previous: previousHolds, compiled: previousRecord ? recordedIds(previousRecord, "trigger") : new Set(), blueprint: blueprintTriggers });
    held = true;
    entries.push(...result.entries);
    warnings.push(...result.notes);
  }
  if (input.writes || held) operations.push({ kind: "map-triggers", triggers: model });

  if (input.writes && !override) warnings.push(...waveWarnings(blueprint), ...revealWarnings(blueprint), ...beatOrderWarnings(blueprint), ...boundsWarnings(blueprint), ...buildMechanicWarnings(blueprint));
  if (input.writes && plan.besideKept && blueprint.mechanics.length > 0) {
    warnings.push("Mechanics' game data, strings and hotkeys aren't compiled beside Kept terrain: the map's data is Kept Content, so only their triggers are written");
  }
  return {
    operations,
    entries,
    converts,
    warnings,
    catalogs,
    components: input.writes
      ? [
          { type: "text", path: "GameText", locale: "enUS" },
          { type: "trig", path: "Triggers" },
        ]
      : [],
  };
}

export type StockTriggersInput = {
  /** The stock document, written as it is: a melee map's Melee Initialization. */
  readonly triggers: TriggerDocument;
  /** The map's name, which the map script's header gives. */
  readonly mapName: string;
  /** The map's name and descriptions in GameStrings, by key: written before the triggers' own words. */
  readonly nameStrings: Readonly<Record<string, string>>;
  /** Who the strings are by, for a clash's refusal. */
  readonly by: string;
};

/**
 * The triggers section of a map with a stock trigger document and no Mission (a melee map):
 * Triggers, MapScript.galaxy and TriggerStrings written whole, and the game strings handed to the
 * map's catalogs.
 */
export function stockTriggersSection(input: StockTriggersInput): SectionResult {
  const { triggers } = input;
  const catalogs = new MapCatalogs();
  catalogs.addStrings(GAME_STRINGS, { ...input.nameStrings, ...triggerTextStrings(triggers) }, input.by);
  // A new package: nothing Kept beside it.
  const model = MapTriggers.of({});
  model.addConcepts(triggers, { mapName: input.mapName });
  const compiled = model.compiled()!;
  return {
    operations: [
      { kind: "write", file: "Triggers", content: compiled.triggers, as: "triggers" },
      { kind: "write", file: "MapScript.galaxy", content: compiled.script, as: "mapscript" },
      { kind: "write", file: TRIGGER_STRINGS, content: writeStringsFile(model.conceptNames()), as: "strings" },
      { kind: "map-triggers", triggers: model },
    ],
    catalogs,
    components: [
      { type: "text", path: "GameText", locale: "enUS" },
      { type: "trig", path: "Triggers" },
    ],
  };
}
