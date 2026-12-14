// The map triggers model (ADR-0032): a package's Triggers and MapScript.galaxy opened once into
// elements, the Kept ones as the package has them, beside the GUI Body elements a compile or a tool
// adds, each tagged with its owner. Callers add, replace, remove or hold elements, then save: the
// XML is written once and the MapScript once, through the one engine (triggers-xml.ts for the
// concepts' lowered GUI Bodies, the Kept renderer for the Blueprint's, ADR-0026).
//
// Its editors: the compile's triggers section (concepts, the Blueprint's own triggers, holds on
// Kept ones, spliced in beside the Kept elements against the compile record, a converted one in
// place of its Kept original under the Equivalence Check), the capture copy recipe and
// build_test_map (a custom script added, or the map's triggers cleared). tune-kept-triggers and
// convert-mission-triggers move onto it next (ADR-0032).
//
// A mod library's Galaxy is spliced as text too: the helpers for it are at the end.

import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { type CompileRecord, type CompileRecordEntry, type KeptEntry } from "../domain/compile-record.js";
import type { LibraryCustomScript } from "../domain/library-interface.js";
import { declarationSpan, definitionSpan, type GameLibrary } from "../mods/library-galaxy.js";
import { type AuthoredTriggers, blueprintTriggerLibraries, compileBlueprintTriggers, type CompiledBlueprintTriggers, type KeptTriggers } from "./blueprint-triggers.js";
import { PLAY_SCRIPT_ID, withCustomScript, withCustomScriptInMapScript, withoutCustomScriptInMapScript } from "./custom-script.js";
import { applyKeptHolds, type KeptHold, type KeptHoldEntry } from "./kept-holds.js";
import { scriptBlocks, sharedBlocks, spliceMapScript } from "./splice-map-script.js";
import { isSplicedKind, itemKind, keptItems, libraryItems, recordedItemKey, recordedItemKeys, spliceTriggers, triggerItems, triggerItemTexts, type TriggersScope } from "./splice-triggers.js";
import { galaxyIdentifier, type TriggerDocument } from "./trigger-model.js";
import { triggerStringNames } from "./triggers-file.js";
import { triggerTreeScriptNames } from "./trigger-script-names.js";
import { writeTriggersXml } from "./triggers-xml.js";
import { writeMapScript } from "./write-map-script.js";
import { triggerNameStrings } from "./write-trigger-strings.js";

/** The package's files the model reads, by their paths in the package. */
export const TRIGGERS = "Triggers";
export const MAP_SCRIPT = "MapScript.galaxy";
export const TRIGGER_STRINGS = "enUS.SC2Data/LocalizedData/TriggerStrings.txt";

/** A Triggers file with nothing in it, as the Editor saves a new map's. */
export const EMPTY_TRIGGERS = '<?xml version="1.0" encoding="utf-8"?>\r\n<TriggerData>\r\n    <Root>\r\n    </Root>\r\n</TriggerData>\r\n';

/** compile_cutscene's play-from-start script, by its element key: the compile drops it as its own. */
const PLAY_SCRIPT_KEY = recordedItemKey({ kind: "custom-script", id: PLAY_SCRIPT_ID });

/**
 * Who an element of the model is: the package's own (`kept`), one a hold switched a call off in
 * (`held`), the concepts' lowered GUI Bodies (`concept`), the Blueprint's own (`authored`), or a
 * Blueprint element in place of the Kept one with its Id (`converted`).
 */
export type TriggerOwner = "kept" | "held" | "concept" | "authored" | "converted";

/** An item of the model's Triggers (a trigger, global, function, folder …), by its element type and Id, with its owner. */
export type MapTriggerElement = { readonly type: string; readonly id: string; readonly owner: TriggerOwner };

/** A Galaxy script added as the Editor's Custom Script element, its init function called at map initialization. */
export type CustomScript = { readonly id: string; readonly script: string; readonly init: string };

/** The package's trigger files as text, each undefined where the package has none. */
export type MapTriggerFiles = { readonly triggers?: string | undefined; readonly script?: string | undefined; readonly strings?: string | undefined };

/** A merged file and the entries it adds to the compile record. */
export type MergedFile = { readonly content: string | undefined; readonly entries: readonly CompileRecordEntry[] };

