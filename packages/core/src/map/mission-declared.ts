// A Mission's Declared Content (domain/declared-content.ts, issue #109): read from its folder and
// checked as a mod's is (src/mods/declared-parts.ts), then merged into its Map Package beside what
// the Mission's compile generates itself (write-map-package.ts):
//
//   gameData, entries,   by entry into their GameData files, a contributor to the map's catalogs
//   characters           (map-catalogs.ts) beside the compile's own
//   includes             the includes list (Base.SC2Data/GameData.xml), as a mod's
//   strings, a file's    by key into the strings files: added to one the compile writes, or
//   and an entry's       merged by key beside the Kept keys
//   files                whole (layouts with CRLF endings), with the DescIndex loading the layouts
//   setCutscenes         as the Mission's Cutscenes, beside its Cinematics
//   removals             dropped from the package, the Equivalence Check expecting them gone
//
// The declaredContent section (sections/declared-content-section.ts) writes all but the entries,
// which the missionData section writes with the map's catalogs. A part the Mission's compile writes
// too (an entry, a key, a file) is refused, naming both writers: one part has one writer.

import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";

import type { CastModels } from "../cutscene/cinematic.js";
import { type DeclaredContent, parseRemoval, type Removal } from "../domain/declared-content.js";
import { LOCALIZED_STRINGS_FILE } from "../domain/entry-strings.js";
import { findPackageFile } from "../catalog/package-files.js";
import { characterEntry } from "../mods/characters.js";
import { type FoundFile, samePath } from "../mods/custom-doodads.js";
import type { Workspace } from "../plugins/workspace.js";
import { type AssetFiles, genericEntries, ownedStringsProblems, readRawEntries, StringsTable } from "../mods/declared-parts.js";
import { includesFile, packageFiles } from "../mods/game-data-files.js";
import { entryXml, type GenericEntry, genericEntryKey } from "../mods/generic-entries.js";
import { isDescIndex, isLayout } from "../mods/mod-package-files.js";
import { modSetCutscenes } from "../mods/mod-cinematics.js";
import { fileNamedKeys } from "../mods/owned-strings.js";
import { layoutWithCrlf } from "../ui/layout-writer.js";
import { isInside } from "../util/inside.js";
import { catalogEntries } from "./catalog-entries.js";
import type { MapCatalogs } from "./map-catalogs.js";

/** A Mission's Declared Content, read from its folder and checked: what writeMapPackage merges in. */
export type MissionDeclared = {
  /** Each GameData file's entries the Blueprint owns (raw, then generic), by the file's path in the package. */
  readonly catalogs: ReadonlyMap<string, readonly string[]>;
  /** Who writes each of those files: `gameData.0`, `entries`. */
  readonly catalogWriters: ReadonlyMap<string, string>;
  /** The strings the Blueprint owns, its own and its entries' and files'. */
  readonly strings: StringsTable;
  /** The files it writes whole, each with what writes it. */
  readonly files: readonly { readonly path: string; readonly content: Uint8Array; readonly by: string }[];
  /** Its Set cutscenes, by the cutscene's name (Base.SC2Data/Cutscenes/<name>.SC2Cutscene). */
  readonly setCutscenes: readonly { readonly index: number; readonly name: string; readonly xml: string }[];
  /** `includes`, as the Blueprint gives it. */
  readonly includes: readonly string[] | undefined;
  /** Its Accepted Removals, each parsed. */
  readonly removals: readonly { readonly item: string; readonly reason: string; readonly removal: Removal }[];
  /** Advice that doesn't stop the compile: the data rules', the hotkeys', an entry's missing asset. */
  readonly warnings: readonly string[];
};

/** Whether a Blueprint declares any Declared Content: one that declares none compiles as it did before. */
export const declaresContent = (declared: DeclaredContent): boolean =>
  declared.gameData.length > 0 ||
  declared.entries.length > 0 ||
  declared.characters.length > 0 ||
  Object.keys(declared.strings).length > 0 ||
  declared.files.length > 0 ||
  declared.setCutscenes.length > 0 ||
  declared.removals.length > 0 ||
  declared.includes !== undefined;

/**
 * The Mission's Declared Content, read from its folder (the Blueprint's at `blueprintPath`) and
 * checked as a mod's is: every source inside the folder, each entry against the game's data
 * schema, each file's and entry's strings its own. `mapPackage` is the package it goes in, whose
 * hotkeys the missing-hotkey check counts; `assetFiles` finds a file an entry names, and `models`
 * gives the Set cutscenes' cast.
 */
