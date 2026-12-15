// The map triggers model (ADR-0032): a package's Triggers and MapScript.galaxy opened once into
// elements, the Kept ones as the package has them, beside the GUI Body elements a compile or a tool
// adds, each tagged with its owner. Callers add, replace, remove or hold elements, then save: the
// XML is written once and the MapScript once, through the one engine (triggers-xml.ts for the
// concepts' lowered GUI Bodies, the Kept renderer for the Blueprint's, ADR-0026).
//
// Its editors: the compile's triggers section (concepts, the Blueprint's own triggers, holds on
// Kept ones, spliced in beside the Kept elements against the compile record, a converted one in
// place of its Kept original under the Equivalence Check), the capture copy recipe and
// build_test_map (a custom script added, or the map's triggers cleared), tune_kept_trigger (a Kept
// element's parameter set, call removed or copied, and its Galaxy section rewritten) and
// convert_triggers (the Kept elements read, as items, element trees and Galaxy blocks).
//
// It reads a map's Triggers into elements (trigger-elements.ts) and its MapScript.galaxy into
// sections (map-script-elements.ts), and saves by splicing the compile's elements and Galaxy in on
// them (ADR-0010). A mod library's Galaxy is spliced as text: the helpers for it are at the end.

import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import type { CompileRecord, CompileRecordEntry, KeptEntry } from "../domain/compile-record.js";
import type { LibraryCustomScript } from "../domain/library-interface.js";
import { declarationSpan, definitionSpan, type GameLibrary } from "../mods/library-galaxy.js";
import { stringTable } from "../mods/library-xml.js";
import type { XmlNode } from "../util/xml.js";
import { type AuthoredTriggers, blueprintTriggerLibraries, compileBlueprintTriggers, type CompiledBlueprintTriggers, type KeptTriggers } from "./blueprint-triggers.js";
import { PLAY_SCRIPT_ID, withCustomScript, withCustomScriptInMapScript, withoutCustomScriptInMapScript } from "./custom-script.js";
import { applyKeptHolds, type KeptHold, type KeptHoldEntry } from "./kept-holds.js";
import { galaxyIdentifier, type TriggerDocument } from "./trigger-model.js";
import { child, elementKey, elementOf, referenced, triggerStringNames, type TriggersFile, type TriggerXmlElement } from "./triggers-file.js";
import { triggerTreeScriptNames } from "./trigger-script-names.js";
import { type GalaxyBlock, MapScriptElements } from "./map-script-elements.js";
import { isSplicedKind, itemKind, recordedItemKey, recordedItemKeys, type SplicedItem, TriggerElements, type TriggersScope } from "./trigger-elements.js";
import { writeTriggersXml } from "./triggers-xml.js";
import { writeMapScript } from "./write-map-script.js";
import { triggerNameStrings } from "./write-trigger-strings.js";

export { editorForm, type GalaxyBlock, MapScriptElements } from "./map-script-elements.js";
export { compileFolderText, isSplicedEntry, isSplicedKind, ITEM_LINE, itemKind, recordedItemKey, recordedItemKeys, type SplicedItem, type SplicedKind, TriggerElements, type TriggersScope } from "./trigger-elements.js";

/** The Kept items of `scope`'s list in `triggers` (TriggerElements.keptItems). */
export const keptItems = (triggers: string | TriggerElements, compiled: ReadonlySet<string>, scope: TriggersScope = {}): { readonly type: string; readonly id: string }[] => TriggerElements.of(triggers).keptItems(compiled, scope);
/** Each item of `scope`'s list in `triggers` a splice writes, with its whole XML (TriggerElements.itemTexts). */
export const triggerItemTexts = (triggers: string | TriggerElements, scope: TriggersScope = {}): Map<string, { readonly type: string; readonly id: string; readonly text: string }> => TriggerElements.of(triggers).itemTexts(scope);
/** Each item `triggers` files in Root or a folder, with the elements it owns (TriggerElements.items). */
export const libraryItems = (triggers: string | TriggerElements, scope: TriggersScope = {}): ReturnType<TriggerElements["items"]> => TriggerElements.of(triggers).items(scope);
/** Each Compiled item `triggers` holds, with its fingerprint (TriggerElements.compiledItems). */
export const triggerItems = (triggers: string | TriggerElements, scope: TriggersScope = {}): SplicedItem[] => TriggerElements.of(triggers).compiledItems(scope);