/**
 * What the compile's PackageOutput tells the model as it saves, once it has decided the author's
 * changes (map/package-output.ts): the record it replaces, what the author kept, and how it writes
 * a file whole and checks a converted part.
 */
export type SaveContext = {
  /** The last compile's record less what the author kept; undefined for a first compile, which writes every file whole. */
  readonly previous: CompileRecord | undefined;
  /** Compiled Content the author kept (compile-map --keep). */
  readonly kept: readonly KeptEntry[];
  /** The Galaxy names (gt_, gv_, gf_) of kept triggers, globals and functions: their blocks stay as the script has them. */
  readonly keptScript: ReadonlySet<string>;
  /** Whether the author kept the whole of `file` (MapScript.galaxy, the Editor's change to it). */
  keptFile(file: string): boolean;
  /** Whether the record lists `file` as written whole. */
  recordedFile(file: string): boolean;
  /** The package's `file` as the merge reads it (with the compile's changes to Kept Content in it), or undefined. */
  existing(file: string): Promise<string | undefined>;
  /** `content` written whole at `file`, with its record entry, checked against Kept Content as any whole file is. */
  whole(file: string, content: string, overwrite: boolean): Promise<MergedFile>;
  /** Tells the Equivalence Check of a Kept part the compile writes over (an entry name); undefined when there is none, and a Kept part must come out the same. */
  readonly convert: ((name: string, kept: string, compiled: string) => void) | undefined;
  /** Whether the check may convert the Kept part `name`. */
  convertsKept(name: string): boolean;
  /** TriggerStrings to name the spliced Triggers' items by in tree order: the compile's, then the package's, enUS first and then each other locale. */
  treeStrings(): Promise<string[]>;
};

/** The concepts' trigger document as written: its Triggers, its MapScript and its names in TriggerStrings. */
type Written = { readonly triggers: string; readonly script: string; readonly names: Readonly<Record<string, string>> };

export class MapTriggers {
  /** The package's files as opened, and as a value edit (a custom script, clearing) leaves them. */
  private readonly files: MapTriggerFiles;
  /** The trigger list the model works on: the map's own, or a mod's library. */
  readonly scope: TriggersScope;

  private concepts: (Written & { readonly document: TriggerDocument }) | undefined;
  private authored: { readonly input: AuthoredTriggers; readonly compiled: CompiledBlueprintTriggers } | undefined;
  private held: { readonly triggers: string; readonly script: string; readonly entries: readonly KeptHoldEntry[] } | undefined;
  private keptOf: { readonly record: CompileRecord; readonly kept: KeptTriggers | undefined } | undefined;
  private splicingTriggers: Promise<boolean> | undefined;
  /** The spliced Triggers, once saved: the MapScript's splice places its blocks by its tree. */
  private splicedTriggers: string | undefined;
  private savedScript: string | undefined;

  private constructor(files: MapTriggerFiles, scope: TriggersScope) {
    this.files = files;
    this.scope = scope;
  }

  /** The model of trigger files already read. */
  static of(files: MapTriggerFiles, scope: TriggersScope = {}): MapTriggers {
    return new MapTriggers(files, scope);
  }

  /** The model of a package's trigger files, each read once through `read` (a path in the package, forward slashes). */
  static async open(read: (file: string) => Promise<string | undefined>, scope: TriggersScope = {}): Promise<MapTriggers> {
    const [triggers, script, strings] = await Promise.all([read(TRIGGERS), read(MAP_SCRIPT), read(TRIGGER_STRINGS)]);
    return new MapTriggers({ triggers, script, strings }, scope);
  }

  /** The model of the package at `root`, read from disk. */
  static openPackage(root: string, scope: TriggersScope = {}): Promise<MapTriggers> {
    return MapTriggers.open(async (file) => {
      const full = path.join(root, ...file.split("/"));
      return existsSync(full) ? readFile(full, "utf8") : undefined;
    }, scope);
  }

  // ---- What the package has --------------------------------------------------------------------

  /** The Triggers as the package has it (with a value edit's changes), or undefined. */
  get triggers(): string | undefined {
    return this.files.triggers;
  }

  /** The MapScript.galaxy as the package has it (with a value edit's changes), or undefined. */
  get script(): string | undefined {
    return this.files.script;
  }

