// The compile, import and convert tools: Map Packages and mods from Blueprints, and Kept content brought under a Blueprint's ownership.

import path from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { readMeleeMapBlueprint, writeMeleeMap } from "../../map/compile-melee-map.js";
import { formatMeleeReport } from "../../map/melee-checks.js";
import { buildTestMap, clipFiles, describeClipMap, readTestMapSpec } from "../../map/build-test-map.js";
import { compileMission, describePlaceholders } from "../../map/compile-mission.js";
import { EditorOpenError } from "../../map/editor-refresh.js";
import { withPackageLock } from "../../map/package-lock.js";
import { importMap } from "../../map/import-map.js";
import { MOD_KINDS } from "../../domain/mod-blueprint.js";
import { formatPlaceholder } from "../../mods/asset-sources.js";
import { compileMod } from "../../mods/compile-mod.js";
import { OriginSchema } from "../../domain/asset-source.js";
import { convertAssets, formatConvertedAssets } from "../../mods/convert-assets.js";
import { convertEntries, formatConvertedEntries } from "../../mods/convert-entries.js";
import { type ConvertedSoundSet, convertSoundSet, formatConvertedSoundSet } from "../../mods/convert-sound-set.js";
import { convertFiles, formatConvertedFiles } from "../../mods/convert-files.js";
import { convertLibrary, formatConvertedLibrary } from "../../mods/convert-library.js";
import { convertTriggers, formatConvertedTriggers } from "../../mods/convert-triggers.js";
import { convertMissionTriggers, formatConvertedMissionTriggers } from "../../map/convert-mission-triggers.js";
import { convertScreenplay, formatConvertedScreenplay } from "../../mods/convert-screenplay.js";
import { convertMissionScreenplay, formatConvertedMissionScreenplay, missionConversionNextStep } from "../../map/convert-mission-screenplay.js";
import { importMod } from "../../mods/import-mod.js";
import { formatKeptReport, KEPT_COMPONENTS, keptReport } from "../../mods/kept-report.js";
import { formatProposedRemovals, proposeRemovals } from "../../mods/removals.js";
import { readWorkspaceMod } from "../../mods/workspace-mods.js";
import { missionMapPackage } from "../../map/mission-package.js";
import { missionBlueprintPath, parseMissionBlueprint, readRawBlueprint } from "../../plugins/workspace.js";
import { hostContext } from "../../host/machine-config.js";
import { editorDecisions } from "../../map/editor-changes.js";
import { realPathOf } from "../../util/inside.js";
import { MissionSchema, plain } from "./schemas.js";
import { stageHint, insideWorkspace, defaultOutputDir, oneAtATime, readingMapToEdit } from "./mission-files.js";
import { formatRunLogReport, reportRunLogs } from "../../host/game-run-report.js";
import { describeHandoff, editorHasOpen, editorOpenText, TEST_BUDGET_SECONDS, TEST_MIN_SECONDS, testInGame } from "./editor-handoff.js";
import { hasKeptTerrain } from "../../domain/mission-blueprint.js";
import { buildLayoutModel } from "../../layout/layout-model.js";
import { routeTestResults } from "../../layout/route-checks.js";
import { type CallContext } from "../call-context.js";
import { BANK_FIXTURES_FOLDER, missionBankFixture } from "../../capture/bank-fixtures.js";
import { fixtureBanks, saveBanksAsFixture, unrestoredFixtureRun } from "../../capture/bank-snapshots.js";
import { bankReport } from "./bank-report.js";
import { type CombatManifest, combatBounds, combatCopyPath, formatCombatResults, judgeCombats, makeCombatTestCopy, placeCombats, readCombatBank, readCombatManifest } from "../../capture/combat-tests.js";
import { ADDITIVE, DESTRUCTIVE, READ_ONLY, toolGroup } from "./tool-group.js";

const LineChangeSchema = z.object({ line: z.string(), kept: z.string(), script: z.string() });

/** What convert_screenplay found converting a Kept-terrain Mission's own conversation (map/convert-mission-screenplay.ts). */
const ConvertedMissionScreenplaySchema = z.object({
  conversation: z.string(),
  lines: z.number(),
  keptLines: z.number(),
  keepingSounds: z.number(),
  changed: z.array(LineChangeSchema),
  added: z.array(z.string()),
  dropped: z.array(z.object({ line: z.string(), cutscenes: z.array(z.string()) })),
  speakers: z.array(LineChangeSchema),
  unrecorded: z.array(z.string()),
  relinks: z.array(z.object({ file: z.string(), line: z.string(), from: z.string(), to: z.string() })),
  removes: z.object({ sounds: z.array(z.string()), strings: z.array(z.string()), keptForTriggers: z.array(z.string()) }),
  differences: z.array(z.object({ item: z.string(), detail: z.string() })),
  accepted: z.number(),
  unaccepted: z.number(),
});

/** A mod's conversion (mods/convert-screenplay.ts), as convert_screenplay returns it. */
const ConvertedModScreenplaySchema = z.object({
  index: z.number(),
  ref: z.string().optional(),
  source: z.string(),
  lines: z.number(),
  importedSounds: z.number(),
  name: z.string().optional(),
  textDifferences: z.array(z.object({ item: z.string(), kept: z.string(), script: z.string() })),
  entryDifference: z.string().optional(),
  renumbered: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
  references: z.array(z.object({ file: z.string(), count: z.number() })).optional(),
});

/** convert_screenplay's structured output: a mod's conversion whole, or a Mission's alone under mission. */
const ConvertScreenplayOutputSchema = ConvertedModScreenplaySchema.partial()
  .extend({ mission: ConvertedMissionScreenplaySchema.optional() })
  .superRefine((value, context) => {
    const { mission, ...mod } = value;
    if (mission) {
      const fields = Object.keys(mod);
      if (fields.length) context.addIssue({ code: "custom", message: `A Mission's conversion is under mission alone, but the result has ${fields.join(", ")} too` });
      return;
    }
    for (const issue of ConvertedModScreenplaySchema.safeParse(mod).error?.issues ?? []) context.addIssue({ code: "custom", path: issue.path, message: issue.message });
  });

/** compile_map's and test_mission's answers to a compile that stopped on the author's Editor changes (editor-changes.ts). */
const DECISION_INPUTS = {
  keep: z.array(z.string().min(1)).optional().describe("Entries the compile listed as changed in the Editor to keep as the Editor left them (object:<id>, trigger:<id> …): each leaves the compile record, as Kept Content the Blueprint no longer writes"),
  discard: z.array(z.string().min(1)).optional().describe("Entries the compile listed as changed in the Editor to discard: overwritten with what the Blueprint says"),
  keepAll: z.boolean().optional().describe("Keep every change the compile lists (an entry in discard still goes)"),
  discardAll: z.boolean().optional().describe("Discard every change the compile lists (an entry in keep still stays)"),
};

/** A combat test's places that can't be used, as a refusal's reason. */
const placingProblems = (problems: readonly string[]): string => `a combat test can't be placed:\n${problems.map((problem) => `  ${problem}`).join("\n")}`;

/** The tools registerCompileTools can register, the compile group. */
export const COMPILE_TOOLS = ["compile_map", "import_map", "import_mod", "compile_mod", "convert_sound_set", "convert_entries", "convert_files", "convert_assets", "convert_library", "convert_triggers", "convert_screenplay", "propose_removals", "kept_report", "compile_melee_map", "test_mission", "build_test_map", "combat_results", "bank_changes", "save_bank_fixture"] as const;