/** `existing` (a package's Triggers) with the previous compile's items taken out and `generated`'s put in (TriggerElements.splice). */
export function spliceTriggers(
  existing: string,
  generated: string | undefined,
  previous: ReadonlySet<string>,
  skip: ReadonlySet<string> = new Set(),
  scope: TriggersScope = {},
  inPlace: ReadonlySet<string> = new Set(),
): { readonly content: string; readonly items: SplicedItem[] } {
  const { elements, items } = TriggerElements.parse(existing).splice(generated === undefined ? undefined : TriggerElements.parse(generated), previous, skip, scope, inPlace);
  return { content: elements.write(), items };
}

/** `existing` (the Editor's MapScript.galaxy) with the previous compile's blocks taken out and `generated`'s put in (MapScriptElements.splice). */
export function spliceMapScript(existing: string, generated: string | undefined, previous: readonly string[], skip: ReadonlySet<string> = new Set(), order: readonly (readonly string[])[] = []): { readonly content: string; readonly blocks: GalaxyBlock[] } {
  const { elements, blocks } = MapScriptElements.parse(existing).splice(generated === undefined ? undefined : MapScriptElements.parse(generated), previous, skip, order);
  return { content: elements.write(), blocks };
}
/** The blocks of a whole script the compile wrote (MapScriptElements.recordedBlocks). */
export const scriptBlocks = (script: string): GalaxyBlock[] => MapScriptElements.parse(script).recordedBlocks();
/** Where a Kept trigger's or function's Galaxy is in `script` (MapScriptElements.keptSpan). */
export const keptElementSpan = (script: string, name: string): { readonly start: number; readonly end: number } | undefined => MapScriptElements.parse(script).keptSpan(name);

/** The package's files the model reads, by their paths in the package. */
export const TRIGGERS = "Triggers";
export const MAP_SCRIPT = "MapScript.galaxy";
export const TRIGGER_STRINGS = "enUS.SC2Data/LocalizedData/TriggerStrings.txt";

/** A Triggers file with nothing in it, as the Editor saves a new map's. */
export const EMPTY_TRIGGERS = '<?xml version="1.0" encoding="utf-8"?>\r\n<TriggerData>\r\n    <Root>\r\n    </Root>\r\n</TriggerData>\r\n';

/** compile_cutscene's play-from-start script, by its element key: the compile drops it as its own. */
const PLAY_SCRIPT_KEY = elementKey("CustomScript", PLAY_SCRIPT_ID);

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

/** The form a Kept parameter's value has, which a tune sets it in: a preset, a placed object of its type, a trigger, a literal of its type, or another (`holds` says which). */
export type KeptParamForm =
  | { readonly form: "preset" }
  | { readonly form: "placed"; readonly type: string | undefined }
  | { readonly form: "trigger" }
  | { readonly form: "literal"; readonly type: string | undefined }
  | { readonly form: "other"; readonly holds: "a call" | "a variable" | "another form" };

/** A Kept parameter's new value, checked for its form: a preset, a placed object's Editor Id, a trigger's element Id, or a literal as Galaxy reads it (unencoded). */
export type KeptParamValue = { readonly preset: { readonly library: string; readonly id: string } } | { readonly placed: string } | { readonly trigger: string } | { readonly literal: string };