  /** The Editor's names of the package's elements, from its TriggerStrings, by `<Type>:<Id>`. */
  names(): ReadonlyMap<string, string> {
    return triggerStringNames(this.files.strings ?? "");
  }

  /** Whether the map script declares the trigger the Editor names `name` (gt_ and its identifier). */
  declaresTrigger(name: string): boolean {
    return new RegExp(`^trigger gt_${galaxyIdentifier(name)};`, "m").test(this.files.script ?? "");
  }

  /**
   * The names (without .SC2Cutscene) of the cutscenes the Triggers play: each a Cutscenes\<name>.SC2Cutscene
   * file path in a value, as compile-map writes a Cinematic's or the Editor saves one.
   */
  cutscenesPlayed(): string[] {
    return [...(this.files.triggers ?? "").matchAll(/<Value>Cutscenes[\\/]([^<\\/]+)\.SC2Cutscene<\/Value>/gi)].map((match) => match[1]!);
  }

  /**
   * Whether one of the package's Kept items names the Sound `sound` (a sound link in its XML). The
   * compile's own items, those `record` lists, don't count: they're rebuilt from the Blueprint.
   */
  keptNamesSound(record: CompileRecord | undefined): (sound: string) => boolean {
    if (!this.files.triggers) return () => false;
    const compiled = recordedItemKeys(record?.entries ?? []);
    const kept = [...triggerItemTexts(this.files.triggers, this.scope)].flatMap(([key, item]) => (compiled.has(key) ? [] : [item.text])).join("\n");
    return (sound) => kept.includes(`"${sound}"`) || kept.includes(`>${sound}<`);
  }

  /** The Galaxy name the map script gives the trigger the Editor names `name`. */
  static triggerVariable(name: string): string {
    return `gt_${galaxyIdentifier(name)}`;
  }

  /**
   * The package's Triggers the Blueprint's own triggers are compiled beside, with its names and the
   * previous compile's items in it, which aren't Kept: none on a first compile, which writes the
   * file whole. Made once, so its elements are parsed once.
   */
  private keptTriggers(record: CompileRecord | undefined): KeptTriggers | undefined {
    if (!record || this.files.triggers === undefined) return undefined;
    if (this.keptOf?.record !== record) this.keptOf = { record, kept: { triggers: this.files.triggers, names: this.names(), compiled: recordedItemKeys(record.entries) } };
    return this.keptOf.kept;
  }

  // ---- The compile's edits ---------------------------------------------------------------------

  /**
   * Adds the concepts' trigger document, lowered to GUI Bodies: written once into Triggers by the
   * one XML writer and into MapScript by the engine, the libraries the Blueprint's own triggers use
   * (`uses`) loaded with them.
   */
  addConcepts(document: TriggerDocument, { mapName, libraries, uses }: { readonly mapName: string; readonly libraries?: Readonly<Record<string, GameLibrary>>; readonly uses?: readonly string[] }): void {
    this.concepts = {
      document,
      triggers: writeTriggersXml(document),
      script: writeMapScript({ mapName, triggers: document, ...(libraries ? { libraries } : {}), ...(uses ? { uses: [...uses] } : {}) }),
      names: triggerNameStrings(document),
    };
  }

  /** The libraries the Blueprint's own triggers call, for addConcepts' `uses`. */
  static librariesOf(authored: AuthoredTriggers): string[] {
    return [...blueprintTriggerLibraries(authored)];
  }

  /**
   * Adds the Blueprint's own trigger elements (ADR-0026) beside the concepts, among the Kept
   * elements they may name: one with a Kept element's Id is that one converted, written in place of
   * it under the Equivalence Check. Refused, naming each element, when one can't be (an Id clash, a
   * reference out of reach, Galaxy that can't be written). Returns the strings they need and what
   * they convert.
   */
  addAuthored(authored: AuthoredTriggers, { libraries, record }: { readonly libraries?: Readonly<Record<string, GameLibrary>>; readonly record?: CompileRecord }): CompiledBlueprintTriggers {
    if (!this.concepts) throw new Error("The concepts' triggers go in before the Blueprint's own");
    const kept = this.keptTriggers(record);
    const compiled = compileBlueprintTriggers(authored, this.concepts, { ...(libraries ? { libraries } : {}), ...(kept ? { kept } : {}) });
    this.authored = { input: authored, compiled };
    return compiled;
  }