export function registerCompileTools(server: McpServer, ctx: CallContext): void {
  const tool = toolGroup(server, COMPILE_TOOLS);
  tool(
    "compile_map",
    {
      title: "Compile a Mission",
      annotations: DESTRUCTIVE,
      description:
        "Compiles a Mission's Blueprint into a Map Package the Galaxy Editor opens, with its terrain, objects, regions and triggers. By default it compiles in place, into the Mission's committed package beside its Blueprint: the compile record there (compile-record.json) lists what the last compile wrote, which is replaced, and everything else in the package (Kept Content, such as the author's own doodads, units, regions and strings) is left byte for byte. Kept triggers stay beside the compiled ones, their XML and Galaxy as the Editor wrote them. When the author has changed Compiled Content in the Editor since the last compile, the compile stops, writing nothing, and lists each change by entry (object:<id>, region:<id>, trigger:<id>, string:<file>:<key>, file:<path>): run sync first for what it brings back (moved Anchors, redrawn regions), and for the rest ask the author whether to keep each one (it stays as the Editor left it and leaves the record, as Kept Content the Blueprint no longer writes) or discard it (overwritten), then compile again with keep, discard, keepAll or discardAll. Any other outputDir is written whole from the Blueprint, without Kept Content, and is refused for a Mission with Kept terrain or Kept References; with copy, outputDir instead gets a fresh copy of the committed package, compiled into as in place, Kept Content and all, while the committed package and its record stay as they were: for versions to compare side by side, such as a Still Review's. A Screenplay line with no voice file (<sound id>.ogg or .wav in the Screenplay's audioDir) gets a placeholder at its final path: spoken when the machine's Host Adapter can speak, silent otherwise. Voice files go into the package as .ogg, a .wav encoded with ffmpeg, unless screenplay.script.voiceFormat is wav. Returns where it wrote the package and any warnings for the author. Refuses, writing nothing, while the Editor has the package open (when the machine's Host Adapter can tell): ask the author to close the map in the Editor without saving, then compile again. With refresh, an open map is instead closed from the Editor's File menu (never saved, and refused while the Editor's title shows unsaved changes), the package is compiled, and the same map is opened again. On macOS that close needs the Editor in front, so it refuses there while the author is in another app; on Windows the menu command is posted to the Editor with no focus needed.",
      inputSchema: {
        mission: MissionSchema,
        outputDir: z
          .string()
          .min(1)
          .optional()
          .describe(
            "Where to write the Map Package: a folder inside the Workspace, relative to its root, written whole (or, with copy, a copy of the committed package). By default the Mission's committed package, <mission folder>/<Name>.SC2Map, compiled in place",
          ),
        copy: z
          .boolean()
          .optional()
          .describe(
            "Compile into a copy of the Mission's committed package at outputDir (a .SC2Map folder under the Mission's git-ignored output folder, such as <mission folder>/output/<round>/<Name>-<label>.SC2Map) instead of writing it whole: the committed package and its compile record are copied there, the copy's record as <Name>-<label>.compile-record.json beside it, and the compile merges into the copy as it would in place, so Kept Content and Kept terrain stay and the Editor-changes stop applies, while the committed package and its record are left byte for byte. An earlier copy of the same Mission at outputDir is replaced with a fresh one (kept as it was if the compile stops); a folder holding anything else is refused",
          ),
        refresh: z.boolean().optional().describe("Close the map in the Editor first when the author has it open and its document has no unsaved changes, compile, then open it again, instead of refusing"),
        ...DECISION_INPUTS,
      },
      outputSchema: { outputDir: z.string(), warnings: z.array(z.string()) },
    },
    async ({ mission, outputDir, copy, refresh, ...choices }) => {
      if (copy && !outputDir) return ctx.fail("copy needs an outputDir, the folder to copy the Mission's committed Map Package to and compile into, such as missions/<mission>/output/1/<Name>-<label>.SC2Map");
      const workspace = await ctx.workspace();
      const blueprintPath = await missionBlueprintPath(workspace, mission);
      const target = outputDir ? await insideWorkspace(workspace.root, outputDir) : await missionMapPackage(blueprintPath);
      // compileMission holds the package's lock, which queues this call behind any other writer, and makes the Editor checks inside it.
      let compiled;
      try {
        compiled = await compileMission(workspace, blueprintPath, target, { host: ctx.host, decisions: editorDecisions(choices), ...(copy ? { copy } : {}), ...(refresh ? { refresh } : {}) });
      } catch (error) {
        if (error instanceof EditorOpenError) return ctx.fail(editorOpenText(error, "compile_map"));
        throw error;
      }
      const { blueprint, warnings, placeholders, reopened } = compiled;
      const voices = describePlaceholders(placeholders);
      const lines = [
        `Compiled ${blueprint.title} to ${target}`,
        ...(reopened ? [reopened] : []),
        ...(voices ? [voices] : []),
        ...warnings.map((warning) => `Warning: ${warning}`),
        await stageHint(blueprintPath),
      ];
      return ctx.reply(lines.join("\n"), { outputDir: target, warnings });
    },
  );

  tool(
    "import_map",
    {
      title: "Import a map",
      annotations: ADDITIVE,
      description:
        "Makes a Mission from a Map Package built outside the Workspace (Import, ADR-0010). Copies the package byte for byte to <missions>/<mission>/<Name>.SC2Map, never writing to the source; a packed .SC2Map (an MPQ archive file, as most shared maps are) is unpacked there, each file byte for byte, and checked by name and size against the archive's list, while an encrypted or protected archive, one without a (listfile) or one compressed other than with zlib or bzip2 is refused. It also writes a minimal Blueprint read from it (id, title, Campaign, setting, map size, tileset, dependencies, and the Screenplay reference when the Campaign's Screenplay Source knows the package's conversation, which is then pulled) and an empty compile record: everything in the package starts as Kept Content. The Blueprint has no Zones or Beats, so the layout checks skip and a compile leaves the terrain, map info and triggers as they are. The Editor's default map name is replaced with the title.",
      inputSchema: {
        source: z.string().min(1).describe("The .SC2Map to import, packed (a file) or unpacked (a folder): absolute, or relative to the Workspace root. Only read"),
        mission: z.string().min(1).describe("The new Mission's id, which is also its folder name: lowercase letters, numbers, hyphens and underscores"),
        title: z.string().min(1).optional().describe("The Mission's title; by default the map's own name, or its file name while that is the Editor's default"),
        setting: z.string().min(1).optional().describe("One line on where the Mission is set; by default where it was imported from"),
      },
      outputSchema: { blueprint: z.string(), mapPackage: z.string() },
    },
    async ({ source, mission, title, setting }) => {
      const workspace = await ctx.workspace();
      const imported = await importMap(workspace, path.resolve(workspace.root, source), mission, { ...(title ? { title } : {}), ...(setting ? { setting } : {}) });
      const relative = (file: string) => path.relative(workspace.root, file).split(path.sep).join("/");
      return ctx.reply([...imported.notes, `Wrote ${relative(imported.blueprintPath)} and its empty compile record`].join("\n"), { blueprint: relative(imported.blueprintPath), mapPackage: relative(imported.mapPackage) });
    },
  );

  tool(
    "import_mod",
    {
      title: "Import a mod",
      annotations: ADDITIVE,
      description:
        "Makes a Workspace mod from a mod built outside the Workspace (Import, ADR-0011). Copies the .SC2Mod byte for byte to mods/<mod>/<Name>.SC2Mod, keeping its name, never writing to the source; a packed one (an MPQ archive file) is unpacked there, each file byte for byte, and checked by name and size against the archive's list, while an encrypted or protected archive, one without a (listfile) or one compressed other than with zlib or bzip2 is refused. It writes a minimal Mod Blueprint (id, kind and the dependencies its DocumentInfo lists) and an empty compile record: everything in the package starts as Kept Content, and the first compile changes nothing. The Workspace config's mods names it. The kind is campaign (a Campaign Mod: game data, triggers, cutscenes, UI) when the package has game data or triggers, else asset (an Asset Mod: art and audio files only), unless given. An Asset Mod's binaries (models, textures, audio, fonts) are tracked by Git LFS: the Workspace's .gitattributes gains the patterns it lacks.",
      inputSchema: {
        source: z.string().min(1).describe("The .SC2Mod to import, packed (a file) or unpacked (a folder): absolute, or relative to the Workspace root. Only read"),
        mod: z.string().min(1).describe("The new mod's id, which is also its folder name in mods/: lowercase letters, numbers, hyphens and underscores"),
        kind: z.enum(MOD_KINDS).optional().describe("campaign or asset; by default read from the package"),
      },
      outputSchema: { blueprint: z.string(), modPackage: z.string(), kind: z.enum(MOD_KINDS) },
    },
    async ({ source, mod, kind }) => {
      const workspace = await ctx.workspace();
      const imported = await importMod(workspace, path.resolve(workspace.root, source), mod, kind ? { kind } : {});
      const relative = (file: string) => path.relative(workspace.root, file).split(path.sep).join("/");
      return ctx.reply([...imported.notes, `Wrote ${relative(imported.blueprintPath)} and its empty compile record`].join("\n"), { blueprint: relative(imported.blueprintPath), modPackage: relative(imported.modPackage), kind: imported.kind });
    },
  );

  tool(
    "compile_mod",
    {
      title: "Compile a mod",
      annotations: DESTRUCTIVE,
      description:
        "Compiles a Workspace mod's Mod Blueprint into its committed mod package in place (ADR-0011, under ADR-0010's compile record). Its writers replace only what compile-record.json lists and leave every Kept byte as the Editor wrote it: catalog entries by entry in their GameData files (gameData raw, and entries: generic typed entries, each checked against the game's data schema first, every problem listed by entry, as convert_entries writes them), string keys (strings: the Blueprint's raw strings, each generic entry's and character's own strings, and DocInfo/Name, DescShort and DescLong from the Blueprint's name and description), the library's functions from its interface (library: each function's FunctionDef spliced into Triggers, its strings, and a GUI function's Galaxy written into Lib<id>.galaxy as the Editor generates it, as convert_library writes them; an interface change that would renumber an id the package has fails the compile), the Campaign Mod's Screenplays (screenplays: each interlude or set of hub chats, from its pulled copy in the mod's folder, compiled into the CConversation it names, each scene a group and each line a conversation line with the naming template's line id, its imported Sound kept, its speaker's character from the Blueprint's characters, and its text and scene titles into ConversationStrings, as convert_screenplay declares them), the library's triggers and globals spliced into Triggers (triggers), files written whole (files: scripts, cutscenes, UI, plain files), a Campaign Mod's Set cutscenes (setCutscenes: each Set written back as the cutscene it names, with no shots, so its room opens in the Cutscene Editor; an Editor change to one comes back through sync_mod), a Campaign Mod's sound sets (soundSets: a CSound in SoundData for each line of a conversation, on a dialogue parent in the template form or with its AssetArray in full, a line in a form of its own if it has one, playing the voice file its Asset Mod declares for the line's Sound, as convert_sound_set writes them), and an Asset Mod's files from their Asset Sources (assets: a Workspace file checked against its SHA-256, a community asset fetched once to the machine's cache and checked against its SHA-256, a generated placeholder, or one derived from another by a named step such as wav-to-ogg; voices: a voice file per line of a Campaign Mod conversation, its recording if it has one (a recording whose file this machine doesn't have leaves the package's voice file as it is, with a warning), else a placeholder spoken in its character's voice; a community asset or placeholder is git-ignored by the mod folder's .gitignore, which the compile writes); once the Blueprint owns anything it also generates DocumentInfo (its dependencies, and preloads derived from the model, sound and texture files its entries name) and DocumentHeader with its dependencies, the ComponentList and the .version stamps. A part written over a Kept one is converted under the Equivalence Check: compared with the original as the Editor reads it (ordering, whitespace, attribute order and number formatting ignored), and any difference the Blueprint's acceptedDifferences doesn't name, with a reason, fails the compile, writing nothing, and lists each. Each of the Blueprint's removals (Accepted Removals: a Kept string:<strings file>:<key>, line:<strings file>:<text> for a line with no key, or file:<path>, with its reason) is removed from the package, and the check expects it gone: a whole strings file is compared with its original less them, and a part that writes one back fails. When the author has changed Compiled Content in the Editor since the last compile, the compile stops, writing nothing, and lists each change by entry (catalog-entry:<file>:<Class>:<id>, string:<file>:<key>, trigger:<id>, function:<id>, file:<path>): ask the author whether to keep each one (it stays as the Editor left it and leaves the record, as Kept Content) or discard it (overwritten), then compile again with keep, discard, keepAll or discardAll. Returns what it converted, any warnings, the voice files that are placeholders (each line's, and why it has no recording), and the mod's Kept report by component.",
      inputSchema: {
        mod: z.string().min(1).describe("The mod's id, as the Workspace config's mods names it (its folder in mods/)"),
        ...DECISION_INPUTS,
      },
      outputSchema: {
        modPackage: z.string(),
        conversions: z.array(z.object({ item: z.string(), accepted: z.string().optional() })),
        removed: z.array(z.object({ item: z.string(), reason: z.string() })),
        warnings: z.array(z.string()),
        placeholders: z.array(z.object({ path: z.string(), line: z.string(), speaker: z.string(), reason: z.string() })),
        kept: z.object({ total: z.number(), components: z.array(z.object({ component: z.enum(KEPT_COMPONENTS), count: z.number() })), notConvertibleYet: z.number(), leftToEditor: z.number() }),
      },
    },
    async ({ mod, ...choices }) => {
      const workspace = await ctx.workspace();
      const { blueprintPath } = await readWorkspaceMod(workspace, mod);
      const compiled = await oneAtATime(await realPathOf(path.dirname(blueprintPath)), () => compileMod(blueprintPath, { decisions: editorDecisions(choices), workspace, host: ctx.host }));
      const report = await keptReport(blueprintPath);
      const relative = (file: string) => path.relative(workspace.root, file).split(path.sep).join("/");
      return {
        content: [
          {
            type: "text",
            text: [
              `Mod compiled in ${relative(compiled.modPackage)}`,
              ...compiled.conversions.map((conversion) => `Converted ${conversion.item}${conversion.accepted ? ` (Accepted Difference: ${conversion.accepted})` : ""}`),
              ...compiled.removed.map((removal) => `Removed ${removal.item} (Accepted Removal: ${removal.reason})`),
              ...compiled.warnings.map((warning) => `Warning: ${warning}`),
              ...compiled.placeholders.map(formatPlaceholder),
              formatKeptReport(report),
            ].join("\n"),
          },
        ],
        structuredContent: {
          modPackage: relative(compiled.modPackage),
          conversions: compiled.conversions.map((conversion) => ({ ...conversion })),
          removed: compiled.removed.map((removal) => ({ ...removal })),
          warnings: [...compiled.warnings],
          placeholders: compiled.placeholders.map((placeholder) => ({ ...placeholder })),
          kept: { total: report.total, components: report.components.map(({ component, count }) => ({ component, count })), notConvertibleYet: report.notConvertibleYet.count, leftToEditor: report.leftToEditor.count },
        },
      };
    },
  );

  tool(
    "convert_sound_set",
    {
      title: "Convert a conversation's CSounds and voice files to its sound set and voices",
      annotations: DESTRUCTIVE,
      description:
        "Writes the sound set of one of a Workspace Campaign Mod's Screenplay conversations into its Mod Blueprint's soundSets, and the conversation's voices into the Blueprint of the Asset Mod it depends on that holds the voice files (ADR-0011), from each line's Kept CSound and voice file. A CSound with a Template is written in the template form (on its parent, whose AssetArrayTemplate File gives the file), one with its AssetArray in full in the AssetArray form; the most common form is the set's, and a line in another has its own (lines). Each line's voice file becomes its recording: the Asset Mod's own assets declaration of the file, moved into voices, else the package's file copied to voices/<Sound>.<format> in the Asset Mod's folder with its SHA-256. A voice file that is a Git LFS pointer is recorded by the SHA-256 it points to, so compile_mod holds the package's file until the recording is pulled and never writes over a voice without it. A line with no voice file gets a placeholder until it's recorded. A line CSound convert_entries wrote as a Generic Entry moves into the sound set. Each line CSound's name (Sound/Name/<id> in ObjectStrings) is the sound set's, which writes its id: it leaves the Blueprint's raw strings and a moved CSound's strings, and a Kept name that isn't the id is listed as a difference. A CSound no sound set can write refuses the conversation, naming each, and nothing is written. What the compile will find different from the Kept CSounds (such as a renumbered line's Line) is listed, to name in acceptedDifferences. Nothing in either package changes: compile_mod on the Asset Mod, then on the Campaign Mod, writes them over their Kept originals under the Equivalence Check.",
      inputSchema: {
        mod: z.string().min(1).describe("The Campaign Mod's id, as the Workspace config's mods names it (its folder in mods/)"),
        conversation: z.string().min(1).describe("The conversation, one of its Screenplays compiles, such as HubConversation-Medic"),
      },
      outputSchema: {
        conversation: z.string(),
        assetMod: z.string(),
        recorded: z.array(z.string()),
        placeholders: z.array(z.object({ lineId: z.string(), sound: z.string() })),
        differences: z.array(z.string()),
        strings: z.array(z.string()),
        movedEntries: z.array(z.string()),
        movedAssets: z.array(z.string()),
      },
    },
    async ({ mod, conversation }) => {
      const workspace = await ctx.workspace();
      const { blueprintPath } = await readWorkspaceMod(workspace, mod);
      // It writes the Asset Mod's Blueprint and folder too: each Asset Mod's lock is held as well, in one order.
      const assetDirs: string[] = [];
      for (const id of workspace.mods) {
        const found = await readWorkspaceMod(workspace, id).catch(() => undefined);
        if (found?.kind === "asset") assetDirs.push(await realPathOf(path.dirname(found.blueprintPath)));
      }
      const locked = [await realPathOf(path.dirname(blueprintPath)), ...assetDirs.sort()].reduceRight<() => Promise<ConvertedSoundSet>>((task, key) => () => oneAtATime(key, task), () => convertSoundSet(blueprintPath, { conversation, workspace }));
      const converted = await locked();
      return ctx.reply(`${formatConvertedSoundSet(converted)}\nCompile the Asset Mod, then the Campaign Mod (compile_mod), to write them over their Kept originals, under the Equivalence Check.`, {
          ...converted,
          recorded: [...converted.recorded],
          placeholders: converted.placeholders.map((item) => ({ ...item })),
          differences: [...converted.differences],
          movedEntries: [...converted.movedEntries],
          movedAssets: [...converted.movedAssets],
        });
    },
  );

  tool(
    "convert_entries",
    {
      title: "Convert a mod's catalog entries",
      annotations: DESTRUCTIVE,
      description:
        "Writes Kept entries of one GameData file of a Workspace mod into its Mod Blueprint as generic typed catalog entries (ADR-0011): each { catalog, class, id, parent, fields }, keeping its imported id, in entries/<file name>.json in the mod's folder, which the Blueprint's entries lists. Fields are written as Blizzard's catalogs write them: a field given as a number or string is its value attribute; an object is a structure whose numbers and strings are its attributes and whose objects and arrays are its own fields; an array is the field once per item. A comment inside an entry is kept where it stands: a $comment key among a structure's fields ($comment2 … for more), or an item holding only $comment among an array's. A class's default is the one entry with no id, and gives attributes { default: \"1\" }. Each entry takes the localized strings keyed to it with it, by strings file, from the package's Kept strings or the Blueprint's raw strings (which they leave): those its catalog's convention names for its id (<Catalog>/<Field>/<id>, such as Unit/Name/<id>, Button/Tooltip/<id>, Button/Hotkey/<id>, */EditorPrefix/<id>) and those its fields name (UserData text, a ConversationState's names) unless the convention gives them to another entry of the mod; so does each entry of the file the Blueprint already writes, a generic one or a declared character's CCharacter, so running it again gives earlier conversions their strings. An entry stays Kept, with the reason, when its class isn't in the game's data schema, it doesn't fit the schema (an unknown field, a wrong kind of value), its generic form wouldn't read back the same (a comment included) or the file has its key twice. Nothing in the package changes: compile_mod then writes the entries over their Kept originals under the Equivalence Check, moving them from Kept to Compiled.",
      inputSchema: {
        mod: z.string().min(1).describe("The mod's id, as the Workspace config's mods names it (its folder in mods/)"),
        file: z.string().min(1).describe("The GameData file, as a path in the mod package: Base.SC2Data/GameData/WaterData.xml"),
        entries: z.array(z.string().min(1)).optional().describe("The entries to convert, by <Class>:<id> (CWater:MyWater), or the class alone for a class default; every Kept entry of the file when not given"),
      },
      outputSchema: {
        source: z.string(),
        converted: z.array(z.string()),
        refused: z.array(z.object({ key: z.string(), reason: z.string() })),
        strings: z.array(z.string()),
      },
    },
    async ({ mod, file, entries }) => {
      const workspace = await ctx.workspace();
      const { blueprintPath } = await readWorkspaceMod(workspace, mod);
      const converted = await oneAtATime(await realPathOf(path.dirname(blueprintPath)), () => convertEntries(blueprintPath, { file, workspace, ...(entries ? { keys: entries } : {}) }));
      return ctx.reply(`${formatConvertedEntries(converted)}\nCompile the mod (compile_mod) to write them over their Kept originals, under the Equivalence Check.`, { source: converted.source, converted: [...converted.converted], refused: converted.refused.map((item) => ({ ...item })), strings: [...converted.strings] });
    },
  );

  tool(
    "convert_files",
    {
      title: "Convert a mod's whole files",
      annotations: DESTRUCTIVE,
      description:
        "Writes Kept whole files of a Workspace mod into its Mod Blueprint's files (ADR-0011): each copied into the mod's folder at its path in the package less Base.SC2Data/ (scripts/… for Base.SC2Data/scripts/…), which the Blueprint then owns. Without paths it takes every Kept Galaxy script, UI layout (.SC2Layout) and font style (.SC2Style). A file the Blueprint already writes (in files, as its library's Galaxy or as an Asset Source) stays as it is; a package file the compile generates, a GameData catalog, a strings file and Triggers are refused, since they're owned by their parts. Each file takes the strings it names as @<key> (a UI layout's <Text val=\"@UI/…\"/>) into its strings, by the strings file the package has each in, from the Kept strings or the Blueprint's raw strings, which it leaves; a file the Blueprint already writes takes those it didn't then, and one removals names stays removed. Nothing in the package changes: compile_mod then writes them over their Kept originals under the Equivalence Check.",
      inputSchema: {
        mod: z.string().min(1).describe("The mod's id, as the Workspace config's mods names it (its folder in mods/)"),
        paths: z.array(z.string().min(1)).optional().describe("The files to convert, by path in the package (Base.SC2Data/UI/Layout/Main.SC2Layout); every Kept Galaxy, layout and style file when not given"),
      },
      outputSchema: { converted: z.array(z.string()), refused: z.array(z.object({ path: z.string(), reason: z.string() })), strings: z.array(z.string()) },
    },
    async ({ mod, paths }) => {
      const workspace = await ctx.workspace();
      const { blueprintPath } = await readWorkspaceMod(workspace, mod);
      const converted = await oneAtATime(await realPathOf(path.dirname(blueprintPath)), () => convertFiles(blueprintPath, paths ? { paths } : {}));
      return ctx.reply(`${formatConvertedFiles(converted)}\nCompile the mod (compile_mod) to write them over their Kept originals, under the Equivalence Check.`, { converted: [...converted.converted], refused: converted.refused.map((item) => ({ ...item })), strings: [...converted.strings] });
    },
  );

  tool(
    "convert_assets",
    {
      title: "Convert an Asset Mod's files",
      annotations: DESTRUCTIVE,
      description:
        "Declares a Workspace Asset Mod's Kept art and audio files (those in its .SC2Assets folders) as Workspace-file Asset Sources in bulk (ADR-0011): each copied into the mod's folder as assets/<path in the package>, one Git LFS object with the package's copy, and listed in the Blueprint's assets with its SHA-256. A file that's a Git LFS pointer this machine hasn't pulled stays Kept. Lists the Workspace files with no recorded origin whose names suggest another (Heroes of the Storm's storm_ prefix, and the suspects globs given): ask the author where each came from, then record it with origins, each { match: <glob>, origin } on every Workspace file it matches, converted now or before. An origin is a port ({ kind: port, of: <game>, owner: <rights holder>, by: <who ported it> }) or a community asset kept in the Workspace ({ kind: community, credit, site?, url? }); it's provenance only, the file still compiles from the Workspace. A glob without a slash matches a file's name; * is any run of a name, ** any run of folders. Nothing in the package changes: compile_mod then writes the files over their Kept originals under the Equivalence Check.",
      inputSchema: {
        mod: z.string().min(1).describe("The Asset Mod's id, as the Workspace config's mods names it (its folder in mods/)"),
        paths: z.array(z.string().min(1)).optional().describe("The files to convert, by path in the package; every Kept file of its .SC2Assets folders when not given"),
        suspects: z.array(z.string().min(1)).optional().describe("More globs whose files the author should check the provenance of (NanaKey_*)"),
        origins: z.array(z.object({ match: z.string().min(1), origin: OriginSchema })).optional().describe("Origins the author gave, each recorded on every Workspace file its glob matches"),
      },
      outputSchema: {
        converted: z.array(z.string()),
        refused: z.array(z.object({ path: z.string(), reason: z.string() })),
        origins: z.array(z.object({ path: z.string(), origin: OriginSchema })),
        suspects: z.array(z.object({ path: z.string(), why: z.string() })),
      },
    },
    async ({ mod, paths, suspects, origins }) => {
      const workspace = await ctx.workspace();
      const { blueprintPath } = await readWorkspaceMod(workspace, mod);
      const converted = await oneAtATime(await realPathOf(path.dirname(blueprintPath)), () =>
        convertAssets(blueprintPath, { ...(paths ? { paths } : {}), ...(suspects ? { suspects } : {}), ...(origins ? { origins } : {}) }),
      );
      return ctx.reply(`${formatConvertedAssets(converted)}\nCompile the mod (compile_mod) to write them over their Kept originals, under the Equivalence Check.`, {
          converted: [...converted.converted],
          refused: converted.refused.map((item) => ({ ...item })),
          origins: converted.origins.map((item) => ({ ...item })),
          suspects: converted.suspects.map((item) => ({ ...item })),
        });
    },
  );

  tool(
    "convert_library",
    {
      title: "Convert a mod's library functions",
      annotations: DESTRUCTIVE,
      description:
        "Writes Kept functions of a Workspace Campaign Mod's GUI trigger library into its Mod Blueprint's library interface (ADR-0011), keeping their imported ids: each function's name, kind, parameters with their types and defaults, grammar and hint. A GUI function's body goes in library/<identifier>.json, typed calls stored as data; a native one's body is the script file in the package that defines it, copied into the mod's folder (scripts/… for Base.SC2Data/scripts/…), which the Blueprint then owns. It writes the library's other items into the interface too: its categories (trigger folders) with what each files, in order, preset types and their values, structures and their members, comments and custom script, with their names, and the Root's order the first time one converts; a category may file a Kept item, such as a trigger convert_triggers hasn't converted. A function or item stays Kept, with the reason, when its XML holds a form the conversion doesn't write yet, its Galaxy can't be written as the Editor would (a call to a function the game's libraries don't define, a template macro it doesn't know, a function that runs in its own thread), or no one script file defines a native one. Nothing in the package changes: compile_mod then writes the functions, their strings and their Galaxy over the Kept originals under the Equivalence Check.",
      inputSchema: {
        mod: z.string().min(1).describe("The mod's id, as the Workspace config's mods names it (its folder in mods/)"),
        functions: z.array(z.string().min(1)).optional().describe("The functions and other items to convert, by name (Send Transmission (Custom), Cutscene Tools) or element id (B8B27D5C); every Kept one it can convert when not given"),
      },
      outputSchema: {
        converted: z.array(z.string()),
        refused: z.array(z.object({ function: z.string(), reason: z.string() })),
        items: z.array(z.string()),
        refusedItems: z.array(z.object({ item: z.string(), reason: z.string() })),
      },
    },
    async ({ mod, functions }) => {
      const workspace = await ctx.workspace();
      const { blueprintPath } = await readWorkspaceMod(workspace, mod);
      const converted = await oneAtATime(await realPathOf(path.dirname(blueprintPath)), () => convertLibrary(blueprintPath, functions ? { functions } : {}));
      return ctx.reply(`${formatConvertedLibrary(converted)}\nCompile the mod (compile_mod) to write them over their Kept originals, under the Equivalence Check.`, { converted: [...converted.converted], refused: converted.refused.map((item) => ({ ...item })), items: [...converted.items], refusedItems: converted.refusedItems.map((item) => ({ ...item })) });
    },
  );

  tool(
    "convert_triggers",
    {
      title: "Convert Kept triggers into a Blueprint",
      annotations: DESTRUCTIVE,
      description:
        "Writes Kept triggers and globals of a Workspace Campaign Mod's GUI trigger library into its Mod Blueprint's triggers (ADR-0011), keeping their element ids: each item's elements go into the Blueprint's triggers source (library/triggers.xml unless the Blueprint names another), as the Editor wrote them, and its name and a trigger's local variables' names into triggers.names, and each text parameter's value (Param/Value/lib_<library>_<id>) into triggers.strings, by the strings file the package has it in, from the Kept strings or the Blueprint's raw strings, which it leaves; triggers converted earlier take the values they didn't then, and a value removals names stays removed. A category of the library interface (convert_library) that files one keeps filing it. Nothing in the package changes: compile_mod then writes them and their names over the Kept originals under the Equivalence Check. The compile doesn't write their Galaxy: it leaves the Editor's. Given a Mission instead of a mod, it reads chosen Kept triggers, functions, globals, comments, Trigger Folders, preset types, records and custom script of the Mission's Map Package into its Blueprint's own trigger elements (ADR-0026): a global into the Blueprint's triggerVariables, a folder into its triggerFolders (filing what it did, Kept or converted), every other one into a file of its own in triggers/ (triggers/<name>.json, listed in the Blueprint's triggers), a GUI Body keeping the element's Ids, its name and its local variables', a trigger's flags, events, conditions and actions, a function's kind, flags, return type, parameters and actions, a preset type's values, a record's members, custom script as data, and its text values' words in strings. A trigger stays where the package files it: a Kept folder keeps filing it, and the compile writes it in place of the Kept one. One converts only when it reads back as it is, its XML and Galaxy come out as the Editor's, and everything it names is in reach (a library the map loads, a Kept element, the Blueprint's); else it stays Kept, with why, in the Editor's terms. Kept References and holds that name it keep working, by its Id and Galaxy name. Nothing in the package changes: compile_map, in place, then writes each over its Kept original under the Equivalence Check. The result is under mission in the structured output.",
      inputSchema: {
        mod: z.string().min(1).optional().describe("The mod's id, as the Workspace config's mods names it (its folder in mods/); give this or mission"),
        mission: MissionSchema.optional().describe("A Mission whose Map Package's Kept triggers are converted into its Blueprint, its folder name in the Workspace's missions folder; give this or mod"),
        items: z.array(z.string().min(1)).optional().describe("The triggers (and, for a mod, globals; for a Mission, functions, globals, comments, folders, preset types, records and custom script, a comment by its element id) to convert, by name or element id; every Kept one that can convert when not given"),
      },
      outputSchema: {
        converted: z.array(z.string()).optional(),
        refused: z.array(z.object({ item: z.string(), reason: z.string() })).optional(),
        strings: z.array(z.string()).optional(),
        mission: z
          .object({
            converted: z.array(z.object({ kind: z.enum(["trigger", "function", "global", "comment", "folder", "preset", "record", "custom-script"]), name: z.string(), id: z.string(), file: z.string() })),
            refused: z.array(z.object({ kind: z.enum(["trigger", "function", "global", "comment", "folder", "preset", "record", "custom-script"]), element: z.string(), reason: z.string() })),
          })
          .optional(),
      },
    },
    async ({ mod, mission, items }) => {
      if (mission !== undefined && mod === undefined) {
        const workspace = await ctx.workspace();
        const blueprintPath = await missionBlueprintPath(workspace, mission);
        const mapPackage = await missionMapPackage(blueprintPath);
        // It writes the Blueprint and reads the package: one at a time with the compile and with Blueprint edits.
        const converted = await readingMapToEdit(mapPackage, blueprintPath, () => convertMissionTriggers(workspace, blueprintPath, items ? { triggers: items } : {}));
        return ctx.reply(`${formatConvertedMissionTriggers(converted)}\nCompile the Mission in place (compile_map) to write them over their Kept originals, under the Equivalence Check.`, {
          mission: { converted: converted.converted.map((item) => ({ ...item })), refused: converted.refused.map((item) => ({ ...item })) },
        });
      }
      if (mod === undefined || mission !== undefined) throw new Error(`Give a mod or a mission whose Kept triggers to convert${mod === undefined ? "" : ", not both"}`);
      const workspace = await ctx.workspace();
      const { blueprintPath } = await readWorkspaceMod(workspace, mod);
      const converted = await oneAtATime(await realPathOf(path.dirname(blueprintPath)), () => convertTriggers(blueprintPath, items ? { items } : {}));
      return ctx.reply(`${formatConvertedTriggers(converted)}\nCompile the mod (compile_mod) to write them over their Kept originals, under the Equivalence Check.`, { converted: [...converted.converted], refused: converted.refused.map((item) => ({ ...item })), strings: [...converted.strings] });
    },
  );

  tool(
    "convert_screenplay",
    {
      title: "Convert a Kept Conversation to its Screenplay",
      annotations: DESTRUCTIVE,
      description:
        "Declares the Screenplay a Kept CConversation of a Workspace Campaign Mod comes from (an interlude or a set of hub chats) in its Mod Blueprint's screenplays (ADR-0011): it asks the Screenplay Source which Screenplay that is (or takes ref), pulls it into screenplays/<conversation>.md in the mod's folder, and keeps the imported ids. The Conversation's name (Conversation/Name/<conversation> in ObjectStrings), from the Blueprint's raw strings or the Kept ones, is recorded as the declaration's name, which the compile writes; it leaves the raw strings, and one that removals names refuses the conversion. The naming template names each line, and those must be the Conversation's line ids line for line, or it is refused, naming each line on either side; each line keeps the Sound it was imported with. A wordless scene (directions, no lines) is an empty group, and a group keeps the stale name the Editor gave it (importedGroupNames). The Conversation must then compile as the Editor has it, so what can still differ is the lines' text: each string whose Screenplay text differs from the Kept one is listed (trailing space aside, which the check ignores), to name in the Mod Blueprint's acceptedDifferences or change at the Source. Only on the author's decision: accept (the reason) lets the Conversation's groups or ids differ, recorded as its Accepted Difference, while each line must still compile as the Editor's under its Kept id; and renumber, with accept, pairs the lines of a Screenplay the author renumbered at the Source with the Conversation's in order (one for one, same speakers), keeps their Sounds under the new ids, accepts the strings the new ids collide with, and makes the mod package's Kept references follow (convline values in Triggers and Galaxy, line ids in cutscenes), listing each file. Otherwise nothing in the package changes: compile_mod then writes the Conversation and its strings over their Kept originals under the Equivalence Check. Given a Kept-terrain Mission instead of a mod (and no conversation, ref, source or renumber), it converts the Map Package's own conversation, the one the Blueprint's screenplay.script.conversationId names, to the Mission's Screenplay, pulled from the Source: it records in screenplay.script.conversion what each line keeps (a line whose words are unchanged keeps its imported Sound and recording; a changed or added line gets the naming template's Sound and a placeholder voice; a dropped line is left out), and lists every difference: changed, added and dropped lines, speaker changes, the Kept cutscene elements the compile relinks, the Sounds (with their recordings) and strings the first compile removes as nothing plays them (a Sound a Kept trigger names stays, listed apart), and each part the first compile writes other than as the Editor has it, which the Equivalence Check refuses until acceptedDifferences names it. Only on the author's decision, accept (the reason) names each of those as accepted. Nothing in the package changes: compile_map, in place, then writes the conversation over its Kept original. The result is under mission in the structured output.",
      inputSchema: {
        mod: z.string().min(1).optional().describe("The mod's id, as the Workspace config's mods names it (its folder in mods/); give this or mission"),
        mission: MissionSchema.optional().describe("A Kept-terrain Mission whose Map Package's own conversation is converted, its folder name in the Workspace's missions folder; give this or mod"),
        conversation: z.string().min(1).optional().describe("The mod's Kept CConversation id, such as HubConversation-Medic; needed with mod. A Mission's comes from its screenplay.script.conversationId"),
        ref: z.string().min(1).optional().describe("What the Screenplay Source knows its Screenplay by, when the Source can't tell from the conversation"),
        source: z.string().min(1).optional().describe("The Screenplay file in the mod's folder; screenplays/<conversation>.md when not given. Without a Screenplay Source, it must already be there"),
        accept: z
          .string()
          .min(1)
          .optional()
          .describe(
            "The author's reason the Conversation may compile other than as the Editor has it (such as the naming template's Line01001 for the Editor's Line00001), recorded as its Accepted Difference; for a Mission, each difference the first compile meets is named in acceptedDifferences with it. Only on the author's decision",
          ),
        renumber: z.boolean().optional().describe("The author renumbered the Screenplay at its Source on purpose: pair its lines with the Conversation's in order and make the Kept references follow the new ids; needs accept"),
      },
      outputSchema: ConvertScreenplayOutputSchema,
    },
    async ({ mod, mission, ...options }) => {
      if (mod !== undefined && mission === undefined) return convertModScreenplay(mod, options);
      if (mission !== undefined && mod === undefined) return convertMissionConversation(mission, options);
      throw new Error(`Give a mod (with its conversation) or a Kept-terrain mission to convert${mod === undefined ? "" : ", not both"}`);
    },
  );

  type ConvertScreenplayOptions = { conversation?: string | undefined; ref?: string | undefined; source?: string | undefined; accept?: string | undefined; renumber?: boolean | undefined };

  async function convertModScreenplay(mod: string, { conversation, ref, source, accept, renumber }: ConvertScreenplayOptions) {
    if (conversation === undefined) throw new Error("Give the mod's Kept CConversation id to convert (conversation)");
    const workspace = await ctx.workspace();
    const { blueprintPath } = await readWorkspaceMod(workspace, mod);
    const converted = await oneAtATime(await realPathOf(path.dirname(blueprintPath)), () =>
      convertScreenplay(blueprintPath, { conversation, workspace, ...(ref ? { ref } : {}), ...(source ? { source } : {}), ...(accept ? { accept } : {}), ...(renumber ? { renumber } : {}) }),
    );
    return ctx.reply(`${formatConvertedScreenplay(conversation, converted)}\nCompile the mod (compile_mod) to write it over its Kept original, under the Equivalence Check.`, plain(converted));
  }

  async function convertMissionConversation(mission: string, { conversation, ref, source, accept, renumber }: ConvertScreenplayOptions) {
    if (conversation || ref || source || renumber) throw new Error("A Mission's conversation is the one its screenplay.script.conversationId names, converted to that Screenplay, so it takes only accept");
    const workspace = await ctx.workspace();
    const blueprintPath = await missionBlueprintPath(workspace, mission);
    const mapPackage = await missionMapPackage(blueprintPath);
    // It writes the Blueprint and reads the package: one at a time with the compile and with Blueprint edits.
    const converted = await readingMapToEdit(mapPackage, blueprintPath, () => convertMissionScreenplay(blueprintPath, { workspace, mapPackage, ...(accept ? { accept } : {}) }));
    return ctx.reply(`${formatConvertedMissionScreenplay(converted, { acceptHint: "accept" })}\n${missionConversionNextStep(converted, "compile_map")}`, { mission: plain(converted) });
  }

  tool(
    "propose_removals",
    {
      title: "Propose removals for a mod's Kept leftovers",
      annotations: READ_ONLY,
      description:
        "Lists the Kept leftovers of a Workspace mod that look safe to drop as Accepted Removals (ADR-0011), each with a reason, read from its package as the last compile left it: a ConversationStrings Conversation/… key that no GameData file names (a line or group the conversation no longer has), a strings file's line an old version-control merge conflict left (<<<<<<< .mine, =======, >>>>>>> …), and an empty GameData Assets.txt (an asset-key table that overrides nothing). Compiled items and those the Blueprint already removes are left out. Nothing is applied: show the author each one and add only those they confirm to the Mod Blueprint's removals, as { item, reason }, then compile_mod.",
      inputSchema: { mod: z.string().min(1).describe("The mod's id, as the Workspace config's mods names it (its folder in mods/)") },
      outputSchema: { mod: z.string(), proposals: z.array(z.object({ item: z.string(), reason: z.string(), text: z.string().optional() })) },
    },
    async ({ mod }) => {
      const workspace = await ctx.workspace();
      const proposed = await proposeRemovals((await readWorkspaceMod(workspace, mod)).blueprintPath);
      return ctx.reply(formatProposedRemovals(proposed), { mod: proposed.mod, proposals: proposed.proposals.map((proposal) => ({ ...proposal })) });
    },
  );

  tool(
    "kept_report",
    {
      title: "Kept report of a mod",
      annotations: READ_ONLY,
      description:
        "Lists the Kept Content left in a Workspace mod (ADR-0011), by component (GameData, Strings, Triggers, Scripts, Cutscenes, UI, Package files, Files) and item, with a count: what its Mod Blueprint doesn't own yet, the to-do list of its conversion. An item is named as the compile record would list it once converted (catalog-entry:<file>:<Class>:<id>, string:<file>:<key>, trigger:<id>, variable:<id>, function:<id>, <LibraryItemType>:<id>, file:<path>). The Editor-only files left to the Editor (its EditorCategories.xml and EditorCatalogStringsSC2.txt files), which no compile writes, stay Kept for good and are listed apart, out of the count.",
      inputSchema: {
        mod: z.string().min(1).describe("The mod's id, as the Workspace config's mods names it (its folder in mods/)"),
        items: z.boolean().optional().describe("List every item in the text as well as the counts (the structured result always has them)"),
      },
      outputSchema: {
        mod: z.string(),
        total: z.number(),
        components: z.array(z.object({ component: z.enum(KEPT_COMPONENTS), count: z.number(), items: z.array(z.object({ item: z.string(), file: z.string(), label: z.string().optional() })) })),
        notConvertibleYet: z.object({ count: z.number(), items: z.array(z.object({ item: z.string(), file: z.string(), label: z.string().optional() })) }),
        leftToEditor: z.object({ count: z.number(), items: z.array(z.object({ item: z.string(), file: z.string() })) }),
      },
    },
    async ({ mod, items }) => {
      const workspace = await ctx.workspace();
      const report = await keptReport((await readWorkspaceMod(workspace, mod)).blueprintPath);
      return ctx.reply(formatKeptReport(report, { items: items ?? false }), {
          mod: report.mod,
          total: report.total,
          components: report.components.map((component) => ({ ...component, items: component.items.map((item) => ({ ...item })) })),
          notConvertibleYet: { count: report.notConvertibleYet.count, items: report.notConvertibleYet.items.map((item) => ({ ...item })) },
          leftToEditor: { count: report.leftToEditor.count, items: report.leftToEditor.items.map(({ item, file }) => ({ item, file })) },
        });
    },
  );

  tool(
    "compile_melee_map",
    {
      title: "Compile a melee map",
      annotations: DESTRUCTIVE,
      description:
        "Compiles a Melee Map Blueprint (a 1v1 ladder-style map: zones, ramps, resource bases and a start base per spawn, with no Beats or Screenplay) into a Map Package the Galaxy Editor calls Melee: User players with any race and a random start, every resource base the standard ladder base, each main's ramp the diagonal ladder ramp with an unbuildable plate at its foot, a StartLoc at each start base, the stock Melee Initialization trigger and Void (Mod) as the only dependency. A melee map needs no Mission: the blueprint can be in any folder. A broken melee rule (the Editor's melee checklist, a non-standard start base, a missing symmetry partner, a main's second ground entrance, no standard main ramp, a feature TLMC forbids) fails the call, naming the rule and the object, and writes nothing. Returns where it wrote the package, any warnings from drawing it, and the distance report: worker seconds ramp to ramp, main to main, natural to natural, main to natural and to the thirds, rocks up and down, and air against ground, with a warning for each number outside the Standard bands.",
      inputSchema: {
        blueprint: z.string().min(1).describe("The Melee Map Blueprint's JSON file: an absolute path, or relative to the Workspace root"),
        outputDir: z
          .string()
          .min(1)
          .optional()
          .describe("Where to write the Map Package: an absolute path, or relative to the Workspace root. By default <blueprint folder>/output/<blueprint id>.SC2Map, a folder git ignores"),
      },
      outputSchema: {
        outputDir: z.string(),
        warnings: z.array(z.string()),
        report: z.object({
          distances: z.record(z.string(), z.unknown()),
          bases: z.number(),
          goldBases: z.number(),
          richGasBases: z.number(),
          warnings: z.array(z.object({ rule: z.string(), object: z.string(), message: z.string() })),
        }),
      },
    },
    async ({ blueprint: blueprintFile, outputDir }) => {
      const root = await ctx.root();
      const blueprintPath = path.resolve(root, blueprintFile);
      const blueprint = await readMeleeMapBlueprint(blueprintPath);
      const target = outputDir ? path.resolve(root, outputDir) : await defaultOutputDir(blueprintPath, blueprint.id);
      const { warnings, report } = await withPackageLock(target, () => writeMeleeMap(blueprint, target));
      const lines = [`Compiled the melee map ${blueprint.title} to ${target}`, ...warnings.map((warning) => `Warning: ${warning}`), "", formatMeleeReport(report)];
      return ctx.reply(lines.join("\n"), { outputDir: target, warnings, report: { ...report, distances: { ...report.distances } } });
    },
  );

  tool(
    "test_mission",
    {
      title: "Test a Mission in the game",
      annotations: DESTRUCTIVE,
      description:
        "Compiles a Mission in place, into its committed Map Package (as compile_map does by default), runs the Blueprint's declared route tests (tests.routes) on the generated terrain without the game and reports each as passed or failed, then plays it in the game through the Editor's Test Document, first snapshotting the game's Banks folder (when the Host Adapter names it) so bank_changes can report what the run changed. A reply starts with the banks the previous test game changed that the author hasn't answered yet. When the Blueprint names a bankFixture (a folder of .SC2Bank files in the Workspace, as a path from the Blueprint's folder), the run plays on that fixture's banks instead: they are copied into the Banks folder after the snapshot, and the author's own are put back when the game quits, even if the run fails, with nothing for the author to keep or roll back (on a host that can't tell when the game quit, bank_changes with rollbackAll puts them back once the author says it has quit); a new test is refused until they are back. With combats, it plays the Blueprint's combat tests (tests.combats) instead of the Mission: a test copy of the compiled package under <mission>/output/combat-tests/, whose triggers are replaced by ones that clear the map, then spawn each combat's two sides, have each attack-move to the other's place and fight until a side is gone or the time limit passes, repeat by repeat, saving each fight's result to a bank; combat_results reads them back, during the game or after (it needs game.banksDir; the copy plays on no bank fixture). The route tests are static, and the game writes its logs only when the author quits it, so the reply reports the logs of the last Test Document run that had quit, labelled as such, against the known-error lists. When the machine's Host Adapter can't run Test Document, it returns step-by-step instructions for the author instead. Ask the author to close the Mission in the Editor first: rewriting a map the Editor has open can crash it, and the Editor keeps testing the copy it loaded.",
      inputSchema: {
        mission: MissionSchema,
        combats: z
          .boolean()
          .optional()
          .describe(
            "Fight the Blueprint's combat tests (tests.combats) instead of playing the Mission: after the compile, a test copy of the package under <mission>/output/combat-tests/ gets triggers that fight each combat in turn and save each fight's result to a bank, and Test Document runs the copy. The Mission's own package never holds them. Read the results with combat_results",
          ),
        ...DECISION_INPUTS,
      },
      outputSchema: {
        mapPath: z.string(),
        /** What the Host Adapter did. */
        automated: z.array(z.string()),
        /** What is left for the author, in order; empty when the Host Adapter did it all. */
        steps: z.array(z.string()),
        /** The Blueprint's declared route tests, walked on the generated terrain; empty when it declares none. */
        routeTests: z.array(z.object({ id: z.string(), passed: z.boolean(), message: z.string() })),
        /** With combats: the test copy Test Document ran, and the combats it fights, for combat_results to read back. */
        combatTests: z.object({ copy: z.string(), combats: z.array(z.string()) }).optional(),
        /** The GameLogs of the last Test Document run that had quit before this call: this run's own are written when the game quits. */
        previousRunLogs: z.unknown().optional(),
      },
    },
    async ({ mission, combats: fightCombats, ...choices }) => {
      const workspace = await ctx.workspace();
      const blueprintPath = await missionBlueprintPath(workspace, mission);
      const mapPath = await missionMapPackage(blueprintPath);
      // Checked before the compile, which would rewrite the map under the Editor.
      const open = await editorHasOpen(ctx.host, mapPath, "test_mission", "Not compiled");
      if (open) return ctx.fail(open.text, { mapPath, automated: [], steps: open.steps });
      const raw = await readRawBlueprint(blueprintPath);
      if (fightCombats) {
        const declared = (raw.tests as { combats?: unknown[] } | undefined)?.combats ?? [];
        if (declared.length === 0) return ctx.fail("The Blueprint declares no combat tests (tests.combats). Not compiled; nothing was played", { mapPath, automated: [], steps: [] });
        if (!ctx.host.has("game.banksDir")) {
          return ctx.fail("Combat tests save their results to a bank in the game's Banks folder, which this machine's Host Adapter can't name (game.banksDir), so they couldn't be read back. Not compiled; nothing was played", { mapPath, automated: [], steps: [] });
        }
        // The copy is rewritten too, which the Editor may have open from the last combat run.
        const openCopy = await editorHasOpen(ctx.host, combatCopyPath(path.dirname(blueprintPath), mapPath), "test_mission", "Not compiled");
        if (openCopy) return ctx.fail(openCopy.text, { mapPath, automated: [], steps: openCopy.steps });
        // The sides' unit types and places, checked before anything is compiled: the Blueprint's
        // own checks name an unknown type or place, and the places must be in the playable area.
        try {
          const parsed = await parseMissionBlueprint(workspace, blueprintPath);
          const { problems } = placeCombats(parsed, parsed.tests?.combats ?? [], await combatBounds(parsed, mapPath));
          if (problems.length > 0) throw new Error(placingProblems(problems));
        } catch (error) {
          return ctx.fail(`Not compiled; nothing was played: ${error instanceof Error ? error.message : String(error)}`, { mapPath, automated: [], steps: [] });
        }
      }
      // The Mission's bank fixture, read before anything is compiled or the banks are touched. A
      // combat run plays on none: its triggers read no bank.
      let fixture;
      try {
        fixture = fightCombats ? undefined : await missionBankFixture(workspace.root, blueprintPath, raw.bankFixture as string | undefined);
        if (fixture && !(ctx.host.has("editor.testDocument") && ctx.host.has("editor.captureTour") && ctx.host.has("game.banksDir"))) {
          throw new Error(`The Mission names the bank fixture ${fixture.name}, which needs this machine's Host Adapter to run Test Document through the Editor Broker and name the game's Banks folder (editor.testDocument, editor.captureTour, game.banksDir). Not compiled; nothing was played`);
        }
      } catch (error) {
        return ctx.fail(error instanceof Error ? error.message : String(error), { mapPath, automated: [], steps: [] });
      }
      // What the last test game did to the Banks folder, before this one's snapshot makes it the baseline.
      const earlierBanks = (await bankReport(ctx.host)).lines;
      const started = Date.now();
      // With combats, the game runs a test copy whose triggers are the combats' (ADR-0029), made
      // from the package under the same lock as the compile, so no other compile lands between.
      let tested;
      try {
        tested = await withPackageLock(mapPath, async () => {
          const compiled = await compileMission(workspace, blueprintPath, mapPath, { host: ctx.host, decisions: editorDecisions(choices) });
          if (!fightCombats) return { ...compiled, combat: undefined };
          try {
            const combats = compiled.blueprint.tests?.combats ?? [];
            const { placed, problems } = placeCombats(compiled.blueprint, combats, await combatBounds(compiled.blueprint, mapPath));
            if (problems.length > 0) throw new Error(placingProblems(problems));
            return { ...compiled, combat: await makeCombatTestCopy(mapPath, path.dirname(blueprintPath), combats, placed) };
          } catch (error) {
            return { ...compiled, combat: { error: error instanceof Error ? error.message : String(error) } };
          }
        });
      } catch (error) {
        // The Editor opened the map while the compile waited for the lock: compileMission checks again inside it.
        if (error instanceof EditorOpenError) return ctx.fail(editorOpenText(error, "test_mission"), { mapPath, automated: [], steps: ["Close the map in the StarCraft II Editor without saving.", "Ask for test_mission again."] });
        throw error;
      }
      const { blueprint, warnings, placeholders, combat } = tested;
      if (combat && "error" in combat) return ctx.fail(`Compiled ${blueprint.title} to ${mapPath}, but nothing was played: ${combat.error}`, { mapPath, automated: [], steps: [] });
      const combatCopy: CombatManifest | undefined = combat?.manifest;
      const combatWarnings: string[] = combat?.warnings ?? [];
      // What is left of the request's time after the compile and its voice lines, for the Editor and the game.
      const seconds = Math.max(TEST_MIN_SECONDS, TEST_BUDGET_SECONDS - Math.ceil((Date.now() - started) / 1000));
      const handoff = combatCopy
        ? await testInGame(ctx.host, combatCopy.copy, seconds, undefined, "Watch the fights if you like: they run by themselves, one after another, and combat_results reads each back as it ends. Quit the game once they're done.")
        : await testInGame(ctx.host, mapPath, seconds, fixture);
      // This run's game writes its logs when the author quits it, so what can be read now is the last Test Document run that quit.
      const previous = !ctx.host.has("game.logsFolder") ? undefined : await reportRunLogs({ host: ctx.host, workspaceRoot: workspace.root, missionDir: path.dirname(blueprintPath), selection: { before: new Date(started), parameters: ["EditorTest.SC2Map"], latest: true } }).catch((error: unknown) => ({
        folder: "",
        sessions: [],
        stale: [],
        note: `couldn't read the game's logs: ${(error as Error).message}`,
      }));
      const voices = describePlaceholders(placeholders);
      const declared = blueprint.tests?.routes.length ?? 0;
      const kept = declared > 0 && hasKeptTerrain(blueprint);
      const routeTests = declared > 0 && !kept ? routeTestResults(buildLayoutModel(blueprint)) : [];
      const lines = [
        ...(earlierBanks.length > 0 ? [...earlierBanks, ""] : []),
        `Compiled ${blueprint.title} to ${mapPath}`,
        ...warnings.map((warning) => `Warning: ${warning}`),
        ...(voices ? [voices] : []),
        ...(kept ? ["Route tests not run: the Mission has Kept terrain, which they don't read yet."] : []),
        ...(routeTests.length > 0
          ? [`Route tests (static, from the terrain; not read back from the game): ${routeTests.filter((test) => test.passed).length} of ${routeTests.length} passed`, ...routeTests.map((test) => `  ${test.passed ? "pass" : "FAIL"} ${test.message}`)]
          : []),
        ...(combatCopy
          ? [
              `Combat tests: ${combatCopy.combats.length} combat${combatCopy.combats.length === 1 ? "" : "s"} (${combatCopy.combats.map((combat) => combat.id).join(", ")}) written into a test copy, ${combatCopy.copy}; the Mission's own package doesn't hold them. The game below runs the copy, not the Mission. Call combat_results to read each fight back as it ends.`,
              ...combatWarnings.map((warning) => `Warning: ${warning}`),
              ...((raw.bankFixture as string | undefined) !== undefined ? [`The copy plays on the author's own banks, not the bank fixture ${raw.bankFixture as string}: its triggers read no bank.`] : []),
            ]
          : []),
        ...describeHandoff(handoff),
        ...(previous ? formatRunLogReport(previous, "Game logs of the last Test Document run that has quit (not this run's: the game writes its logs when it quits, and a Test Document's map is always EditorTest, so it may be another Mission's)") : []),
        await stageHint(blueprintPath),
      ];
      return ctx.reply(lines.join("\n"), {
        mapPath,
        automated: handoff.automated,
        steps: handoff.steps,
        routeTests,
        ...(combatCopy ? { combatTests: { copy: combatCopy.copy, combats: combatCopy.combats.map((combat) => combat.id) } } : {}),
        ...(previous ? { previousRunLogs: previous } : {}),
      });
    },
  );

  tool(
    "build_test_map",
    {
      title: "Build a test map with a Debug Menu",
      annotations: DESTRUCTIVE,
      description:
        "Builds a throwaway map to try something in the game, with a Debug Menu: a floating panel with a button for each thing to try, whose description shows when the mouse is over it. Use it whenever a test needs the author to set something off in the game, instead of chat commands. Takes a JSON spec file inside the Workspace, its paths relative to itself: { title, base (the Map Package to copy; left out to add the menu to a test map another script has built), map (the test map, a .SC2Map inside an output/ folder), triggers (keep, the default, or replace, which runs only the test's script and the menu), script (a .galaxy file of the functions the buttons run), init (a function of it, called as the map initializes), side (left or right), dropdowns (the names of the groups to show as dropdowns, whose buttons open in a list beside the panel), buttons: [{ label, description, group, run (Galaxy statements) or trigger (the Editor name of one of the map's triggers) }], clips (optional, things to film): [{ label, description, setup (Galaxy statements run before the clip, not filmed), run (Galaxy statements) or button (a button's label, to run what it runs), seconds (how long the clip runs, in real time), camera ({ point: [x, y] or unit (a unit type id, followed), distance, pitch, yaw }; left out, the camera stays) }] }. With clips it also writes a clip copy beside the test map, <Name>-clips.SC2Map, whose Clip Run hides the Debug Menu and plays the clips in turn for a capture to film (saving bank ClipRun's mark and stop, the clip's number, before each, and stop -1 after the last), and their list, <Name>-clips.json; the test map itself plays as usual. A build replaces the test map and never changes base. With play, it then runs Test Document on the map, or hands the author the steps. A map the Editor has open is refused where the Host Adapter can tell.",
      inputSchema: {
        spec: z.string().min(1).describe("The spec file, inside the Workspace"),
        play: z.boolean().optional().describe("Run Test Document on the map once it's built"),
      },
      outputSchema: {
        map: z.string(),
        buttons: z.number(),
        clips: z.number(),
        clipMap: z.string().optional(),
        clipList: z.string().optional(),
        warnings: z.array(z.string()),
        automated: z.array(z.string()),
        steps: z.array(z.string()),
      },
    },
    async ({ spec, play }) => {
      const started = Date.now();
      const root = await ctx.root();
      const plan = await readTestMapSpec(await insideWorkspace(root, spec, "The spec", "a file inside"));
      for (const [what, file] of [["The map", plan.map], ["The base map", plan.base], ["The script", plan.script]] as const) {
        if (file !== undefined) await insideWorkspace(root, file, what, "inside");
      }
      // The clip copy is replaced or removed by every build, so it can't be open either.
      for (const target of [plan.map, clipFiles(plan.map).map]) {
        const open = await editorHasOpen(ctx.host, target, "build_test_map", "Not built");
        if (open) return ctx.fail(open.text);
      }
      // The test map and its clip copy are written holding their locks, as compile_map writes a package, so
      // the two wait for each other. The base is read holding its lock, so not while a compile or a Kept
      // edit writes it; it is taken first, as a compile into a copy takes the committed package's first.
      const build = () => withPackageLock(plan.map, () => withPackageLock(clipFiles(plan.map).map, () => buildTestMap(plan)));
      const built = await (plan.base !== undefined ? withPackageLock(plan.base, build) : build());
      const { map, buttons, clips, warnings } = built;
      const handoff = play
        ? await testInGame(ctx.host, map, Math.max(TEST_MIN_SECONDS, TEST_BUDGET_SECONDS - Math.ceil((Date.now() - started) / 1000)), undefined, "Press the Debug Menu's buttons (hover over one to see what it does), then quit the game and say what you saw.")
        : { automated: [], steps: [] };
      const lines = [`Wrote ${map}, with a Debug Menu of ${buttons} button${buttons === 1 ? "" : "s"}`, ...describeClipMap(built), ...warnings.map((warning) => `Warning: ${warning}`), ...describeHandoff(handoff)];
      return ctx.reply(lines.join("\n"), {
        map,
        buttons,
        clips,
        ...(built.clipMap !== undefined ? { clipMap: built.clipMap } : {}),
        ...(built.clipList !== undefined ? { clipList: built.clipList } : {}),
        warnings: [...warnings],
        automated: [...handoff.automated],
        steps: [...handoff.steps],
      });
    },
  );

  tool(
    "combat_results",
    {
      title: "Read back a Mission's combat tests",
      annotations: READ_ONLY,
      description:
        "Reads back the combat tests (tests.combats) the last test_mission with combats ran, from the bank its test copy saves in the game's Banks folder (game.banksDir) after each fight, so it can be called while the game still runs. For each combat it gives every fight so far (each side's units alive just after spawning and at the end, counting every unit its player owns, so what the fight makes counts too, and how long it lasted in game seconds), how each ended (side a won, side b won, both sides died, time ran out, or invalid when a side spawned fewer units than it declares, which never counts as expected), and whether it passed: at least atLeast of its repeats (all of them by default) ended as expected. A combat is not-run until the copy starts fighting it, and running while repeats still to fight could change its verdict. Results an earlier copy saved are never counted: each copy's carry a token of its own. A game of the copy marks every combat unfought as it starts, so when the same copy is played again, the last game's fights show only until the new game has loaded.",
      inputSchema: { mission: MissionSchema },
      outputSchema: {
        copy: z.string().optional(),
        /** Every combat passed or failed: nothing is left to fight that could change a verdict. */
        complete: z.boolean(),
        combats: z.array(
          z.object({
            id: z.string(),
            status: z.enum(["passed", "failed", "running", "not-run"]),
            expect: z.enum(["a", "b", "draw", "timeout"]),
            needed: z.number(),
            repeats: z.number(),
            fights: z.array(z.object({ repeat: z.number(), outcome: z.enum(["a", "b", "draw", "timeout", "invalid"]), spawnedA: z.number(), spawnedB: z.number(), a: z.number(), b: z.number(), seconds: z.number() })),
            message: z.string(),
          }),
        ),
      },
    },
    async ({ mission }) => {
      const workspace = await ctx.workspace();
      const blueprintPath = await missionBlueprintPath(workspace, mission);
      const manifest = await readCombatManifest(path.dirname(blueprintPath));
      if (!manifest) return ctx.fail("This Mission has no combat test copy yet: call test_mission with combats first.", { complete: false, combats: [] });
      if (!ctx.host.has("game.banksDir")) return ctx.fail("This machine's Host Adapter can't name the game's Banks folder (game.banksDir), where the combat tests save their results.", { copy: manifest.copy, complete: false, combats: [] });
      let bank;
      try {
        bank = await readCombatBank(await ctx.host.run("game.banksDir", {}));
      } catch (error) {
        return ctx.fail(`Couldn't read the combat tests' bank: ${error instanceof Error ? error.message : String(error)}`, { copy: manifest.copy, complete: false, combats: [] });
      }
      const combats = judgeCombats(manifest, bank?.sections);
      const complete = combats.every((combat) => combat.status === "passed" || combat.status === "failed");
      const lines = [
        ...formatCombatResults(combats),
        bank ? `Read from ${bank.file}, for the test copy made ${manifest.createdAt}.` : `No results bank in the game's Banks folder yet: the test game hasn't finished a fight of the copy made ${manifest.createdAt}.`,
        ...(complete ? [] : ["Some fights are still to come: ask again once the game has fought them."]),
      ];
      return ctx.reply(lines.join("\n"), { copy: manifest.copy, complete, combats });
    },
  );

  tool(
    "bank_changes",
    {
      title: "Banks a test game changed",
      annotations: DESTRUCTIVE,
      description:
        "Reports which banks the last test_mission game added, changed or removed in the game's Banks folder (the shared folder the campaign's banks live in), and for a changed bank which sections and keys changed, from a snapshot taken just before the game started. The author decides what happens to each: keep a bank as the game left it, or roll it back to the snapshot (a bank the run added is deleted). Nothing is rolled back unless the author says so, so ask them, then call again with keep and rollback (bank names as listed), or keepAll and rollbackAll. A game still running is reported so far and nothing is applied until it quits. Snapshots live in the machine's cache and only the newest few are kept. Needs a Host Adapter that names the Banks folder (game.banksDir).",
      inputSchema: {
        keep: z.array(z.string().min(1)).optional().describe("Banks, as listed, to leave as the game left them"),
        rollback: z.array(z.string().min(1)).optional().describe("Banks, as listed, to put back as they were before the game: the snapshot's copy replaces the bank, and a bank the game added is deleted"),
        keepAll: z.boolean().optional().describe("Keep every bank still waiting for an answer (a bank in rollback still goes back)"),
        rollbackAll: z.boolean().optional().describe("Roll back every bank still waiting for an answer (a bank in keep stays)"),
      },
      outputSchema: {
        changes: z.array(
          z.object({
            bank: z.string(),
            status: z.enum(["added", "changed", "removed"]),
            resolution: z.enum(["kept", "rolled-back"]).optional(),
            sections: z.array(z.object({ section: z.string(), status: z.string(), keys: z.array(z.object({ key: z.string(), status: z.string(), before: z.string().optional(), after: z.string().optional() })) })),
          }),
        ),
      },
    },
    async (choices) => {
      if (!ctx.host.has("game.banksDir")) return ctx.fail("This machine's Host Adapter can't name the game's Banks folder (game.banksDir), so no test game was snapshotted.", { changes: [] });
      let report;
      try {
        report = await bankReport(ctx.host, choices);
      } catch (error) {
        return ctx.fail(error instanceof Error ? error.message : String(error), { changes: [] });
      }
      const changes = report.run?.changes ?? [];
      return ctx.reply(report.lines.length > 0 ? report.lines.join("\n") : "No test game has changed a bank that waits for an answer.", { changes });
    },
  );

  tool(
    "save_bank_fixture",
    {
      title: "Save the game's banks as a bank fixture",
      annotations: ADDITIVE,
      description:
        "Copies the .SC2Bank files in the game's Banks folder (from the Host Adapter's game.banksDir) into a new folder `<Workspace>/bank-fixtures/<name>/`, to be named by a Mission's Blueprint as its bankFixture (a path from the Blueprint's folder, e.g. ../../bank-fixtures/<name>). It reads the Banks folder and writes nothing outside that destination. Refused while a test game's banks haven't been put back, or a test game runs, since the folder then holds a fixture's banks; refused when the destination already holds banks, unless overwrite is true. Set the campaign up in the game first (play to the state the fixture should hold), then call this.",
      inputSchema: {
        name: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, "letters, digits, dots, hyphens and underscores").describe("The fixture's folder name, e.g. after-mission-2"),
        overwrite: z.boolean().optional().describe("Replace the banks of a fixture of that name that already exists"),
      },
      outputSchema: { fixture: z.string().optional(), banks: z.array(z.string()) },
    },
    async ({ name, overwrite }) => {
      if (!ctx.host.has("game.banksDir")) return ctx.fail("This machine's Host Adapter can't name the game's Banks folder (game.banksDir).", { banks: [] });
      const workspace = await ctx.workspace();
      const dir = path.join(workspace.root, BANK_FIXTURES_FOLDER, name);
      try {
        const cacheDir = hostContext(ctx.host.machine).requirePath("cacheDir");
        const pending = await unrestoredFixtureRun(cacheDir);
        if (pending) return ctx.fail(`The last test game ran on the bank fixture ${pending.fixture} and the author's banks aren't back in the Banks folder yet, so it can't be saved: quit the game, then call bank_changes${ctx.host.has("game.running") ? "" : " with rollbackAll"}.`, { banks: [] });
        if (ctx.host.has("game.running") && (await ctx.host.run("game.running", {}).catch(() => false))) return ctx.fail("The game is running and may be writing banks: quit it first.", { banks: [] });
        if (!overwrite && (await fixtureBanks(dir)).length > 0) return ctx.fail(`${path.relative(workspace.root, dir)} already holds banks: pick another name, or pass overwrite.`, { banks: [] });
        const banks = await saveBanksAsFixture(await ctx.host.run("game.banksDir", {}), dir);
        const relative = path.relative(workspace.root, dir).split(path.sep).join("/");
        return ctx.reply(`Saved ${banks.length} bank${banks.length === 1 ? "" : "s"} to ${relative}: ${banks.join(", ")}\nName it in a Mission's Blueprint: "bankFixture": "${path.relative(path.join(workspace.missionsDir, "<mission>"), dir).split(path.sep).join("/")}"`, { fixture: relative, banks });
      } catch (error) {
        return ctx.fail(error instanceof Error ? error.message : String(error), { banks: [] });
      }
    },
  );
}