/** A line of a holder (a trigger's Event, Condition or Action, a call's FunctionCall) naming a call or comment, with the element it names and where the line is in Triggers. */
export type CallLine = { readonly holder: TriggerXmlElement; readonly tag: string; readonly element: TriggerXmlElement; readonly start: number; readonly end: number };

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

  private constructor(files: MapTriggerFiles, scope: TriggersScope, parsed: { readonly triggers?: TriggerElements; readonly script?: MapScriptElements } = {}) {
    this.files = files;
    this.scope = scope;
    this.parsed = { ...parsed };
  }

  /** The model of trigger files already read. */
  static of(files: MapTriggerFiles, scope: TriggersScope = {}): MapTriggers {
    return new MapTriggers(files, scope);
  }

  /** The model of a package whose triggers are the concepts' trigger `document` alone (addConcepts), its Triggers and MapScript written whole, the map script named for `mapName`. */
  static ofConcepts(document: TriggerDocument, mapName: string): MapTriggers {
    const written = new MapTriggers({}, {});
    written.addConcepts(document, { mapName });
    const model = new MapTriggers({ triggers: written.concepts!.triggers, script: written.concepts!.script }, {});
    model.concepts = written.concepts;
    return model;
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


  /** The Triggers as the package has it (with a value edit's changes), or undefined. */
  get triggers(): string | undefined {
    return this.files.triggers;
  }

  /** The MapScript.galaxy as the package has it (with a value edit's changes), or undefined. */
  get script(): string | undefined {
    return this.files.script;
  }

  /** The package's enUS TriggerStrings as it has it, or undefined. */
  get strings(): string | undefined {
    return this.files.strings;
  }

  /** The Editor's names of the package's elements, from its TriggerStrings, by `<Type>/<Id>`. */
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
    const kept = [...this.triggerElements().itemTexts(this.scope)].flatMap(([key, item]) => (compiled.has(key) ? [] : [item.text])).join("\n");
    return (sound) => kept.includes(`"${sound}"`) || kept.includes(`>${sound}<`);
  }


  // The package's files read into their elements once, on first use, and each view of them made once.
  private readonly parsed: { triggers?: TriggerElements; script?: MapScriptElements; nodes?: Map<string, XmlNode>; items?: ReturnType<typeof libraryItems> };

  /** The Triggers read into its elements (trigger-elements.ts). */
  triggerElements(): TriggerElements {
    return (this.parsed.triggers ??= TriggerElements.parse(this.files.triggers ?? ""));
  }

  /** Each other Triggers the model reads (the compile's, the package's as a save finds it), read into its elements once. */
  private readonly read = new Map<string, TriggerElements>();

  /** `text`, a whole Triggers file, read into its elements once: the package's, as opened, is triggerElements. */
  private elementsOf(text: string): TriggerElements {
    if (text === this.files.triggers) return this.triggerElements();
    const parsed = this.read.get(text) ?? TriggerElements.parse(text);
    this.read.set(text, parsed);
    return parsed;
  }

  /** The Triggers' map elements read into their tags, by type and Id (triggers-file.ts). */
  file(): TriggersFile {
    return this.triggerElements().file();
  }

  /** The MapScript.galaxy read into its sections (map-script-elements.ts). */
  scriptElements(): MapScriptElements {
    return (this.parsed.script ??= MapScriptElements.parse(this.files.script ?? ""));
  }

  /** The Triggers' elements as the library reader reads them (library-xml.ts), by `<type>/<id>`. */
  nodes(): Map<string, XmlNode> {
    return (this.parsed.nodes ??= this.triggerElements().xmlElements());
  }

  /** The items filed in Root or a folder of the model's scope, by element key, each with its folder and the elements it owns. */
  items(): ReturnType<typeof libraryItems> {
    return (this.parsed.items ??= this.triggerElements().items(this.scope));
  }

  /** The package's TriggerStrings by key (`Trigger/Name/<id>` …). */
  stringTable(): Map<string, string> {
    return stringTable(this.files.strings ?? "");
  }

  /** The map script's block `id`, as the MapScript splice names its blocks (`function:gf_<name>`, `variable:gv_<name>` …); undefined where the script has none. */
  scriptBlock(id: string): string | undefined {
    return this.scriptElements().block(id);
  }

  /** The section the Editor writes for a Kept trigger or function (by its Galaxy name, gt_ or gf_) in the map script; undefined where it has none. */
  keptSection(name: string): string | undefined {
    return this.scriptElements().keptSection(name);
  }

  /** The Param, FunctionCall and Comment elements `element` holds, nested, in the order it reaches them. */
  heldBy(element: TriggerXmlElement): TriggerXmlElement[] {
    const file = this.file();
    const found = new Map<string, TriggerXmlElement>();
    const visit = (holder: TriggerXmlElement): void => {
      for (const node of holder.children) {
        // Calls, comments and parameters; references to functions, variables and triggers aren't held.
        if (!["Param", "FunctionCall", "Comment"].includes(node.attrs.Type ?? "")) continue;
        const nested = referenced(file, node);
        if (!nested || found.has(elementKey(nested.type, nested.id))) continue;
        found.set(elementKey(nested.type, nested.id), nested);
        visit(nested);
      }
    };
    visit(element);
    return [...found.values()];
  }

  /** A Kept trigger or function (`type`, `id`) and the elements its body holds. */
  keptBody(type: string, id: string): { readonly root: TriggerXmlElement; readonly inside: TriggerXmlElement[] } {
    const root = elementOf(this.file(), type, id);
    if (!root) throw new Error(`Triggers has no ${type} ${id}`);
    return { root, inside: this.heldBy(root) };
  }

  /** The form a Param's value has. */
  paramForm(param: TriggerXmlElement): KeptParamForm {
    const type = child(param, "ValueType")?.attrs.Type;
    if (child(param, "Preset") ?? (child(param, "ValueElement")?.attrs.Type === "Preset" ? child(param, "ValueElement") : undefined)) return { form: "preset" };
    if (child(param, "ValueId") && type !== "abilcmd") return { form: "placed", type };
    if (type === "trigger" && child(param, "ValueElement")) return { form: "trigger" };
    if (!child(param, "Value")) return { form: "other", holds: child(param, "FunctionCall") ? "a call" : child(param, "Variable") ? "a variable" : "another form" };
    return { form: "literal", type };
  }

  /**
   * The first line in `holders` (a trigger's Action, a body's or block's FunctionCall) that names a
   * call or comment `id` of one of `types` and that `accept` takes. In an older map a comment and a
   * call can share an Id, so each line is tried.
   */
  callLine(holders: readonly TriggerXmlElement[], id: string, types: readonly string[] = ["FunctionCall", "Comment"], accept: (line: CallLine) => boolean = () => true): CallLine | undefined {
    const file = this.file();
    const pattern = new RegExp(`^ +<(Action|Condition|Event|FunctionCall) Type="(${types.join("|")})" Id="${id}"/>\\r?\\n`, "gm");
    for (const holder of holders) {
      for (const match of file.text.slice(holder.start, holder.end).matchAll(pattern)) {
        const element = elementOf(file, match[2]!, id);
        const line = element && { holder, tag: match[1]!, element, start: holder.start + match.index, end: holder.start + match.index + match[0].length };
        if (line && accept(line)) return line;
      }
    }
    return undefined;
  }

  /** A fresh element Id, derived from `seed`, that no element of the Triggers has yet, of any type, nor `taken`, as the Editor numbers them; added to `taken`. */
  freshId(taken: Set<string>, seed: string): string {
    const { ids } = this.file();
    for (let turn = 0; ; turn++) {
      const id = createHash("sha256").update(`${seed}#${turn}`).digest("hex").slice(0, 8).toUpperCase();
      if (!ids.has(id) && !taken.has(id)) {
        taken.add(id);
        return id;
      }
    }
  }

  /** The model with the Param `param`'s value set to `value`, in the form it has (paramForm); every other line as it was. */
  withParam(param: TriggerXmlElement, value: KeptParamValue): MapTriggers {
    return this.withTriggers(this.triggerElements().edited(new Map([[param, paramText(this.file(), param, value)]])));
  }

  /** The model without the call or comment `line` names: its line, and its element with every element it holds, which are returned. */
  withoutCall(line: CallLine): { readonly model: MapTriggers; readonly elements: readonly TriggerXmlElement[] } {
    const elements = [line.element, ...this.heldBy(line.element)];
    const edits = new Map<TriggerXmlElement, string | undefined>([[line.holder, cut(this.file(), line.holder, line, "")], ...elements.map((element) => [element, undefined] as const)]);
    return { model: this.withTriggers(this.triggerElements().edited(edits)), elements };
  }

  /**
   * The model with a copy of the call `line` names, its line after `after` (a line of the same
   * list) and its elements after the originals: each copied element under its new Id in `ids` (by
   * element key), every reference to one renamed, and the copied Params of `values` (by their old
   * Ids) set to their value.
   */
  withCallCopied(line: CallLine, after: CallLine, ids: ReadonlyMap<string, string>, values: ReadonlyMap<string, KeptParamValue> = new Map()): MapTriggers {
    const file = this.file();
    const source = line.element;
    const copied = [source, ...this.heldBy(source)];
    let blocks = "";
    for (const element of copied) {
      let body = file.text.slice(element.start, element.end).replace(/ Type="(\w+)" Id="([0-9A-F]{8})"/g, (match, type: string, old: string) => {
        const fresh = ids.get(elementKey(type, old));
        return fresh ? ` Type="${type}" Id="${fresh}"` : match;
      });
      const value = element.type === "Param" ? values.get(element.id) : undefined;
      if (value !== undefined) {
        const renamed = TriggerElements.parse(body).file();
        body = paramText(renamed, elementOf(renamed, "Param", ids.get(elementKey("Param", element.id))!)!, value);
      }
      blocks += body;
    }
    const last = copied.reduce((latest, element) => (element.end > latest.end ? element : latest));
    const fresh = ids.get(elementKey(source.type, source.id))!;
    const reference = file.text.slice(line.start, line.end).replace(source.id, () => fresh);
    // The reference after `after`, in its holder; the elements after the last of the copied ones.
    const holder = cut(file, after.holder, { start: after.end, end: after.end }, reference);
    return this.withTriggers(this.triggerElements().edited(new Map([[after.holder, holder]]), new Map([[last, blocks]])));
  }

  /** The model with the map script's section for the Kept trigger or function `name` (keptSection) replaced by `text`, in the script's line endings. */
  withKeptSection(name: string, text: string): MapTriggers {
    const edited = this.scriptElements().withKeptSection(name, text);
    if (!edited) throw new Error(`MapScript.galaxy has no ${name}`);
    return new MapTriggers({ ...this.files, script: edited.write() }, this.scope, { ...(this.parsed.triggers ? { triggers: this.parsed.triggers } : {}), script: edited });
  }

  /** The model with `triggers` as its Triggers, its MapScript as it is. */
  private withTriggers(triggers: TriggerElements): MapTriggers {
    return new MapTriggers({ ...this.files, triggers: triggers.write() }, this.scope, { triggers, ...(this.parsed.script ? { script: this.parsed.script } : {}) });
  }


  /**
   * The package's Triggers the Blueprint's own triggers are compiled beside, with its names and the
   * previous compile's items in it, which aren't Kept: none on a first compile, which writes the
   * file whole. Made once, so its elements are parsed once.
   */
  private keptTriggers(record: CompileRecord | undefined): KeptTriggers | undefined {
    if (!record || this.files.triggers === undefined) return undefined;
    if (this.keptOf?.record !== record) this.keptOf = { record, kept: { triggers: this.triggerElements(), names: this.names(), compiled: recordedItemKeys(record.entries) } };
    return this.keptOf.kept;
  }


  /**
   * Adds the concepts' trigger document, lowered to GUI Bodies: written once into Triggers by the
   * one XML writer and into MapScript by the engine, the libraries the Blueprint's own triggers
   * call (`authored`, added next) loaded with them.
   */
  addConcepts(document: TriggerDocument, { mapName, libraries, authored }: { readonly mapName: string; readonly libraries?: Readonly<Record<string, GameLibrary>>; readonly authored?: AuthoredTriggers }): void {
    this.concepts = {
      document,
      triggers: writeTriggersXml(document),
      script: writeMapScript({ mapName, triggers: document, ...(libraries ? { libraries } : {}), ...(authored ? { uses: [...blueprintTriggerLibraries(authored)] } : {}) }),
      names: triggerNameStrings(document),
    };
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
    const { triggers, script } = this.files;
    if (triggers === undefined || script === undefined) throw new Error(`The Map Package has no ${triggers === undefined ? "Triggers" : "MapScript.galaxy"} to hold Kept triggers in: save the map in the Editor so it writes one, then compile again`);
    const held = applyKeptHolds(this.triggerElements(), this.scriptElements(), this.names(), holds, previous, compiled, blueprint);
    this.held = held;
    // The package as the save finds it is the held one, its elements read already.
    this.read.set(held.triggers, held.elements.triggers);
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
    for (const [key, item] of this.items()) {
      if (compiled.has(key) || converted.has(key) || placed.has(key) || !itemKind(item.type)) continue;
      out.push({ type: item.type, id: item.id, owner: heldTriggers.has(key) ? "held" : "kept" });
    }
    for (const item of this.elementsOf(this.concepts?.triggers ?? "").compiledItems(this.scope)) {
      const key = recordedItemKey(item);
      if (!placed.has(key)) out.push({ type: key.split("/")[0]!, id: item.id, owner: "concept" });
    }
    for (const key of placed) {
      const [type, id] = key.split("/") as [string, string];
      out.push({ type, id, owner: converted.has(key) ? "converted" : "authored" });
    }
    return out;
  }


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

  /** The model with its map script, or, where the package has none, an empty one named for `mapName`. */
  withScript(mapName: string): MapTriggers {
    return this.files.script !== undefined ? this : new MapTriggers({ ...this.files, script: this.cleared(mapName).script }, this.scope);
  }

  /** Writes the model's Triggers and MapScript, each where it has one, into the package at `root`, through `write` when given. */
  async saveTo(root: string, write: (file: string, content: string) => Promise<void> = (file, content) => writeFile(file, content)): Promise<void> {
    if (this.files.triggers !== undefined) await write(path.join(root, TRIGGERS), this.files.triggers);
    if (this.files.script !== undefined) await write(path.join(root, MAP_SCRIPT), this.files.script);
  }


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
      return this.elementsOf(existing).keptItems(this.previousKeys(ctx), this.scope).length > 0;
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
      const existing = this.elementsOf((await ctx.existing(TRIGGERS))!);
      const generated = content === undefined ? undefined : this.elementsOf(content);
      if (ctx.convert && generated !== undefined) {
        const kept = existing.itemTexts(this.scope);
        // Only an item the compile writes: a category of the compile's may file a Kept one, by its line alone.
        const written = new Set(generated.compiledItems(this.scope).map(recordedItemKey));
        for (const [key, item] of generated.itemTexts(this.scope)) {
          const was = kept.get(key);
          const name = `${itemKind(item.type)}:${item.id}`;
          if (!was || !written.has(key) || previous.has(key) || skip.has(key) || !ctx.convertsKept(name)) continue;
          ctx.convert(name, was.text, item.text);
          previous.add(key);
        }
      }
      const { elements, items } = existing.splice(generated, previous, skip, this.scope, this.placedKeys());
      const spliced = elements.write();
      this.splicedTriggers = spliced;
      return { content: spliced, entries: items };
    }
    if (content === undefined) return { content: undefined, entries: [] };
    // Written whole over a file the last compile spliced, now that no Kept trigger is left in it.
    const whole = await ctx.whole(TRIGGERS, content, this.splicedBefore(ctx, TRIGGERS));
    return { content: whole.content, entries: [...whole.entries, ...this.elementsOf(content).compiledItems(this.scope)] };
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
      const text = withoutCustomScriptInMapScript((await ctx.existing(MAP_SCRIPT)) ?? "", PLAY_SCRIPT_ID);
      if (!text) throw new Error("The Map Package has Kept triggers but no MapScript.galaxy: save the map in the Editor so it writes one, then compile again");
      const previous = (ctx.previous?.entries ?? []).flatMap((entry) => (entry.kind === "galaxy-block" ? [entry.id] : []));
      const existing = MapScriptElements.parse(text);
      const generated = content === undefined ? undefined : MapScriptElements.parse(content);
      if (ctx.convert && generated !== undefined) {
        for (const block of existing.shared(generated)) {
          const name = `galaxy:${MAP_SCRIPT}:${block.id}`;
          if (previous.includes(block.id) || !ctx.convertsKept(name)) continue;
          ctx.convert(name, block.kept, block.compiled);
          previous.push(block.id);
        }
      }
      const order = this.splicedTriggers === undefined ? [] : triggerTreeScriptNames(this.splicedTriggers, await ctx.treeStrings());
      const { elements, blocks } = existing.splice(generated, previous, ctx.keptScript, order);
      return { content: elements.write(), entries: blocks.map((block) => ({ kind: "galaxy-block", ...block })) };
    }
    if (content === undefined) return { content: undefined, entries: [] };
    const whole = await ctx.whole(MAP_SCRIPT, content, this.splicedBefore(ctx, MAP_SCRIPT));
    return { content: whole.content, entries: [...whole.entries, ...MapScriptElements.parse(content).recordedBlocks().map((block) => ({ kind: "galaxy-block" as const, ...block }))] };
  }

  /** The map script as saved, Kept parts and all, or as the package has it; undefined before saveMapScript, or with none. */
  savedMapScript(): string | undefined {
    return this.savedScript;
  }
}