  /**
   * Holds Kept triggers back (ADR-0014): switches off what starts each in the package's Triggers and
   * MapScript, and switches back on each call `previous` (the last compile's record) lists that no
   * hold keeps now. A hold on a Blueprint trigger is its body's, so it's left alone here.
   */
  hold(
    holds: readonly KeptHold[],
    { previous, compiled, blueprint }: { readonly previous: readonly KeptHoldEntry[]; readonly compiled: ReadonlySet<string>; readonly blueprint: ReadonlySet<string> },
  ): { readonly entries: readonly KeptHoldEntry[]; readonly notes: readonly string[] } {
    const held = applyKeptHolds(this.files.triggers!, this.files.script!, this.names(), holds, previous, compiled, blueprint);
    this.held = held;
    return held;
  }

  /** The Kept Triggers and MapScript with the holds in them, which the compile writes in place; undefined with no hold. */
  heldFiles(): { readonly triggers: string; readonly script: string } | undefined {
    return this.held;
  }

  /** The compile's own Triggers and MapScript, its concepts' and the Blueprint's elements, as they go in beside the Kept ones; undefined when it adds none. */
  compiled(): { readonly triggers: string; readonly script: string } | undefined {
    return this.authored?.compiled ?? this.concepts;
  }

  /** The concepts' names in TriggerStrings. */
  conceptNames(): Readonly<Record<string, string>> {
    return this.concepts?.names ?? {};
  }

  /** The Blueprint's elements by element key, which the splice writes where the package has them (one converted stays where the Editor had it). */
  placedKeys(): Set<string> {
    const authored = this.authored?.input;
    if (!authored) return new Set();
    return new Set([
      ...authored.triggers.map(({ trigger }) => `Trigger/${trigger.id}`),
      ...(authored.functions ?? []).map(({ fn }) => `FunctionDef/${fn.id}`),
      ...(authored.comments ?? []).map(({ comment }) => `Comment/${comment.id}`),
      ...(authored.variables ?? []).map((variable) => `Variable/${variable.id}`),
      ...authored.folders.map((folder) => `Category/${folder.id}`),
      ...(authored.presets ?? []).map(({ item }) => `Preset/${item.id}`),
      ...(authored.records ?? []).map(({ item }) => `Structure/${item.id}`),
      ...(authored.customScripts ?? []).map(({ item }) => `CustomScript/${item.id}`),
    ]);
  }

  /**
   * The model's items, each with its owner: the package's own items (Kept, or held when a hold
   * switched a call off in one), less those the last compile wrote, then the concepts' and the
   * Blueprint's (authored, or converted when it takes a Kept item's place).
   */
  elements(record?: CompileRecord): MapTriggerElement[] {
    const converted = new Set((this.authored?.compiled.converted ?? []).map(({ kind, id }) => recordedItemKey({ kind, id })));
    const placed = this.placedKeys();
    const compiled = recordedItemKeys(record?.entries ?? []);
    const heldTriggers = new Set((this.held?.entries ?? []).map((entry) => `Trigger/${entry.trigger}`));
    const out: MapTriggerElement[] = [];
    for (const [key, item] of libraryItems(this.files.triggers ?? "", this.scope)) {
      if (compiled.has(key) || converted.has(key) || placed.has(key) || !itemKind(item.type)) continue;
      out.push({ type: item.type, id: item.id, owner: heldTriggers.has(key) ? "held" : "kept" });
    }
    for (const item of triggerItems(this.concepts?.triggers ?? "", this.scope)) {
      const key = recordedItemKey(item);
      if (!placed.has(key)) out.push({ type: key.split("/")[0]!, id: item.id, owner: "concept" });
    }
    for (const key of placed) {
      const [type, id] = key.split("/") as [string, string];
      out.push({ type, id, owner: converted.has(key) ? "converted" : "authored" });
    }
    return out;
  }

  // ---- Value edits: a copy of a map (a capture copy, a test map) ---------------------------------

  /** The model with the custom script `custom` in its Triggers and, when it has one, its MapScript, replacing any of the same id. */
  withCustomScript(custom: CustomScript): MapTriggers {
    return new MapTriggers(
      {
        ...this.files,
        triggers: withCustomScript(this.files.triggers, custom.id, custom.script, custom.init),
        script: this.files.script === undefined ? undefined : withCustomScriptInMapScript(this.files.script, custom.id, custom.script, custom.init),
      },
      this.scope,
    );
  }