export async function readMissionDeclared(
  blueprint: DeclaredContent,
  blueprintPath: string,
  { mapPackage, assetFiles, models }: { readonly mapPackage: string; readonly assetFiles: AssetFiles; readonly models: () => Promise<CastModels> },
): Promise<MissionDeclared> {
  const dir = path.dirname(blueprintPath);
  const source = async (file: string): Promise<Buffer> => {
    const full = path.join(dir, file);
    if (!(await isInside(dir, full))) throw new Error(`The Mission Blueprint's source ${file} isn't in the Mission's folder ${dir}`);
    try {
      return await readFile(full);
    } catch (error) {
      throw new Error(`The Mission Blueprint's source ${file} can't be read: ${(error as Error).message}`, { cause: error });
    }
  };
  const catalogs = new Map<string, string[]>();
  const catalogWriters = new Map<string, string>();
  /** The file as an earlier writer spelled it: the game reads its files in any case. */
  const spelled = (file: string): string => [...catalogs.keys()].find((other) => other.toLowerCase() === file.toLowerCase()) ?? file;
  const addEntries = (asked: string, by: string, texts: readonly string[]): void => {
    const file = spelled(asked);
    const list = catalogs.get(file);
    if (list) list.push(...texts);
    else catalogs.set(file, [...texts]);
    const other = catalogWriters.get(file);
    if (other === undefined) catalogWriters.set(file, by);
    else if (!other.split(" and ").includes(by)) catalogWriters.set(file, `${other} and ${by}`);
  };
  const rawFiles = new Map<string, number>();
  for (const { index, file, texts } of await readRawEntries(blueprint.gameData, source)) {
    const other = rawFiles.get(file.toLowerCase());
    if (other !== undefined) throw new Error(`The Mission Blueprint writes ${file} twice, in gameData.${other} and in gameData.${index}: a file has one writer`);
    rawFiles.set(file.toLowerCase(), index);
    addEntries(file, `gameData.${index}`, texts);
  }
  const keptHotkeys = await Promise.all(
    (await packageFiles(mapPackage).catch(() => [] as string[])).filter((file) => /(^|\/)enUS\.SC2Data\/LocalizedData\/GameHotkeys\.txt$/i.test(file)).map((file) => readFile(path.join(mapPackage, ...file.split("/")), "utf8")),
  );
  const characters = blueprint.characters.map((character) => ({ from: `the Blueprint's characters (${character.speaker})`, entries: [characterEntry(character)] }));
  const generic = await genericEntries(blueprint, source, characters, assetFiles, keptHotkeys);
  for (const [file, entries] of generic.byFile) addEntries(file, "entries", entries.map(entryXml));

  const strings = new StringsTable(blueprint.strings);
  for (const file of Object.keys(blueprint.strings)) {
    if (!LOCALIZED_STRINGS_FILE.test(file)) throw new Error(`The Mission Blueprint's strings go in ${file}, which isn't a localized strings file (<locale>.SC2Data/LocalizedData/<name>.txt)`);
  }
  const fileSources = await Promise.all(blueprint.files.map(({ source: from }) => source(from)));
  blueprint.files.forEach(({ strings: given }, index) => {
    if (!given) return;
    ownedStringsProblems(`files.${index}`, given, fileNamedKeys(fileSources[index]!.toString("utf8")), `one ${blueprint.files[index]!.source} names as @<key>`, "Mission Blueprint");
    for (const [file, keys] of Object.entries(given)) strings.add(file, keys, `files.${index}`, "the Blueprint's files");
  });
  for (const { from, entry } of generic.strings) for (const [file, keys] of Object.entries(entry.strings ?? {})) strings.add(file, keys, `${from} (${genericEntryKey(entry)})`, "the Blueprint's entries");

  const seen = new Map<string, number>();
  const files = blueprint.files.map(({ path: file }, index) => {
    if (isDescIndex(file)) throw new Error(`files.${index} writes ${file}, which the compile generates from the layouts in the Blueprint's files, in their order: leave it out of the Blueprint`);
    if (blueprint.includes !== undefined && includesFile([file]) !== undefined) throw new Error(`files.${index} writes ${file}, the includes list, which the Blueprint's includes write: leave it to includes`);
    const other = seen.get(file.toLowerCase());
    if (other !== undefined) throw new Error(`The Mission Blueprint writes ${file} twice, in files.${other} and in files.${index}: a file has one writer`);
    seen.set(file.toLowerCase(), index);
    // A layout with CRLF endings, as the Editor saves it, so a save in the Editor isn't an edit.
    return { path: file, content: isLayout(file) ? Buffer.from(layoutWithCrlf(fileSources[index]!)) : new Uint8Array(fileSources[index]!), by: `files.${index}` };
  });
  const setCutscenes = blueprint.setCutscenes.length > 0 ? await modSetCutscenes(blueprint, blueprintPath, await models(), "Mission") : [];
  return {
    catalogs,
    catalogWriters,
    strings,
    files,
    setCutscenes: setCutscenes.map(({ index, file, xml }) => ({ index, name: path.posix.basename(file).replace(/\.SC2Cutscene$/i, ""), xml })),
    includes: blueprint.includes,
    removals: blueprint.removals.map(({ item, reason }) => ({ item, reason, removal: parseRemoval(item) })),
    warnings: generic.warnings,
  };
}