/** `element` of `file` as text with `span` (of the file, inside it) replaced by `text`. */
function cut(file: TriggersFile, element: TriggerXmlElement, span: { readonly start: number; readonly end: number }, text: string): string {
  return file.text.slice(element.start, span.start) + text + file.text.slice(span.end, element.end);
}

/** The Param `param` of `file` as text with its value set to `value`, in the form it has. */
function paramText(file: TriggersFile, param: TriggerXmlElement, value: KeptParamValue): string {
  const text = file.text.slice(param.start, param.end);
  // Replacers, so a `$` in the value is written as it is.
  const swap = (pattern: RegExp, replacement: string): string => text.replace(pattern, () => replacement);
  if ("preset" in value) {
    const { library, id } = value.preset;
    return child(param, "Preset")
      ? swap(/<Preset Type="PresetValue" Library="\w+" Id="[0-9A-F]{8}"\/>/, `<Preset Type="PresetValue" Library="${library}" Id="${id}"/>`)
      : swap(/<ValueElement Type="Preset" Library="\w+" Id="[0-9A-F]{8}"\/>/, `<ValueElement Type="Preset" Library="${library}" Id="${id}"/>`);
  }
  if ("placed" in value) return swap(/<ValueId Id="[^"]*"\/>/, `<ValueId Id="${value.placed}"/>`);
  if ("trigger" in value) return swap(/<ValueElement Type="Trigger" Id="[0-9A-F]{8}"\/>/, `<ValueElement Type="Trigger" Id="${value.trigger}"/>`);
  const encoded = value.literal.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  return swap(/<Value>[^<]*<\/Value>/, `<Value>${encoded}</Value>`);
}

// ---- A mod library's Galaxy, spliced as text. ----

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