  /**
   * The model with no triggers: an empty Triggers, and a map script with no triggers, named for
   * `mapName`. With `keepLibraries`, the script loads the libraries the package's did, so test code
   * can call the map's mods.
   */
  cleared(mapName: string, { keepLibraries = false }: { readonly keepLibraries?: boolean } = {}): MapTriggers {
    const empty = writeMapScript({ mapName, triggers: { variables: [], triggers: [] } });
    let script = empty;
    if (keepLibraries) {
      const lf = empty.replace(/\r\n/g, "\n");
      const toInitLibs = /^[\s\S]*?\nvoid InitLibs \(\) \{[\s\S]*?\n\}\n/;
      const head = toInitLibs.exec(this.files.script?.replace(/\r\n/g, "\n") ?? "");
      const own = toInitLibs.exec(lf);
      script = head && own ? head[0] + lf.slice(own[0].length) : lf;
    }
    return new MapTriggers({ ...this.files, triggers: undefined, script }, this.scope);
  }

  /** Writes the model's Triggers and MapScript (where it has one) into the package at `root`, through `write` when given. */
  async saveTo(root: string, write: (file: string, content: string) => Promise<void> = (file, content) => writeFile(file, content)): Promise<void> {
    await write(path.join(root, TRIGGERS), this.files.triggers ?? EMPTY_TRIGGERS);
    if (this.files.script !== undefined) await write(path.join(root, MAP_SCRIPT), this.files.script);
  }

  // ---- Saving the compile against its record -----------------------------------------------------

  /**
   * Whether Triggers and MapScript.galaxy are spliced: the package's Triggers has items the record
   * doesn't list (Kept triggers, variables, categories), or is Kept Content itself, a file no
   * compile has written into (an imported map's, even with an empty Root). compile_cutscene's
   * play-from-start script isn't a Kept item: the compile drops it, as it always has.
   */
  private splicing(ctx: SaveContext): Promise<boolean> {
    this.splicingTriggers ??= (async () => {
      if (!ctx.previous) return false;
      const existing = await ctx.existing(TRIGGERS);
      if (existing === undefined) return false;
      if (!ctx.recordedFile(TRIGGERS) && !this.splicedBefore(ctx, TRIGGERS)) return true;
      // A mod's library the package had Kept stays spliced: the Editor may add to it, and writing it whole would reorder what the splice placed.
      if (this.scope.library !== undefined && !ctx.recordedFile(TRIGGERS)) return true;
      // A kept trigger or global stays as the Editor has it, even one the author deleted there.
      if (ctx.kept.some((entry) => isSplicedKind(entry.kind))) return true;
      return keptItems(existing, this.previousKeys(ctx), this.scope).length > 0;
    })();
    return this.splicingTriggers;
  }

  /** Whether the previous compile spliced `file` (it recorded triggers or Galaxy blocks, but not the file whole). */
  splicedBefore(ctx: Pick<SaveContext, "previous" | "recordedFile">, file: string): boolean {
    return !ctx.recordedFile(file) && (ctx.previous?.entries ?? []).some((entry) => (file === MAP_SCRIPT ? entry.kind === "galaxy-block" : isSplicedKind(entry.kind)));
  }

  /** The items the previous compile wrote in Triggers, by element key, and compile_cutscene's play-from-start script. */
  private previousKeys(ctx: SaveContext): Set<string> {
    return recordedItemKeys(ctx.previous?.entries ?? []).add(PLAY_SCRIPT_KEY);
  }