/** The names the Equivalence Check gives each part the Declared Content writes: those it checks when one is converted from Kept. */
export function declaredItemNames(declared: MissionDeclared): Set<string> {
  const names = new Set<string>();
  for (const [file, texts] of declared.catalogs) for (const entry of catalogEntries(`<Catalog>${texts.join("\n")}</Catalog>`)) names.add(`catalog-entry:${file}:${entry.key}`);
  for (const [file, keys] of Object.entries(declared.strings.files)) for (const key of Object.keys(keys)) names.add(`string:${file}:${key}`);
  for (const { path: file } of declared.files) names.add(`file:${file}`);
  for (const { name } of declared.setCutscenes) names.add(`file:Base.SC2Data/Cutscenes/${name}.SC2Cutscene`);
  return names;
}

/** Adds the Declared Content's catalog entries to the map's catalogs (map-catalogs.ts), each file's by what writes it: `gameData.0`, `entries`. */
export function addDeclaredCatalogs(catalogs: MapCatalogs, declared: MissionDeclared): void {
  for (const [file, texts] of declared.catalogs) catalogs.addEntries(file, texts, `the Mission Blueprint's ${declared.catalogWriters.get(file)!}`);
}

/** The strings a Mission's own doodads' names give (ObjectStrings), by what gives each. */
export function doodadNameStrings(entries: readonly { readonly id: string; readonly entries: readonly GenericEntry[] }[]): { readonly by: string; readonly strings: Readonly<Record<string, Readonly<Record<string, string>>>> }[] {
  return entries.flatMap(({ id, entries: list }) => {
    const strings: Record<string, Record<string, string>> = {};
    for (const entry of list) for (const [file, keys] of Object.entries(entry.strings ?? {})) Object.assign((strings[file] ??= {}), keys);
    return Object.keys(strings).length > 0 ? [{ by: `the Blueprint's doodad ${id}`, strings }] : [];
  });
}


/**
 * Finds a file a Mission's generic entry names, for the missing-asset check: in its Map Package, in
 * the Workspace mod packages the map loads (`packages`), or among the files the Blueprint writes
 * (`own`, by package path), which aren't in the package yet.
 */
export function missionFileFinder(workspace: Pick<Workspace, "root">, packages: readonly string[], mapPackage: string, own: readonly string[] = []): { readonly find: (storagePath: string) => FoundFile | undefined; readonly lookedIn: string } {
  const search = [...packages, mapPackage];
  const writes = new Set(own.map((file) => samePath(file.replace(/^Base\.SC2Assets[\\/]/i, ""))));
  const lookedIn = `the Map Package, the mod packages the map loads from the Workspace (${packages.map((pkg) => path.relative(workspace.root, pkg)).join(", ") || "none"}) and the Blueprint's files`;
  const find = (storagePath: string): FoundFile | undefined => {
    const found = findPackageFile(search, storagePath);
    if (found) return { data: readFileSync(found.file), where: path.relative(workspace.root, found.file) };
    return writes.has(samePath(storagePath)) ? { data: new Uint8Array(), where: "the Blueprint's files" } : undefined;
  };
  return { find, lookedIn };
}