  /**
   * Triggers, saved: `content` (the compile's own, or none when it writes none now) spliced in
   * beside the Kept items, else written whole. Either way the record lists each Compiled item, by
   * its kind and element Id, with a fingerprint of its XML. A Kept item the compile now writes is
   * converted: told to the Equivalence Check, then replaced like a Compiled one.
   */
  async saveTriggers(ctx: SaveContext, content: string | undefined): Promise<MergedFile> {
    if (await this.splicing(ctx)) {
      const previous = this.previousKeys(ctx);
      const skip = recordedItemKeys(ctx.kept);
      const existing = (await ctx.existing(TRIGGERS))!;
      if (ctx.convert && content !== undefined) {
        const kept = triggerItemTexts(existing, this.scope);
        // Only an item the compile writes: a category of the compile's may file a Kept one, by its line alone.
        const written = new Set(triggerItems(content, this.scope).map(recordedItemKey));
        for (const [key, item] of triggerItemTexts(content, this.scope)) {
          const was = kept.get(key);
          const name = `${itemKind(item.type)}:${item.id}`;
          if (!was || !written.has(key) || previous.has(key) || skip.has(key) || !ctx.convertsKept(name)) continue;
          ctx.convert(name, was.text, item.text);
          previous.add(key);
        }
      }
      const { content: spliced, items } = spliceTriggers(existing, content, previous, skip, this.scope, this.placedKeys());
      this.splicedTriggers = spliced;
      return { content: spliced, entries: items };
    }
    if (content === undefined) return { content: undefined, entries: [] };
    // Written whole over a file the last compile spliced, now that no Kept trigger is left in it.
    const whole = await ctx.whole(TRIGGERS, content, this.splicedBefore(ctx, TRIGGERS));
    return { content: whole.content, entries: [...whole.entries, ...triggerItems(content, this.scope)] };
  }

  /**
   * MapScript.galaxy, saved after Triggers: spliced when Triggers is, keeping the Editor's Galaxy
   * for every Kept element, else written whole. Either way the record lists the Compiled blocks,
   * so a later splice finds them even in a script the Editor has saved since. A Kept element's
   * Galaxy the compile now writes is converted: told to the Equivalence Check, then replaced.
   */
  async saveMapScript(ctx: SaveContext, content: string | undefined): Promise<MergedFile> {
    const saved = await this.mergeMapScript(ctx, content);
    this.savedScript = saved.content ?? (await ctx.existing(MAP_SCRIPT));
    return saved;
  }

  private async mergeMapScript(ctx: SaveContext, content: string | undefined): Promise<MergedFile> {
    // A script the author kept (the Editor's change to the whole file) stays as the Editor saved it.
    if (ctx.keptFile(MAP_SCRIPT)) return { content: await ctx.existing(MAP_SCRIPT), entries: [] };
    if (await this.splicing(ctx)) {
      const existing = withoutCustomScriptInMapScript((await ctx.existing(MAP_SCRIPT)) ?? "", PLAY_SCRIPT_ID);
      if (!existing) throw new Error("The Map Package has Kept triggers but no MapScript.galaxy: save the map in the Editor so it writes one, then compile again");
      const previous = (ctx.previous?.entries ?? []).flatMap((entry) => (entry.kind === "galaxy-block" ? [entry.id] : []));
      if (ctx.convert && content !== undefined) {
        for (const block of sharedBlocks(existing, content)) {
          const name = `galaxy:${MAP_SCRIPT}:${block.id}`;
          if (previous.includes(block.id) || !ctx.convertsKept(name)) continue;
          ctx.convert(name, block.kept, block.compiled);
          previous.push(block.id);
        }
      }
      const order = this.splicedTriggers === undefined ? [] : triggerTreeScriptNames(this.splicedTriggers, await ctx.treeStrings());
      const { content: spliced, blocks } = spliceMapScript(existing, content, previous, ctx.keptScript, order);
      return { content: spliced, entries: blocks.map((block) => ({ kind: "galaxy-block", ...block })) };
    }
    if (content === undefined) return { content: undefined, entries: [] };
    const whole = await ctx.whole(MAP_SCRIPT, content, this.splicedBefore(ctx, MAP_SCRIPT));
    return { content: whole.content, entries: [...whole.entries, ...scriptBlocks(content).map((block) => ({ kind: "galaxy-block" as const, ...block }))] };
  }

  /** The map script as saved, Kept parts and all, or as the package has it; undefined before saveMapScript, or with none. */
  savedMapScript(): string | undefined {
    return this.savedScript;
  }
}

// ---- A mod library's Galaxy, spliced as text --------------------------------------------------------

const RULE = "//--------------------------------------------------------------------------------------------------";

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * `script` with each function's definition in place of the Editor's (or, for one it lacks, at the
 * end of its Functions section, where the Editor puts a function last in Root).
 */
export function spliceDefinitions(script: string, definitions: readonly { readonly name: string; readonly definition: string }[]): string {
  const eol = script.includes("\r\n") ? "\r\n" : "\n";
  let out = script;
  for (const { name, definition } of definitions) {
    const text = `${definition.replace(/\n/g, eol)}${eol}`;
    const span = definitionSpan(out, name);
    if (span) {
      out = out.slice(0, span.start) + text + out.slice(span.end);
      continue;
    }
    const triggers = out.search(/^\/\/ Triggers\r?$/m);
    if (triggers < 0) throw new Error(`The library's Galaxy has no "// Triggers" line to add ${name} before: save the mod in the Editor so it writes one`);
    out = `${out.slice(0, triggers)}${text}${eol}${out.slice(triggers)}`;
  }
  return out;
}

/** `script` without the definitions of `names`, each with the blank line the Editor leaves after it. */
export function removeDefinitions(script: string, names: readonly string[]): string {
  let out = script;
  for (const name of names) {
    const span = definitionSpan(out, name);
    if (!span) continue;
    const blank = /^[ \t]*\r?\n/.exec(out.slice(span.end));
    out = out.slice(0, span.start) + out.slice(span.end + (blank ? blank[0].length : 0));
  }
  return out;
}

/** `header` without the declarations of `names`. */
export function removeDeclarations(header: string, names: readonly string[]): string {
  let out = header;
  for (const name of names) {
    const span = declarationSpan(out, name);
    if (span) out = out.slice(0, span.start) + out.slice(span.end);
  }
  return out;
}

/** `header` with each function's declaration in place of the Editor's, or at the end of its Function Declarations. */
export function spliceDeclarations(header: string, declarations: readonly { readonly name: string; readonly declaration: string }[]): string {
  const eol = header.includes("\r\n") ? "\r\n" : "\n";
  let out = header;
  for (const { name, declaration } of declarations) {
    const span = declarationSpan(out, name);
    if (span) {
      out = out.slice(0, span.start) + declaration + eol + out.slice(span.end);
      continue;
    }
    const next = out.search(/^\/\/ Trigger Declarations\r?$/m);
    if (next < 0) throw new Error(`The library's header has no "// Trigger Declarations" line to add ${name} before: save the mod in the Editor so it writes one`);
    // Before the blank line that ends Function Declarations.
    const before = out.slice(0, next).replace(/(\r?\n)+$/, "");
    out = `${before}${eol}${declaration}${eol}${eol}${out.slice(next)}`;
  }
  return out;
}

/**
 * `script`, the library `library`'s Galaxy, with each custom script's text in its Custom Script
 * section as the Editor writes it there: under a ruled "Custom Script: <name>" heading, then a
 * blank line. One the script already has, by name, is replaced; a new one goes after the others,
 * the section opening before Presets when the library has none. The blocks named in `removed` go
 * first: scripts the last compile wrote and this one doesn't, or wrote under another name.
 *
 * As the Editor does, a section with a block in it ends with the library's InitCustomScript, which
 * InitLib calls between InitVariables and InitTriggers; a section left with none goes, with its
 * InitCustomScript and the call, when that calls nothing.
 */
export function spliceCustomScripts(script: string, library: string, customScripts: readonly Pick<LibraryCustomScript, "id" | "name" | "script">[], removed: readonly string[] = []): string {
  const eol = script.includes("\r\n") ? "\r\n" : "\n";
  const lib = escapeRegExp(library);
  let out = script;
  /** The line after the section's last block: the library's InitCustomScript, or Presets (Functions) when it has none. */
  const sectionEnds = `void lib${lib}_InitCustomScript \\(.*|// Presets|// Functions`;
  const sectionEnd = (from: number): number => {
    const next = new RegExp(`^(?:${sectionEnds})\\r?$`, "m").exec(out.slice(from));
    if (!next) throw new Error(`The library's Galaxy has no "// Presets", "// Functions" or lib${library}_InitCustomScript line to end its Custom Script section at: save the mod in the Editor so it writes them`);
    return from + next.index;
  };
  /** Where the block named `name` is: its heading, to the next block's heading or the section's end. */
  const blockSpan = (name: string): { readonly start: number; readonly end: number } | undefined => {
    const heading = new RegExp(`^${escapeRegExp(RULE)}\\r?\\n// Custom Script: ${escapeRegExp(name)}\\r?\\n${escapeRegExp(RULE)}\\r?\\n`, "m").exec(out);
    if (!heading) return undefined;
    const after = heading.index + heading[0].length;
    const next = new RegExp(`^(?:${escapeRegExp(RULE)}|${sectionEnds})\\r?$`, "m").exec(out.slice(after));
    return { start: heading.index, end: next ? after + next.index : out.length };
  };
  for (const name of removed) {
    const span = blockSpan(name);
    if (span) out = out.slice(0, span.start) + out.slice(span.end);
  }
  for (const custom of customScripts) {
    const name = custom.name ?? custom.id;
    const block = [RULE, `// Custom Script: ${name}`, RULE, ...custom.script.replace(/\s+$/, "").split(/\r?\n/), "", ""].join(eol);
    const span = blockSpan(name);
    if (span) {
      out = out.slice(0, span.start) + block + out.slice(span.end);
      continue;
    }
    const section = /^\/\/ Custom Script\r?$/m.exec(out);
    const at = sectionEnd(section ? section.index : 0);
    out = out.slice(0, at) + (section ? "" : `// Custom Script${eol}`) + block + out.slice(at);
  }
  return customScriptInit(out, library, eol);
}

/**
 * `script` with its Custom Script section's InitCustomScript as the Editor writes it: when the
 * section has a block, an InitCustomScript after the blocks (empty, unless the package has one)
 * and its call in InitLib; when it has none, no section, and no InitCustomScript that calls nothing.
 */
function customScriptInit(script: string, library: string, eol: string): string {
  const lib = escapeRegExp(library);
  const section = /^\/\/ Custom Script\r?\n/m.exec(script);
  if (!section) return script;
  const from = section.index + section[0].length;
  const end = new RegExp(`^(?:void lib${lib}_InitCustomScript \\(.*|// Presets|// Functions)\\r?$`, "m").exec(script.slice(from));
  if (!end) return script;
  const sectionEnd = from + end.index;
  const blocks = script.slice(from, sectionEnd);
  const hasInit = script.startsWith(`void lib${library}_InitCustomScript (`, sectionEnd);
  const call = new RegExp(`^ {4}lib${lib}_InitCustomScript\\(\\);\\r?\\n`, "m");
  if (/^\/\/ Custom Script: /m.test(blocks)) {
    if (hasInit) return script;
    const out = `${script.slice(0, sectionEnd)}void lib${library}_InitCustomScript () {${eol}}${eol}${eol}${script.slice(sectionEnd)}`;
    return call.test(out) ? out : withInitCall(out, library, eol);
  }
  // No block left: the section goes, with an InitCustomScript that calls nothing and its call.
  if (blocks.trim() !== "") return script;
  const empty = new RegExp(`^void lib${lib}_InitCustomScript \\(\\) \\{\\r?\\n\\}\\r?\\n(?:\\r?\\n)?`).exec(script.slice(sectionEnd));
  if (hasInit && !empty) return script;
  return (script.slice(0, section.index) + script.slice(sectionEnd + (empty ? empty[0].length : 0))).replace(call, "");
}

/** `script` with InitLib calling the library's InitCustomScript where the Editor does: after InitVariables (InitLibraries), before InitTriggers. */
function withInitCall(script: string, library: string, eol: string): string {
  const lib = escapeRegExp(library);
  const initLib = new RegExp(`^void lib${lib}_InitLib \\(\\) \\{\\r?$`, "m").exec(script);
  if (!initLib) return script;
  const closing = /^\}\r?$/m.exec(script.slice(initLib.index));
  const body = script.slice(initLib.index, closing ? initLib.index + closing.index : script.length);
  const line = (name: string): RegExpExecArray | null => new RegExp(`^ {4}lib${lib}_${name}\\(\\);\\r?\\n`, "m").exec(body);
  const before = line("InitVariables") ?? line("InitLibraries");
  const triggers = line("InitTriggers");
  const at = before ? before.index + before[0].length : triggers?.index;
  if (at === undefined) return script;
  const where = initLib.index + at;
  return `${script.slice(0, where)}    lib${library}_InitCustomScript();${eol}${script.slice(where)}`;
}
