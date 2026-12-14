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
// It is the one module that reads a map's Triggers and MapScript.galaxy as text. The engines it
// saves through are in it too, after the class: the Triggers splice and the MapScript splice
// (ADR-0010). A mod library's Galaxy is spliced as text too: the helpers for it are at the end.

import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { type CompileRecord, type CompileRecordEntry, fingerprint, type KeptEntry } from "../domain/compile-record.js";
import type { LibraryCustomScript } from "../domain/library-interface.js";
import { declarationSpan, definitionSpan, type GameLibrary } from "../mods/library-galaxy.js";
import { mapElements, stringTable } from "../mods/library-xml.js";
import type { XmlNode } from "../util/xml.js";
import { type AuthoredTriggers, blueprintTriggerLibraries, compileBlueprintTriggers, type CompiledBlueprintTriggers, type KeptTriggers } from "./blueprint-triggers.js";
import { PLAY_SCRIPT_ID, withCustomScript, withCustomScriptInMapScript, withoutCustomScriptInMapScript } from "./custom-script.js";
import { applyKeptHolds, type KeptHold, type KeptHoldEntry } from "./kept-holds.js";
import { galaxyIdentifier, type TriggerDocument } from "./trigger-model.js";
import { child, elementKey, elementOf, readTriggersFile, referenced, triggerStringNames, type TriggersFile, type TriggerXmlElement } from "./triggers-file.js";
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
    const kept = [...triggerItemTexts(this.files.triggers, this.scope)].flatMap(([key, item]) => (compiled.has(key) ? [] : [item.text])).join("\n");
    return (sound) => kept.includes(`"${sound}"`) || kept.includes(`>${sound}<`);
  }


  // Reading the Kept elements: each view parsed once, on first use.
  private parsed: { file?: TriggersFile; nodes?: Map<string, XmlNode>; items?: ReturnType<typeof libraryItems> } = {};

  /** The Triggers read into its elements by type and Id (triggers-file.ts). */
  file(): TriggersFile {
    return (this.parsed.file ??= readTriggersFile(this.files.triggers ?? ""));
  }

  /** The Triggers' elements as the library reader reads them (library-xml.ts), by `<type>/<id>`. */
  nodes(): Map<string, XmlNode> {
    return (this.parsed.nodes ??= mapElements(this.files.triggers ?? ""));
  }

  /** The items filed in Root or a folder of the model's scope, by element key, each with its folder and the elements it owns. */
  items(): ReturnType<typeof libraryItems> {
    return (this.parsed.items ??= libraryItems(this.files.triggers ?? "", this.scope));
  }

  /** The package's TriggerStrings by key (`Trigger/Name/<id>` …). */
  stringTable(): Map<string, string> {
    return stringTable(this.files.strings ?? "");
  }

  /** The map script's block `id`, as the MapScript splice names its blocks (`function:gf_<name>`, `variable:gv_<name>` …); undefined where the script has none. */
  scriptBlock(id: string): string | undefined {
    return blockText(this.files.script ?? "", id);
  }

  /** The section the Editor writes for a Kept trigger or function (by its Galaxy name, gt_ or gf_) in the map script; undefined where it has none. */
  keptSection(name: string): string | undefined {
    const script = this.files.script ?? "";
    const span = keptElementSpan(script, name);
    return span && script.slice(span.start, span.end);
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
    const text = this.file().text;
    return this.withFiles({ triggers: text.slice(0, param.start) + paramText(this.file(), param, value) + text.slice(param.end) });
  }

  /** The model without the call or comment `line` names: its line, and its element with every element it holds, which are returned. */
  withoutCall(line: CallLine): { readonly model: MapTriggers; readonly elements: readonly TriggerXmlElement[] } {
    const elements = [line.element, ...this.heldBy(line.element)];
    const spans = [{ start: line.start, end: line.end }, ...elements].sort((a, b) => b.start - a.start);
    let text = this.file().text;
    for (const span of spans) text = text.slice(0, span.start) + text.slice(span.end);
    return { model: this.withFiles({ triggers: text }), elements };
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
        const renamed = readTriggersFile(body);
        body = paramText(renamed, elementOf(renamed, "Param", ids.get(elementKey("Param", element.id))!)!, value);
      }
      blocks += body;
    }
    const end = Math.max(...copied.map((element) => element.end));
    const fresh = ids.get(elementKey(source.type, source.id))!;
    const reference = file.text.slice(line.start, line.end).replace(source.id, () => fresh);
    // The reference after `after`, the elements after the copied ones; the later one first, so each index holds.
    const inserts = [{ at: after.end, text: reference }, { at: end, text: blocks }].sort((a, b) => b.at - a.at);
    return this.withFiles({ triggers: inserts.reduce((text, insert) => text.slice(0, insert.at) + insert.text + text.slice(insert.at), file.text) });
  }

  /** The model with the map script's section for the Kept trigger or function `name` (keptSection) replaced by `text`, in the script's line endings. */
  withKeptSection(name: string, text: string): MapTriggers {
    const script = this.files.script ?? "";
    const span = keptElementSpan(script, name);
    if (!span) throw new Error(`MapScript.galaxy has no ${name}`);
    const eol = script.includes("\r\n") ? "\r\n" : "\n";
    return this.withFiles({ script: script.slice(0, span.start) + text.replace(/\r?\n/g, eol) + script.slice(span.end) });
  }

  private withFiles(files: MapTriggerFiles): MapTriggers {
    return new MapTriggers({ ...this.files, ...files }, this.scope);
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
    const held = applyKeptHolds(triggers, script, this.names(), holds, previous, compiled, blueprint);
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

// ---- The Triggers splice ----
//
// Splices Compiled triggers and variables into a Triggers file that has Kept ones (ADR-0010).
//
// The Editor writes Triggers as a Root list of items (triggers, variables, categories) followed by
// one flat list of elements, each a trigger, variable, category, function call or parameter, tied
// together by Id. A Compiled trigger or variable is its Root item and every function call and
// parameter it reaches. The splice removes the previous compile's, by the record's ids, and adds
// the new ones: their items at the end of Root, their elements at the end of the file. Every line
// the Editor wrote for Kept Content stays as it was.
//
// A custom trigger library is the same list inside a `<Library Id>` block, its item lines and
// references naming the library. The caller says which list it splices (TriggersScope): a map's
// own, outside every library it embeds, or a mod's library, by its Id. Nothing outside that list is
// read or written.
//
// An element is known by its type and Id together, as the Triggers reader knows it: an older
// Editor save numbers each type apart, so a Kept global and a Kept call can share an Id.

type Span = { readonly start: number; readonly end: number };
type XmlElement = Span & { readonly type: string; readonly id: string; readonly text: string };
type RootItem = Span & { readonly type: string; readonly id: string };

/** A Compiled trigger, variable or library function written by a splice, and the fingerprint of all its XML. */
export type SplicedItem = { readonly kind: SplicedKind; readonly id: string; readonly fingerprint: string };
export type SplicedKind = "trigger" | "variable" | "function" | "category" | "preset" | "structure" | "comment" | "custom-script";

/**
 * The item types a splice writes, by the record kind each is: a mod's library's functions,
 * categories (trigger folders), preset types, structures, comments and custom script as well as
 * triggers and globals.
 */
const ITEM_KINDS: Readonly<Record<string, SplicedKind>> = {
  Trigger: "trigger",
  Variable: "variable",
  FunctionDef: "function",
  Category: "category",
  Preset: "preset",
  Structure: "structure",
  Comment: "comment",
  CustomScript: "custom-script",
};
/** The record kind of an item type (Trigger, Variable, FunctionDef), or undefined for one a splice doesn't write. */
export const itemKind = (type: string): SplicedKind | undefined => ITEM_KINDS[type];
const ITEM_TYPES = Object.fromEntries(Object.entries(ITEM_KINDS).map(([type, kind]) => [kind, type])) as Readonly<Record<SplicedKind, string>>;
/**
 * The element key (type and Id, as elementKey has it) of an item a record names by its kind and Id:
 * how a splice and the maps here know it, since an older save gives a Trigger and a Variable one Id.
 */
export const recordedItemKey = (entry: { readonly kind: SplicedKind; readonly id: string }): string => elementKey(ITEM_TYPES[entry.kind], entry.id);
/** The element keys (recordedItemKey) of the Triggers items `entries` name, a record's or its kept list's: of `kinds` only, when given. */
export const recordedItemKeys = (entries: readonly (CompileRecordEntry | KeptEntry)[], kinds?: readonly SplicedKind[]): Set<string> =>
  new Set(entries.flatMap((entry) => (isSplicedEntry(entry) && (kinds === undefined || kinds.includes(entry.kind)) ? [recordedItemKey(entry)] : [])));
/** Whether a record kind is one a Triggers splice writes: a trigger, a global or a library function. */
export const isSplicedKind = (kind: string): kind is SplicedKind => Object.values(ITEM_KINDS).includes(kind as SplicedKind);
/** Whether a record entry is one a Triggers splice writes, by its kind. */
export const isSplicedEntry = <Entry extends { readonly kind: string }>(entry: Entry): entry is Extract<Entry, { readonly kind: SplicedKind }> => isSplicedKind(entry.kind);

/** The elements that belong to the item that references them: calls, comments and parameters, never another item. */
const OWNED_TYPES = new Set(["FunctionCall", "Param", "Comment"]);
/** What a library function owns beside its calls: its parameter definitions, block slots and local variables. */
const FUNCTION_OWNED = new Set(["ParamDef", "SubFuncType", "Variable"]);
/** What an item owns beside calls, comments and parameters, by its type: a trigger its local variables, a preset type its values, a structure its members. */
const ITEM_OWNED: Readonly<Record<string, ReadonlySet<string>>> = { Trigger: new Set(["Variable"]), FunctionDef: FUNCTION_OWNED, Preset: new Set(["PresetValue"]), Structure: new Set(["Variable"]) };

/** An item line, in Root or a folder; a library's names the library. */
export const ITEM_LINE = (): RegExp => /^[ \t]*<Item Type="([^"]+)"(?: Library="[^"]*")? Id="([^"]+)"\/>/gm;

/**
 * Which trigger list of a Triggers file a splice works on: a map's own (no library, the default),
 * outside every library the map embeds, or the custom library `library`, a mod's.
 */
export type TriggersScope = { readonly library?: string | undefined };

/** Each `<Library Id>` block of `xml`: from its opening line, past its opening tag (inner), to its closing line (a self-closing one is empty). */
function libraryBlocks(xml: string): (Span & { readonly id: string; readonly inner: number })[] {
  const out: (Span & { id: string; inner: number })[] = [];
  for (const match of xml.matchAll(/^[ \t]*<Library Id="([^"]+)"(\/?)>/gm)) {
    const inner = match.index! + match[0].length;
    const close = match[2] === "/" ? 0 : xml.slice(inner).search(/^[ \t]*<\/Library>/m);
    out.push({ id: match[1]!, start: match.index!, inner, end: close < 0 ? xml.length : inner + close });
  }
  return out;
}

/** Whether an index of `xml` is in `scope`'s part of it: outside every library for a map's own list, else inside that library. */
function region(xml: string, scope: TriggersScope): (index: number) => boolean {
  const blocks = libraryBlocks(xml);
  if (scope.library === undefined) return (index) => !blocks.some((block) => index >= block.start && index < block.end);
  const block = blocks.find((each) => each.id === scope.library);
  return (index) => block !== undefined && index >= block.inner && index < block.end;
}

/** The index of the first match of `pattern` (global) inside `scope`'s part of `xml`, or -1. */
function searchIn(xml: string, pattern: RegExp, scope: TriggersScope): number {
  const contains = region(xml, scope);
  for (const match of xml.matchAll(pattern)) if (contains(match.index!)) return match.index!;
  return -1;
}

/** Where `scope`'s elements end: its `</Library>` or the file's `</TriggerData>` line. */
function elementsEnd(xml: string, scope: TriggersScope): number {
  if (scope.library === undefined) return searchIn(xml, /^[ \t]*<\/TriggerData>/gm, scope);
  const block = libraryBlocks(xml).find((each) => each.id === scope.library);
  return block && block.end > block.inner ? block.end : -1;
}

/** Every top-level element of `scope`, by its type and Id, from the start of its line to the end of its line. */
function elements(xml: string, scope: TriggersScope): Map<string, XmlElement> {
  const out = new Map<string, XmlElement>();
  const contains = region(xml, scope);
  for (const match of xml.matchAll(/^[ \t]*<Element Type="([^"]+)" Id="([^"]+)"(\/?)>/gm)) {
    const start = match.index!;
    if (!contains(start)) continue;
    const close = match[3] === "/" ? start + match[0].length : xml.indexOf("</Element>", start) + "</Element>".length;
    const end = lineEnd(xml, close);
    out.set(elementKey(match[1]!, match[2]!), { type: match[1]!, id: match[2]!, start, end, text: xml.slice(start, end) });
  }
  return out;
}

/** Where `scope`'s Root list opens and closes, or -1 for each. */
function rootSpan(xml: string, scope: TriggersScope): { readonly open: number; readonly close: number } {
  const open = searchIn(xml, /<Root>/g, scope);
  return { open, close: open < 0 ? -1 : xml.indexOf("</Root>", open) };
}

/** Where the line holding `index` ends, past its line ending. */
function lineEnd(text: string, index: number): number {
  const newline = text.indexOf("\n", index);
  return newline < 0 ? text.length : newline + 1;
}

/** The item `item` (its element) and every call and parameter it reaches in `scope`'s list, in document order. */
function owned(item: { readonly type: string; readonly id: string }, all: ReadonlyMap<string, XmlElement>, scope: TriggersScope): XmlElement[] {
  const found = new Map<string, XmlElement>();
  const visit = (element: XmlElement): void => {
    if (found.has(elementKey(element.type, element.id))) return;
    found.set(elementKey(element.type, element.id), element);
    // A category's item lines file other items, which it doesn't own.
    if (element.type === "Category") return;
    for (const match of element.text.matchAll(/<\w+ Type="(\w+)"(?: Library="([^"]*)")? Id="([^"]+)"\/>/g)) {
      // A reference into another library (Ntve's functions, say) is never this list's own.
      if (match[2] !== scope.library) continue;
      const child = all.get(elementKey(match[1]!, match[3]!));
      // A trigger's own Variable lines are its local variables; a function's own ParamDef, SubFuncType and Variable lines are its definition's;
      // a preset type's Item lines are its values, a structure's Variable lines its members.
      if (child && (OWNED_TYPES.has(child.type) || ITEM_OWNED[element.type]?.has(child.type))) visit(child);
    }
  };
  const root = all.get(elementKey(item.type, item.id));
  if (root) visit(root);
  return [...found.values()].sort((a, b) => a.start - b.start);
}

/** Cuts `spans` out of `text`, a span's text in `replacements` (by its start) put where it was; one inside another (an item line in a folder cut whole) goes with it. */
function cut(text: string, spans: readonly Span[], replacements: ReadonlyMap<number, string> = new Map()): string {
  let out = "";
  let cursor = 0;
  for (const span of [...spans].sort((a, b) => a.start - b.start)) {
    if (span.end <= cursor) continue;
    out += text.slice(cursor, Math.max(cursor, span.start)) + (replacements.get(span.start) ?? "");
    cursor = span.end;
  }
  return out + text.slice(cursor);
}

/** A Compiled item's whole XML: its Root line and its elements, for its fingerprint. */
function itemText(item: RootItem, xml: string, all: ReadonlyMap<string, XmlElement>, scope: TriggersScope): string {
  return [xml.slice(item.start, item.end), ...owned(item, all, scope).map((element) => element.text)].join("");
}

/**
 * The Kept items of `scope`'s list in `xml`: every item but those `compiled` lists (by element key). On a Mission,
 * filed in Root or a folder (the compile's own too); in a mod's library, filed in Root, as before
 * Trigger Folders (its categories are the Mod Blueprint's).
 */
export function keptItems(xml: string, compiled: ReadonlySet<string>, scope: TriggersScope = {}): { readonly type: string; readonly id: string }[] {
  return itemLines(xml, scope).filter((item) => (compilesFolders(scope) || item.inRoot) && !compiled.has(elementKey(item.type, item.id))).map(({ type, id }) => ({ type, id }));
}

/**
 * A Mission's compile folder's text (its item text, as triggerItemTexts has it) as its record's
 * fingerprint covers it: without the Item lines of items the compile doesn't own there (`owns`, by element key), so the
 * author filing a Kept item in it, or a Compiled one out of it into their own folder, is no Editor
 * change. The author's filing wins (spliceTriggers).
 */
export function compileFolderText(text: string, owns: (key: string) => boolean): string {
  return text.replace(ITEM_LINE(), (line, type: string, id: string) => (owns(elementKey(type, id)) ? line : "\0")).replace(/^\0\r?\n/gm, "");
}

/**
 * Each item of `xml`'s list a splice writes (a trigger, global variable, library function,
 * category, preset type, structure, comment or custom script), filed in Root or a folder, by
 * element key (type and Id): its type, Id and whole XML, as a record's fingerprint is taken of it.
 */
export function triggerItemTexts(xml: string, scope: TriggersScope = {}): Map<string, { readonly type: string; readonly id: string; readonly text: string }> {
  const all = elements(xml, scope);
  const out = new Map<string, { type: string; id: string; text: string }>();
  for (const line of itemLines(xml, scope, all)) {
    if (itemKind(line.type)) out.set(elementKey(line.type, line.id), { type: line.type, id: line.id, text: itemText(line, xml, all, scope) });
  }
  return out;
}

/**
 * Each item `xml` files in Root or a folder, by element key (type and Id): its type and Id, the
 * folder it's in (none for Root) and the elements it owns, in order, each with LF line ends and
 * none after it.
 */
export function libraryItems(xml: string, scope: TriggersScope = {}): Map<string, { readonly type: string; readonly id: string; readonly folder?: string; readonly elements: readonly string[] }> {
  const all = elements(xml, scope);
  const out = new Map<string, { type: string; id: string; folder?: string; elements: string[] }>();
  for (const line of itemLines(xml, scope, all)) out.set(elementKey(line.type, line.id), { type: line.type, id: line.id, ...(line.folder ? { folder: line.folder } : {}), elements: owned(line, all, scope).map((element) => element.text.replace(/\r?\n$/, "").replace(/\r\n/g, "\n")) });
  return out;
}

/** Each Compiled item `generated` holds (one with its own elements there, not just a line filing a Kept one), with its fingerprint. */
export function triggerItems(generated: string, scope: TriggersScope = {}): SplicedItem[] {
  const all = elements(generated, scope);
  const seen = new Set<string>();
  return itemLines(generated, scope, all).flatMap((item) => {
    const kind = itemKind(item.type);
    if (!kind || !all.has(elementKey(item.type, item.id)) || seen.has(elementKey(item.type, item.id))) return [];
    seen.add(elementKey(item.type, item.id));
    return [{ kind, id: item.id, fingerprint: fingerprint(itemText(item, generated, all, scope)) }];
  });
}

/**
 * Every item line of `scope`, in Root or in a trigger folder (a Category element): what files a
 * trigger, global or other item. A preset type's lines naming its values aren't item lines.
 */
function itemLines(xml: string, scope: TriggersScope, all: ReadonlyMap<string, XmlElement> = elements(xml, scope)): (RootItem & { readonly inRoot: boolean; readonly folder?: string })[] {
  const { open, close } = rootSpan(xml, scope);
  const contains = region(xml, scope);
  const folders = [...all.values()].filter((element) => element.type === "Category");
  return [...xml.matchAll(ITEM_LINE())].flatMap((match) => {
    const at = match.index!;
    if (!contains(at)) return [];
    const inRoot = open >= 0 && at > open && at < close;
    const folder = inRoot ? undefined : folders.find((element) => at > element.start && at < element.end);
    if (!inRoot && !folder) return [];
    return [{ type: match[1]!, id: match[2]!, start: at, end: lineEnd(xml, at + match[0].length), inRoot, ...(folder ? { folder: folder.id } : {}) }];
  });
}

/**
 * Whether the compile works out the folders of `scope`'s list itself, filing only its own items in
 * them: a Mission's Trigger Folders. A mod's library is filed by its Mod Blueprint's categories,
 * which file Kept items too.
 */
const compilesFolders = (scope: TriggersScope): boolean => scope.library === undefined;

/**
 * A folder's element `text` without the item lines of `drop`, and with the Kept lines `add` (whole
 * lines), each put back after the item it followed in the package's folder (`order`, in order), or
 * first when nothing before it is still there. Items are known by their element keys throughout.
 */
function refiled(text: string, drop: ReadonlySet<string>, add: ReadonlyMap<string, string>, order: readonly string[]): string {
  const kept = text.replace(ITEM_LINE(), (line, type: string, id: string) => (drop.has(elementKey(type, id)) ? "\0" : line)).replace(/^\0\r?\n/gm, "");
  if (add.size === 0) return kept;
  const lines = [...kept.matchAll(ITEM_LINE())].map((match) => ({ key: elementKey(match[1]!, match[2]!), text: kept.slice(match.index!, lineEnd(kept, match.index! + match[0].length)) }));
  for (const [item, line] of add) {
    const before = order.slice(0, order.indexOf(item)).reverse().find((each) => lines.some((other) => other.key === each));
    lines.splice(before === undefined ? 0 : lines.findIndex((other) => other.key === before) + 1, 0, { key: item, text: line });
  }
  const first = kept.search(ITEM_LINE());
  const at = first < 0 ? kept.lastIndexOf("\n", kept.lastIndexOf("</Element>")) + 1 : first;
  return kept.slice(0, at) + lines.map((line) => line.text).join("") + kept.slice(at).replace(ITEM_LINE(), "\0").replace(/^\0\r?\n/gm, "");
}

/**
 * `existing` with the previous compile's items (`previous`, by element key) taken out and those of
 * `generated` (a whole Triggers file, or none) put in. One the author has filed in a trigger folder
 * of their own stays filed there, unless `generated` is a mod library's that files it in a category
 * of its own; one `generated` files in Root goes at the end of Root, and the author's folders are
 * never written. A mod library's category files its items itself, Kept ones too, so a Kept item it
 * no longer files would be lost, and is refused. On a Mission, a Kept item the author filed in a
 * folder an earlier compile wrote stays in it, or goes to the end of Root once the compile no
 * longer writes that folder. A Compiled element whose Id a Kept one has is refused, unless it
 * replaces the package's element of its own type and Id, whose Id an older save already shared.
 */
export function spliceTriggers(
  existing: string,
  generated: string | undefined,
  previous: ReadonlySet<string>,
  /** Compiled items the author kept (compile-map --keep), by element key: left as the package has them, and not added. */
  skip: ReadonlySet<string> = new Set(),
  /** The trigger list spliced, in `existing` and `generated` alike: a map's own by default. */
  scope: TriggersScope = {},
  /**
   * Items written in place, by element key: one the package has already (in `previous`) keeps its
   * Root line where it stands, and its elements go where its old ones began, rather than at the
   * ends of Root and the file. A Mission Blueprint's own elements (ADR-0026), so one converted
   * from Kept stays where the Editor had it.
   */
  inPlace: ReadonlySet<string> = new Set(),
): { readonly content: string; readonly items: SplicedItem[] } {
  const eol = existing.includes("\r\n") ? "\r\n" : "\n";
  if (scope.library !== undefined && !libraryBlocks(existing).some((block) => block.id === scope.library)) throw new Error(`Triggers has no library ${scope.library} to add the compile's triggers to`);
  // A Root the Editor saved empty closes itself: opened up, so items can go in it.
  const emptyRoot = searchIn(existing, /^([ \t]*)<Root\s*\/>/gm, scope);
  const opened = emptyRoot < 0 ? existing : existing.slice(0, emptyRoot) + existing.slice(emptyRoot).replace(/^([ \t]*)<Root\s*\/>/, (_, indent: string) => `${indent}<Root>${eol}${indent}</Root>`);
  const all = elements(opened, scope);
  const freshElements = generated === undefined ? new Map<string, XmlElement>() : elements(generated, scope);
  const generatedLines = generated === undefined ? [] : itemLines(generated, scope, freshElements);
  const itemKey = (line: { readonly type: string; readonly id: string }): string => elementKey(line.type, line.id);
  // In a folder the author kept (--keep): it files its items as the package has it.
  const inKeptFolder = (line: { readonly folder?: string }): boolean => line.folder !== undefined && skip.has(elementKey("Category", line.folder));
  const allFresh = generatedLines.filter((line) => !skip.has(itemKey(line)));
  // The items the compile writes: each with elements of its own in `generated`, once.
  const items = [...new Map(allFresh.filter((line) => itemKind(line.type) && freshElements.has(itemKey(line))).map((line) => [itemKey(line), line])).values()];
  const freshLines = allFresh.filter((line) => !inKeptFolder(line));
  const inFreshFolder = new Set(freshLines.filter((line) => line.folder !== undefined).map(itemKey));
  const inFreshRoot = new Set(freshLines.filter((line) => line.inRoot).map(itemKey));
  // Where the compile files each item, those the author kept (--keep) too: one they filed in a folder of their own stays there.
  const inFreshFolderAll = new Set(generatedLines.filter((line) => line.folder !== undefined && !inKeptFolder(line)).map(itemKey));
  const lines = itemLines(opened, scope, all);
  // The previous compile's items, by the item lines filing them in Root or a folder: a trigger's comment or local variable may share an item's Id in an older map, but is no item.
  const previousLines = lines.filter((line) => previous.has(itemKey(line)) && itemKind(line.type));
  // Once each: an item may be filed both in Root and in a folder.
  const filedItems = new Set(previousLines.map((line) => all.get(itemKey(line))).filter((element): element is XmlElement => element !== undefined));
  // One whose line is gone (a hand edit) is still the previous compile's, when no filed item has its Id and no element references it as its own.
  const references = new Set([...all.values()].flatMap((element) => [...element.text.matchAll(/<\w+ Type="(\w+)"(?: Library="([^"]*)")? Id="([^"]+)"\/>/g)].filter((match) => match[2] === scope.library).map((match) => elementKey(match[1]!, match[3]!))));
  const filedKeys = new Set(lines.map(itemKey));
  const unfiled = [...all.values()].filter((element) => previous.has(itemKey(element)) && itemKind(element.type) && !filedKeys.has(itemKey(element)) && !references.has(itemKey(element)));
  const previousItems = [...filedItems, ...unfiled];
  const cutElements = previousItems.flatMap((element) => owned(element, all, scope));
  const insideCut = (line: Span): boolean => cutElements.some((element) => line.start > element.start && line.start < element.end);
  // The items written in place: each the compile writes that the package has as a previous item.
  const placed = new Set(items.map(itemKey).filter((each) => inPlace.has(each) && previousItems.some((element) => itemKey(element) === each)));
  // Each one's Root line stays where it is, when the compile files it in Root alone.
  const placedInRoot = new Set(lines.filter((line) => line.inRoot && placed.has(itemKey(line)) && inFreshRoot.has(itemKey(line)) && !inFreshFolder.has(itemKey(line))).map(itemKey));
  // A Mission's compile works out its own folders and never files a Kept item; a Mod Blueprint's categories file every item they hold.
  const compileFiles = compilesFolders(scope);
  // Filed in a folder the compile doesn't write, by the author, and given Root by the compile (or, on a Mission, a folder of the compile's): its line stays where it is.
  const filed = new Set(lines.filter((line) => !line.inRoot && !insideCut(line) && !inKeptFolder(line) && ((inFreshRoot.has(itemKey(line)) && !inFreshFolder.has(itemKey(line))) || (compileFiles && inFreshFolderAll.has(itemKey(line))))).map(itemKey));
  const cutLines = lines.filter((line) => !insideCut(line) && !filed.has(itemKey(line)) && !inKeptFolder(line) && (previous.has(itemKey(line)) || inFreshFolderAll.has(itemKey(line)) || (line.inRoot && inFreshRoot.has(itemKey(line)))) && !(line.inRoot && placedInRoot.has(itemKey(line))));
  // A Kept item filed in a folder the compile now writes, which no longer files it, would be lost; one the author kept (--keep) counts as filed where the compile files it.
  const filedAnywhere = new Set(generatedLines.filter((line) => !inKeptFolder(line)).map(itemKey));
  const lost = lines.filter((line) => insideCut(line) && !previous.has(itemKey(line)) && !filedAnywhere.has(itemKey(line)) && itemKind(line.type) !== undefined);
  if (lost.length > 0 && !compileFiles) throw new Error(`The compile writes the folder${lost.length === 1 ? "" : "s"} ${[...new Set(lost.map((line) => line.folder))].join(", ")} without the Kept ${lost.map((line) => `${line.type} ${line.id}`).join(", ")} filed there: file ${lost.length === 1 ? "it" : "each"} in the Blueprint (in a category or Root), or it would be lost`);
  // On a Mission, such an item stays in its folder when the compile still writes that folder, else goes in Root.
  const writesFolder = (id: string | undefined): id is string => id !== undefined && items.some((item) => item.type === "Category" && item.id === id);
  const keptInFolder = new Map<string, Map<string, string>>();
  for (const line of lost) if (writesFolder(line.folder)) keptInFolder.set(line.folder, (keptInFolder.get(line.folder) ?? new Map<string, string>()).set(itemKey(line), opened.slice(line.start, line.end)));
  const folderOrder = (id: string): string[] => lines.filter((line) => line.folder === id).map(itemKey);
  const keptToRoot = lost.filter((line) => !writesFolder(line.folder)).map((line) => opened.slice(line.start, line.end));
  const asLines = (text: string): string => text.replace(/\r?\n/g, eol).replace(new RegExp(`(${eol})?$`), eol);
  // A compiled element as it is written: a Mission's folder refiled with the Kept items it keeps.
  const writtenText = (element: XmlElement): string => (element.type === "Category" ? refiled(element.text, filed, keptInFolder.get(element.id) ?? new Map(), folderOrder(element.id)) : element.text);
  // Each placed item's elements go where its first old one began.
  const placedElements = new Set<string>();
  const replacements = new Map<number, string>();
  for (const each of placed) {
    const now = owned(items.find((item) => itemKey(item) === each)!, freshElements, scope);
    for (const element of now) placedElements.add(itemKey(element));
    // Its old elements begin with its own element, which made it a previous item.
    const old = owned(all.get(each)!, all, scope);
    replacements.set(Math.min(...old.map((element) => element.start)), now.map((element) => asLines(writtenText(element))).join(""));
  }
  let kept = cut(opened, [...cutLines, ...cutElements], replacements);

  const rootLines = [...keptToRoot, ...freshLines.filter((line) => line.inRoot && !filed.has(itemKey(line)) && !placedInRoot.has(itemKey(line))).map((line) => generated!.slice(line.start, line.end))].map(asLines).join("");
  if (generated === undefined && rootLines === "") return { content: kept, items: [] };
  const { close: rootEnd } = rootSpan(kept, scope);
  const rootClose = rootEnd < 0 ? -1 : kept.lastIndexOf("\n", rootEnd) + 1;
  if (rootEnd < 0) throw new Error("Triggers has no Root list to add the compile's triggers to");
  kept = kept.slice(0, rootClose) + rootLines + kept.slice(rootClose);
  if (generated === undefined) return { content: kept, items: [] };

  // A Kept element by its Id alone: a Compiled element may have no Id a Kept one of any type has, as the Editor numbers them.
  const keptIds = new Map([...elements(kept, scope).values()].map((element) => [element.id, element]));
  // The exception: one that replaces the package's own element of its type and Id (a converted Kept item), whose Id an older save already shared.
  const replaced = new Set(cutElements.map(itemKey));
  // The compile's elements in the order it wrote them, which for a library is the Editor's.
  const written = new Map<string, XmlElement>();
  for (const item of items) for (const element of owned(item, freshElements, scope)) if (!placedElements.has(itemKey(element))) written.set(elementKey(element.type, element.id), element);
  const blocks: string[] = [];
  for (const element of [...written.values()].sort((a, b) => a.start - b.start)) {
    const clash = replaced.has(itemKey(element)) ? undefined : keptIds.get(element.id);
    if (clash) throw new Error(`The compile's ${element.type} ${element.id} has the element Id of a Kept ${clash.type} in Triggers; not compiled`);
    blocks.push(writtenText(element));
  }
  const dataClose = elementsEnd(kept, scope);
  if (dataClose < 0) throw new Error(`Triggers has no ${scope.library === undefined ? "</TriggerData>" : `</Library> for ${scope.library}`} to add the compile's triggers before`);
  kept = kept.slice(0, dataClose) + blocks.map(asLines).join("") + kept.slice(dataClose);
  const spliced = triggerItems(generated, scope).filter((item) => !skip.has(recordedItemKey(item)));
  if (!compileFiles) return { content: kept, items: spliced };
  // A Mission's folder is recorded as the package has it, without those the author filed elsewhere, and without the Item lines it doesn't own (compileFolderText).
  const inPackage = triggerItemTexts(kept, scope);
  const own = new Set(spliced.map(recordedItemKey));
  return {
    content: kept,
    items: spliced.map((item) => {
      const folder = item.kind === "category" ? inPackage.get(recordedItemKey(item)) : undefined;
      return folder ? { ...item, fingerprint: fingerprint(compileFolderText(folder.text, (each) => own.has(each))) } : item;
    }),
  };
}

// ---- The MapScript splice ----
//
// Splices Compiled Galaxy into a MapScript.galaxy that has Kept triggers (ADR-0010).
//
// Test Document runs MapScript.galaxy as it stands, and only an Editor save rebuilds it from
// Triggers, so a compile beside Kept triggers can't regenerate it. It keeps the Editor's script and
// adds or replaces only its own blocks, each where the Editor itself would put it:
//
//   include:<path>              an include line the Kept script lacks, after the last include
//   lib-init:<function>         its library's init call, at the end of InitLibs
//   global-variables            an empty Global Variables section and InitGlobals, when the Kept
//   init-globals-call             script has none, and InitMap's InitGlobals() call with it
//   variable:gv_<name>          a global's declaration, in Global Variables
//   variable-init:gv_<name>     its initial value, in InitGlobals
//   trigger-variable:gt_<name>  a trigger's declaration, in Trigger Variables
//   trigger:gt_<name>           its section (its _Func and _Init), among the trigger sections
//   trigger-init:gt_<name>      its _Init call, in InitTriggers
//   function-declarations       an empty Global Function Declarations section, when the Kept
//                                 script has none, before Trigger Variables
//   function-declaration:gf_<name>  a Blueprint function's declaration, in it (ADR-0026)
//   functions                   an empty Global Functions section, when the Kept script has none,
//                                 before the first trigger's section
//   function:gf_<name>          its definition, in it
//   structures                  an empty Global Structures section, when the Kept script has none,
//                                 after the libraries and Constants
//   structure:gs_<name>         a Blueprint record's struct, in it
//   presets                     an empty Global Presets section, when the Kept script has none,
//                                 after Trigger Variables, as the Editor writes it beside presets
//   preset-declarations         an empty Global Preset Declarations section, when the Kept script
//                                 has none, before Global Variables
//   preset-value:ge_<name>      a Blueprint preset type's value's constant, in it
//   custom-script-init-call     InitMap's InitCustomScript() call, and
//   custom-scripts                an empty Custom Script section ending in InitCustomScript, when
//                                 the Kept script has none, before Global Functions
//   custom-script:<name>        a Blueprint custom script's block, in it
//   custom-script-init:<function>  its init function's call, in InitCustomScript
//
// The Editor writes globals, functions, triggers, records, preset values and custom script in the
// depth-first order of Triggers' folder tree, so each one's block goes before the block of the next
// one of its kind in that order the script has
// (`order`, the spliced Triggers' items by name), or at the end of its section when none follows: a
// Kept trigger the author files among Compiled ones keeps its place when the Editor next saves.
// A disabled trigger, which the Editor leaves out of the script, is passed over.
//
// An include and its library init, once added, stay: a Kept trigger saved since may call the
// library, so they leave the record as the Kept script's own. A section the compile added goes only
// once nothing is declared in it, so a global the author has added there since stays.
//
// The blocks are delimited by the Editor's own structure (its section rules, the names in each
// line), not by markers of ours, so a script the Editor has since saved still splices: the next
// compile finds its blocks by the ids on the record.

const RULE = "//--------------------------------------------------------------------------------------------------";

/** A Compiled block of Galaxy as the record lists it. */
export type GalaxyBlock = { readonly id: string; readonly fingerprint: string };

type Piece = { readonly id: string; readonly text: string };

const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * A global's name as a pattern that matches it in either form: the Editor's, which starts it lower
 * case (gv_count), and the one the compile wrote before #902, and a record may still list (gv_Count).
 */
function globalPattern(name: string): string {
  const match = /^gv_(.)(.*)$/s.exec(name);
  if (!match) return escape(name);
  const [, first, rest] = match as unknown as [string, string, string];
  return `gv_[${first.toUpperCase()}${first.toLowerCase()}]${escape(rest)}`;
}

/** A name with a global's first letter lower case, as the Editor and the compile write it, to compare a name in a record or package from before #902 (gv_Count) or a Kept Identifier with another. */
export const editorForm = (name: string): string => (name.startsWith("gv_") ? `gv_${name.charAt(3).toLowerCase()}${name.slice(4)}` : name);

/** The script's line ending: the Editor writes CRLF. */
const eolOf = (script: string): string => (script.includes("\r\n") ? "\r\n" : "\n");

/** The span of the function `signature` (a line starting `void InitLibs () {`), from that line to past its closing `}` line. */
function functionSpan(script: string, signature: string): { start: number; close: number; end: number } | undefined {
  const match = new RegExp(`^${escape(signature)}\\r?\\n`, "m").exec(script);
  if (!match) return undefined;
  const close = script.slice(match.index).search(/^\}\r?$/m);
  if (close < 0) return undefined;
  const at = match.index + close;
  const end = script.indexOf("\n", at);
  return { start: match.index, close: at, end: end < 0 ? script.length : end + 1 };
}

/** The span of a section's body: the lines after its `// <title>` rule pair up to the next rule; `header` is where its rules start. */
function sectionSpan(script: string, title: string): { header: number; start: number; end: number } | undefined {
  const match = new RegExp(`^${escape(RULE)}\\r?\\n// ${escape(title)}\\r?\\n${escape(RULE)}\\r?\\n`, "m").exec(script);
  if (!match) return undefined;
  const start = match.index + match[0].length;
  const next = script.slice(start).search(new RegExp(`^${escape(RULE)}\\r?$`, "m"));
  return { header: match.index, start, end: next < 0 ? script.length : start + next };
}

/** A whole line matching `pattern` (anchored to the line), or undefined. */
function lineMatching(script: string, pattern: string, from = 0, to = script.length): { start: number; end: number; text: string } | undefined {
  const regex = new RegExp(`^${pattern}\\r?\\n`, "gm");
  regex.lastIndex = from;
  const match = regex.exec(script);
  if (!match || match.index >= to) return undefined;
  return { start: match.index, end: match.index + match[0].length, text: match[0] };
}

/** Where a trigger's section is: from the rule before its `// Trigger:` comment to past the blank line after its _Init. */
function triggerSpan(script: string, name: string): { start: number; end: number } | undefined {
  const func = new RegExp(`^bool ${escape(name)}_Func \\(`, "m").exec(script);
  if (!func) return undefined;
  // Back over "// Trigger: <title>" and the rule above it.
  let start = func.index;
  for (let rules = 0; rules < 2; ) {
    start = script.lastIndexOf("\n", start - 2) + 1;
    if (script.startsWith(RULE, start)) rules += 1;
    if (start === 0) break;
  }
  const init = functionSpan(script, `void ${name}_Init () {`);
  if (!init || init.start < func.index) return undefined;
  const blank = /^\r?\n/.exec(script.slice(init.end));
  return { start, end: init.end + (blank ? blank[0].length : 0) };
}

/** Where a global's or trigger's block `id` (variable:, variable-init:, trigger-variable:, trigger:, trigger-init:) is in `script`, or undefined. */
function namedBlockSpan(script: string, id: string): { start: number; end: number } | undefined {
  const [kind, name = ""] = id.split(/:(.*)/s);
  switch (kind) {
    case "variable": {
      const section = sectionSpan(script, "Global Variables");
      return section && lineMatching(script, `\\S[^\\r\\n]* ${globalPattern(name)};`, section.start, section.end);
    }
    case "variable-init": {
      const globals = functionSpan(script, "void InitGlobals () {");
      return globals && lineMatching(script, `    ${globalPattern(name)} = [^\\r\\n]*;`, globals.start, globals.end);
    }
    case "trigger-variable": {
      const section = sectionSpan(script, "Trigger Variables");
      return section && lineMatching(script, `trigger ${escape(name)};`, section.start, section.end);
    }
    case "trigger":
      return triggerSpan(script, name);
    case "trigger-init": {
      const triggers = functionSpan(script, "void InitTriggers () {");
      return triggers && lineMatching(script, `    ${escape(name)}_Init\\(\\);`, triggers.start, triggers.end);
    }
    case "function-declaration": {
      const section = sectionSpan(script, "Global Function Declarations");
      return section && lineMatching(script, `\\S[^\\r\\n(]* ${escape(name)} \\([^\\r\\n]*\\);`, section.start, section.end);
    }
    case "function": {
      const section = sectionSpan(script, "Global Functions");
      const span = section && keptElementSpan(script, name);
      return span && span.start >= section.start && span.start < section.end ? span : undefined;
    }
    case "structure": {
      // From its `struct` line through its `};` and the blank line after it.
      const section = sectionSpan(script, "Global Structures");
      const open = section && lineMatching(script, `struct ${escape(name)} \\{`, section.start, section.end);
      if (!section || !open) return undefined;
      const close = lineMatching(script, "\\};", open.end, section.end);
      if (!close) return undefined;
      const blank = /^\r?\n/.exec(script.slice(close.end));
      return { start: open.start, end: close.end + (blank ? blank[0].length : 0) };
    }
    case "preset-value": {
      const section = sectionSpan(script, "Global Preset Declarations");
      return section && lineMatching(script, `const \\S+ ${escape(name)} = [^\\r\\n]*;`, section.start, section.end);
    }
    case "custom-script": {
      // From the rule before its "// Custom Script: <name>" heading to the next block's rule, or InitCustomScript.
      const section = customScriptSection(script);
      const heading = section && new RegExp(`^${escape(RULE)}\\r?\\n// Custom Script: ${escape(name)}\\r?\\n${escape(RULE)}\\r?\\n`, "m").exec(script.slice(section.start, section.end));
      if (!section || !heading) return undefined;
      const start = section.start + heading.index;
      const rest = script.slice(start + heading[0].length, section.end);
      const next = rest.search(new RegExp(`^(?:${escape(RULE)}\\r?\\n// Custom Script: |void InitCustomScript \\(\\) \\{)`, "m"));
      return { start, end: next < 0 ? section.end : start + heading[0].length + next };
    }
    case "custom-script-init": {
      const init = functionSpan(script, "void InitCustomScript () {");
      return init && lineMatching(script, `    ${escape(name)}\\(\\);`, init.start, init.end);
    }
    default:
      return undefined;
  }
}

/**
 * The span of the map's Custom Script section: from after its rules past its blocks (each under a
 * "Custom Script: <name>" rule pair of its own, its script as it stands, which may open with
 * comments of its own) through the InitCustomScript the Editor ends it with and the blank line
 * after; with no InitCustomScript, to the next section's rules.
 */
function customScriptSection(script: string): { header: number; start: number; end: number } | undefined {
  const match = new RegExp(`^${escape(RULE)}\\r?\\n// Custom Script\\r?\\n${escape(RULE)}\\r?\\n`, "m").exec(script);
  if (!match) return undefined;
  const start = match.index + match[0].length;
  const init = functionSpan(script.slice(start), "void InitCustomScript () {");
  if (init) {
    const blank = /^\r?\n/.exec(script.slice(start + init.end));
    return { header: match.index, start, end: start + init.end + (blank ? blank[0].length : 0) };
  }
  const next = script.slice(start).search(new RegExp(`^${escape(RULE)}\\r?\\n// (?!Custom Script: )[^\\r\\n]*\\r?\\n${escape(RULE)}\\r?$`, "m"));
  return { header: match.index, start, end: next < 0 ? script.length : start + next };
}

/** The text of the block `id` (as the record names one: `function-declaration:gf_<name>`, `trigger:gt_<name>`, …) in `script`, or undefined where it has none. */
export function blockText(script: string, id: string): string | undefined {
  const span = namedBlockSpan(script, id);
  return span && script.slice(span.start, span.end);
}

/**
 * The blocks of `generated` (a whole script as writeMapScript writes it) that the Editor's script
 * `existing` already has a block of the same id for, each with both texts: a Kept trigger's or
 * global's Galaxy the compile would write over (one converted from Kept, ADR-0026).
 */
export function sharedBlocks(existing: string, generated: string): { readonly id: string; readonly kept: string; readonly compiled: string }[] {
  return generatedPieces(generated, existing).flatMap((piece) => {
    const span = namedBlockSpan(existing, piece.id);
    return span ? [{ id: piece.id, kept: existing.slice(span.start, span.end), compiled: piece.text }] : [];
  });
}

/** Removes the block `id` from `script`, wherever it is; a block that isn't there is left. */
function removeBlock(script: string, id: string): string {
  const [kind] = id.split(/:(.*)/s);
  const remove = (span: { start: number; end: number } | undefined): string => (span ? script.slice(0, span.start) + script.slice(span.end) : script);
  switch (kind) {
    case "include":
    case "lib-init":
      return script;
    case "variable":
    case "variable-init":
    case "trigger-variable":
    case "trigger":
    case "trigger-init":
    case "function-declaration":
    case "function":
    case "structure":
    case "preset-value":
    case "custom-script":
    case "custom-script-init":
      return remove(namedBlockSpan(script, id));
    case "structures": {
      const section = sectionSpan(script, "Global Structures");
      return remove(section && !/^struct /m.test(script.slice(section.start, section.end)) ? { start: section.header, end: section.end } : undefined);
    }
    case "preset-declarations": {
      const section = sectionSpan(script, "Global Preset Declarations");
      return remove(section && !/^\S/m.test(script.slice(section.start, section.end)) ? { start: section.header, end: section.end } : undefined);
    }
    case "presets": {
      // The Editor writes an empty Global Presets wherever it declares a preset type's constants: it goes once they have.
      const section = sectionSpan(script, "Global Presets");
      const declarations = sectionSpan(script, "Global Preset Declarations");
      const declares = declarations !== undefined && /^\S/m.test(script.slice(declarations.start, declarations.end));
      return remove(section && !declares && !/^\S/m.test(script.slice(section.start, section.end)) ? { start: section.header, end: section.end } : undefined);
    }
    case "custom-scripts": {
      // With no block left, the section goes, and its InitCustomScript with it when that calls nothing.
      const section = customScriptSection(script);
      return remove(section && !hasCustomScripts(script) && /^void InitCustomScript \(\) \{\r?\n\}\r?\n(?:\r?\n)?$/.test(script.slice(section.start, section.end)) ? { start: section.header, end: section.end } : undefined);
    }
    case "custom-script-init-call": {
      const map = functionSpan(script, "void InitMap () {");
      return remove(map && !customScriptSection(script) ? lineMatching(script, "    InitCustomScript\\(\\);", map.start, map.end) : undefined);
    }
    case "function-declarations": {
      const section = sectionSpan(script, "Global Function Declarations");
      return remove(section && !/^\S/m.test(script.slice(section.start, section.end)) ? { start: section.header, end: section.end } : undefined);
    }
    case "functions": {
      const section = sectionSpan(script, "Global Functions");
      return remove(section && !/^\S/m.test(script.slice(section.start, section.end)) ? { start: section.header, end: section.end } : undefined);
    }
    case "global-variables": {
      const section = sectionSpan(script, "Global Variables");
      return remove(section && !declaresGlobals(script) ? { start: section.header, end: section.end } : undefined);
    }
    case "init-globals-call": {
      const map = functionSpan(script, "void InitMap () {");
      return remove(map && !declaresGlobals(script) ? lineMatching(script, "    InitGlobals\\(\\);", map.start, map.end) : undefined);
    }
    default:
      throw new Error(`Unknown Galaxy block ${id} on the compile record`);
  }
}

/** Whether the script's Custom Script section holds a block. */
function hasCustomScripts(script: string): boolean {
  const section = customScriptSection(script);
  return section !== undefined && /^\/\/ Custom Script: /m.test(script.slice(section.start, section.end));
}

/** Whether the script's Global Variables section declares anything. */
function declaresGlobals(script: string): boolean {
  const section = sectionSpan(script, "Global Variables");
  return section !== undefined && /^\S[^\r\n]* \w+;\r?$/m.test(script.slice(section.start, section.end));
}

/** The Compiled pieces of a generated script (writeMapScript's), each with its block id, in script order. */
function generatedPieces(generated: string, kept: string): Piece[] {
  const pieces: Piece[] = [];
  for (const line of generated.match(/^include "[^"]+"\r?\n/gm) ?? []) {
    const path = /"([^"]+)"/.exec(line)![1]!;
    if (!lineMatching(kept, `include "${escape(path)}"`)) pieces.push({ id: `include:${path}`, text: line });
  }
  const libs = functionSpan(generated, "void InitLibs () {");
  const keptLibs = functionSpan(kept, "void InitLibs () {");
  for (const line of libs ? generated.slice(libs.start, libs.close).split(/(?<=\n)/).slice(1) : []) {
    const name = /^    (\w+)\(\);/.exec(line)?.[1];
    if (name && !(keptLibs && lineMatching(kept, `    ${name}\\(\\);`, keptLibs.start, keptLibs.end))) pieces.push({ id: `lib-init:${name}`, text: line });
  }
  const eolGenerated = eolOf(generated);
  const structures = sectionSpan(generated, "Global Structures");
  if (structures) {
    if (!sectionSpan(kept, "Global Structures")) pieces.push({ id: "structures", text: [RULE, "// Global Structures", RULE, ""].join(eolGenerated) });
    for (const match of generated.slice(structures.start, structures.end).matchAll(/^struct (gs_\w+) \{\r?$/gm)) {
      const span = namedBlockSpan(generated, `structure:${match[1]}`);
      if (span) pieces.push({ id: `structure:${match[1]}`, text: generated.slice(span.start, span.end) });
    }
  }
  const presets = sectionSpan(generated, "Global Preset Declarations");
  if (presets) {
    // Global Presets first: it goes only once the declarations have, which a later splice takes out in reverse.
    if (!sectionSpan(kept, "Global Presets") && sectionSpan(generated, "Global Presets")) pieces.push({ id: "presets", text: [RULE, "// Global Presets", RULE, "", ""].join(eolGenerated) });
    if (!sectionSpan(kept, "Global Preset Declarations")) pieces.push({ id: "preset-declarations", text: [RULE, "// Global Preset Declarations", RULE, "", ""].join(eolGenerated) });
    for (const match of generated.slice(presets.start, presets.end).matchAll(/^const \S+ (ge_\w+) = [^\r\n]*;\r?\n/gm)) pieces.push({ id: `preset-value:${match[1]}`, text: match[0] });
  }
  const globals = sectionSpan(generated, "Global Variables");
  if (globals) {
    const body = generated.slice(globals.start, globals.end);
    const declarations = body.match(/^\S[^\r\n]* gv_\w+;\r?\n/gm) ?? [];
    const initGlobals = functionSpan(generated, "void InitGlobals () {")!;
    const inits = generated.slice(initGlobals.start, initGlobals.close).split(/(?<=\n)/).slice(1).filter((line) => /^    gv_\w+ = /.test(line));
    if (!sectionSpan(kept, "Global Variables")) {
      // The section with nothing in it yet, as the Editor writes it: the rules, a blank line, an empty InitGlobals.
      const eol = eolOf(generated);
      pieces.push({ id: "global-variables", text: [RULE, "// Global Variables", RULE, "", "void InitGlobals () {", "}", "", ""].join(eol) });
      pieces.push({ id: "init-globals-call", text: lineMatching(generated, "    InitGlobals\\(\\);")!.text });
    }
    for (const line of declarations) pieces.push({ id: `variable:${/ (gv_\w+);/.exec(line)![1]}`, text: line });
    for (const line of inits) pieces.push({ id: `variable-init:${/^    (gv_\w+) = /.exec(line)![1]}`, text: line });
  }
  const functionDeclarations = sectionSpan(generated, "Global Function Declarations");
  if (functionDeclarations) {
    const eol = eolOf(generated);
    const declarations = [...generated.slice(functionDeclarations.start, functionDeclarations.end).matchAll(/^\S[^\r\n(]* (gf_\w+) \([^\r\n]*\);\r?\n/gm)];
    if (!sectionSpan(kept, "Global Function Declarations")) pieces.push({ id: "function-declarations", text: [RULE, "// Global Function Declarations", RULE, "", ""].join(eol) });
    for (const match of declarations) pieces.push({ id: `function-declaration:${match[1]}`, text: match[0] });
    if (!sectionSpan(kept, "Global Functions")) pieces.push({ id: "functions", text: [RULE, "// Global Functions", RULE, ""].join(eol) });
    for (const match of declarations) {
      const span = keptElementSpan(generated, match[1]!);
      if (span) pieces.push({ id: `function:${match[1]}`, text: generated.slice(span.start, span.end) });
    }
  }
  const customScripts = customScriptSection(generated);
  if (customScripts) {
    // The call first: it goes only once the section has, which a later splice takes out in reverse.
    if (!customScriptSection(kept)) {
      const call = lineMatching(generated, "    InitCustomScript\\(\\);");
      if (!call) throw new Error("The compile's script has a Custom Script section but no InitCustomScript() call in InitMap");
      pieces.push({ id: "custom-script-init-call", text: call.text });
      pieces.push({ id: "custom-scripts", text: [RULE, "// Custom Script", RULE, "void InitCustomScript () {", "}", "", ""].join(eolGenerated) });
    }
    const body = generated.slice(customScripts.start, customScripts.end);
    for (const match of body.matchAll(/^\/\/ Custom Script: ([^\r\n]*)\r?$/gm)) {
      const span = namedBlockSpan(generated, `custom-script:${match[1]}`);
      if (span) pieces.push({ id: `custom-script:${match[1]}`, text: generated.slice(span.start, span.end) });
    }
    const init = functionSpan(generated, "void InitCustomScript () {");
    for (const line of init ? generated.slice(init.start, init.close).split(/(?<=\n)/).slice(1) : []) {
      const name = /^ {4}(\w+)\(\);/.exec(line)?.[1];
      if (name) pieces.push({ id: `custom-script-init:${name}`, text: line });
    }
  }
  const triggerVariables = sectionSpan(generated, "Trigger Variables");
  const names = triggerVariables ? [...generated.slice(triggerVariables.start, triggerVariables.end).matchAll(/^trigger (gt_\w+);\r?\n/gm)] : [];
  for (const match of names) pieces.push({ id: `trigger-variable:${match[1]}`, text: match[0] });
  for (const match of names) {
    const span = triggerSpan(generated, match[1]!)!;
    pieces.push({ id: `trigger:${match[1]}`, text: generated.slice(span.start, span.end) });
  }
  for (const match of names) pieces.push({ id: `trigger-init:${match[1]}`, text: lineMatching(generated, `    ${match[1]}_Init\\(\\);`)!.text });
  return pieces;
}

/** Inserts `text` at `index`. */
const insertAt = (script: string, index: number, text: string): string => script.slice(0, index) + text + script.slice(index);

/** The items after `name`'s in `order`, each by its names (editorForm compared), or none when `order` lacks it. */
function following(order: readonly (readonly string[])[], name: string): (readonly string[])[] {
  const at = order.findIndex((names) => names.some((other) => editorForm(other) === editorForm(name)));
  return at < 0 ? [] : order.slice(at + 1);
}

/**
 * Where the block of the next global or trigger after the piece's in tree order starts (by `find`,
 * its span in the script for one name, tried for each name the item may have), or undefined when
 * the script has none of them.
 */
function nextBlock(piece: Piece, order: readonly (readonly string[])[], find: (name: string) => { start: number } | undefined): number | undefined {
  const name = piece.id.split(/:(.*)/s)[1] ?? "";
  // A trigger's, global's, function's, record's or preset value's name by its prefix (gt_, gv_, gf_, gs_, ge_); a custom script's name and its init function's by none.
  const kindOf = (text: string): string => (/^g[tvfse]_/.test(text) ? text.slice(0, 3) : "");
  for (const names of following(order, name)) {
    for (const next of names) {
      if (kindOf(next) !== kindOf(name)) continue;
      const span = find(next);
      if (span) return span.start;
    }
  }
  return undefined;
}

/** Where a piece goes in the Kept script, as the Editor would place it. */
function insertPiece(script: string, piece: Piece, eol: string, order: readonly (readonly string[])[]): string {
  const [kind] = piece.id.split(":");
  const text = piece.text.replace(/\r?\n/g, eol);
  const before = (find: (name: string) => { start: number } | undefined): number | undefined => nextBlock(piece, order, find);
  const need = <T>(value: T | undefined | null, what: string): T => {
    if (value === undefined || value === null) throw new Error(`MapScript.galaxy has no ${what}, so the compile can't add its Galaxy beside the Kept triggers; save the map in the Editor, then compile again`);
    return value;
  };
  switch (kind) {
    case "include": {
      const includes = [...script.matchAll(/^include "[^"]+"\r?\n/gm)];
      const last = need(includes.at(-1), "include lines");
      return insertAt(script, last.index + last[0].length, text);
    }
    case "lib-init":
      return insertAt(script, need(functionSpan(script, "void InitLibs () {"), "InitLibs").close, text);
    case "variable": {
      const section = need(sectionSpan(script, "Global Variables"), "Global Variables section");
      const next = before((name) => lineMatching(script, `\\S[^\\r\\n]* ${globalPattern(name)};`, section.start, section.end));
      if (next !== undefined) return insertAt(script, next, text);
      const declarations = [...script.slice(section.start, section.end).matchAll(/^\S[^\r\n]* \w+;\r?\n/gm)];
      const last = declarations.at(-1);
      return insertAt(script, last ? section.start + last.index + last[0].length : section.start, text);
    }
    case "variable-init": {
      const globals = need(functionSpan(script, "void InitGlobals () {"), "InitGlobals");
      return insertAt(script, before((name) => lineMatching(script, `    ${globalPattern(name)} = [^\\r\\n]*;`, globals.start, globals.close)) ?? globals.close, text);
    }
    case "global-variables": {
      // After the sections that come before it (libraries, structures), before the declarations and triggers.
      const next = need(/^\/\/-+\r?\n\/\/ (Global Function Declarations|Trigger Variables|Global Functions|Trigger: )/m.exec(script), "Trigger Variables section");
      return insertAt(script, next.index, text);
    }
    case "init-globals-call": {
      const libs = need(lineMatching(script, "    InitLibs\\(\\);", need(functionSpan(script, "void InitMap () {"), "InitMap").start), "InitLibs() call in InitMap");
      return insertAt(script, libs.end, text);
    }
    case "trigger-variable": {
      const section = need(sectionSpan(script, "Trigger Variables"), "Trigger Variables section");
      const next = before((name) => lineMatching(script, `trigger ${escape(name)};`, section.start, section.end));
      if (next !== undefined) return insertAt(script, next, text);
      const declarations = [...script.slice(section.start, section.end).matchAll(/^trigger \w+;\r?\n/gm)];
      const last = declarations.at(-1);
      return insertAt(script, last ? section.start + last.index + last[0].length : section.start, text);
    }
    case "trigger": {
      const initialization = need(/^\/\/-+\r?\n\/\/ Trigger Initialization\r?\n/m.exec(script), "Trigger Initialization section");
      return insertAt(script, before((name) => triggerSpan(script, name)) ?? initialization.index, text);
    }
    case "trigger-init": {
      const triggers = need(functionSpan(script, "void InitTriggers () {"), "InitTriggers");
      return insertAt(script, before((name) => lineMatching(script, `    ${escape(name)}_Init\\(\\);`, triggers.start, triggers.close)) ?? triggers.close, text);
    }
    case "function-declarations": {
      // Just before Trigger Variables, after the globals.
      const next = need(/^\/\/-+\r?\n\/\/ Trigger Variables\r?\n/m.exec(script), "Trigger Variables section");
      return insertAt(script, next.index, text);
    }
    case "function-declaration": {
      const section = need(sectionSpan(script, "Global Function Declarations"), "Global Function Declarations section");
      const next = before((name) => namedBlockSpan(script, `function-declaration:${name}`));
      if (next !== undefined) return insertAt(script, next, text);
      const declarations = [...script.slice(section.start, section.end).matchAll(/^\S[^\r\n]*;\r?\n/gm)];
      const last = declarations.at(-1);
      return insertAt(script, last ? section.start + last.index + last[0].length : section.start, text);
    }
    case "functions": {
      // Before the first trigger's section, after Trigger Variables and any custom script.
      const next = need(/^\/\/-+\r?\n\/\/ (Trigger: |Trigger Initialization\r?\n)/m.exec(script), "Trigger Initialization section");
      return insertAt(script, next.index, text);
    }
    case "function": {
      const section = need(sectionSpan(script, "Global Functions"), "Global Functions section");
      return insertAt(script, before((name) => namedBlockSpan(script, `function:${name}`)) ?? section.end, text);
    }
    case "structures": {
      // After the libraries and constants, before the preset declarations and the globals.
      const next = need(/^\/\/-+\r?\n\/\/ (Global Preset Declarations|Global Variables|Global Function Declarations|Trigger Variables)\r?\n/m.exec(script), "Trigger Variables section");
      return insertAt(script, next.index, text);
    }
    case "structure": {
      const section = need(sectionSpan(script, "Global Structures"), "Global Structures section");
      return insertAt(script, before((name) => namedBlockSpan(script, `structure:${name}`)) ?? section.end, text);
    }
    case "preset-declarations": {
      const next = need(/^\/\/-+\r?\n\/\/ (Global Variables|Global Function Declarations|Trigger Variables)\r?\n/m.exec(script), "Trigger Variables section");
      return insertAt(script, next.index, text);
    }
    case "preset-value": {
      const section = need(sectionSpan(script, "Global Preset Declarations"), "Global Preset Declarations section");
      const next = before((name) => namedBlockSpan(script, `preset-value:${name}`));
      if (next !== undefined) return insertAt(script, next, text);
      const declarations = [...script.slice(section.start, section.end).matchAll(/^\S[^\r\n]*;\r?\n/gm)];
      const last = declarations.at(-1);
      return insertAt(script, last ? section.start + last.index + last[0].length : section.start, text);
    }
    case "presets": {
      // After Trigger Variables, before custom script, the functions and the triggers.
      const next = need(/^\/\/-+\r?\n\/\/ (Custom Script\r?\n|Global Functions\r?\n|Trigger: |Trigger Initialization\r?\n)/m.exec(script), "Trigger Initialization section");
      return insertAt(script, next.index, text);
    }
    case "custom-scripts": {
      const next = need(/^\/\/-+\r?\n\/\/ (Global Functions\r?\n|Trigger: |Trigger Initialization\r?\n)/m.exec(script), "Trigger Initialization section");
      return insertAt(script, next.index, text);
    }
    case "custom-script-init-call": {
      // After InitGlobals' call, or InitLibs' where there is none.
      const map = need(functionSpan(script, "void InitMap () {"), "InitMap");
      const after = lineMatching(script, "    InitGlobals\\(\\);", map.start, map.end) ?? need(lineMatching(script, "    InitLibs\\(\\);", map.start, map.end), "InitLibs() call in InitMap");
      return insertAt(script, after.end, text);
    }
    case "custom-script": {
      const section = need(customScriptSection(script), "Custom Script section");
      const init = lineMatching(script, "void InitCustomScript \\(\\) \\{", section.start, section.end);
      return insertAt(script, before((name) => namedBlockSpan(script, `custom-script:${name}`)) ?? init?.start ?? section.end, text);
    }
    case "custom-script-init": {
      const init = need(functionSpan(script, "void InitCustomScript () {"), "InitCustomScript");
      return insertAt(script, before((name) => namedBlockSpan(script, `custom-script-init:${name}`)) ?? init.close, text);
    }
    default:
      throw new Error(`Unknown Galaxy block ${piece.id}`);
  }
}

/** The names a script declares for triggers (gt_) and globals (gv_). */
function declaredNames(script: string): Set<string> {
  const names = new Set<string>();
  for (const title of ["Trigger Variables", "Global Variables"]) {
    const section = sectionSpan(script, title);
    if (!section) continue;
    for (const match of script.slice(section.start, section.end).matchAll(/^\S[^\r\n]* (g[tv]_\w+);/gm)) names.add(editorForm(match[1]!));
  }
  const functions = sectionSpan(script, "Global Function Declarations");
  if (functions) for (const match of script.slice(functions.start, functions.end).matchAll(/^\S[^\r\n(]* (gf_\w+) \(/gm)) names.add(match[1]!);
  const structures = sectionSpan(script, "Global Structures");
  if (structures) for (const match of script.slice(structures.start, structures.end).matchAll(/^struct (gs_\w+) \{/gm)) names.add(match[1]!);
  const presets = sectionSpan(script, "Global Preset Declarations");
  if (presets) for (const match of script.slice(presets.start, presets.end).matchAll(/^const \S+ (ge_\w+) = /gm)) names.add(match[1]!);
  return names;
}

/**
 * `existing` (the Editor's MapScript.galaxy) with the blocks the previous compile wrote
 * (`previous`, by id) taken out and the Compiled blocks of `generated` (a whole script as
 * writeMapScript writes it from the Compiled triggers, or none) put in.
 */
export function spliceMapScript(
  existing: string,
  generated: string | undefined,
  previous: readonly string[],
  /** Script names (gt_, gv_) of Compiled triggers and globals the author kept: their blocks are left as the script has them, and not added. */
  skip: ReadonlySet<string> = new Set(),
  /** The spliced Triggers' globals and triggers, each by the script names it may have, in its folder tree's order (triggerTreeScriptNames); without it, each block goes at the end of its section. */
  order: readonly (readonly string[])[] = [],
): { readonly content: string; readonly blocks: GalaxyBlock[] } {
  // Lines inside a block go before the lines that hold them; removing in reverse record order keeps that.
  let script = existing;
  for (const id of [...previous].reverse()) script = removeBlock(script, id);
  if (generated === undefined) return { content: script, blocks: [] };
  const eol = eolOf(existing);
  const skipped = new Set([...skip].map(editorForm));
  const pieces = generatedPieces(generated, script).filter((piece) => {
    const name = /^(?:trigger-variable|trigger|trigger-init|variable|variable-init|function-declaration|function):(.*)$/.exec(piece.id)?.[1];
    return name === undefined || !skipped.has(editorForm(name));
  });
  const taken = declaredNames(script);
  for (const piece of pieces) {
    const name = /^(?:trigger-variable|variable|function-declaration|structure|preset-value):(.*)$/.exec(piece.id)?.[1];
    const kind = name?.startsWith("gt_") ? "trigger" : name?.startsWith("gf_") ? "function" : name?.startsWith("gs_") ? "record" : name?.startsWith("ge_") ? "preset value" : "variable";
    if (name && taken.has(editorForm(name))) throw new Error(`MapScript.galaxy already declares ${name}, a Kept ${kind}; the compile's would have the same script name`);
  }
  for (const piece of pieces) script = insertPiece(script, piece, eol, order);
  return { content: script, blocks: pieces.map((piece) => ({ id: piece.id, fingerprint: fingerprint(piece.text.replace(/\r?\n/g, eol)) })) };
}

/** The sections the compile writes only to hold a Blueprint's elements, each by the kind of block it holds, which it is recorded before. */
const OWN_SECTIONS: Readonly<Record<string, string>> = {
  "function-declarations": "function-declaration",
  functions: "function",
  structures: "structure",
  presets: "preset-value",
  "preset-declarations": "preset-value",
  "custom-script-init-call": "custom-script",
  "custom-scripts": "custom-script",
};

/**
 * The blocks of a whole script the compile wrote (no Kept triggers beside it): each trigger's and
 * global's, as a later splice would find them once the Editor has saved the script with Kept
 * triggers in it. Its includes and library inits stay, as the Kept script's own.
 */
export function scriptBlocks(script: string): GalaxyBlock[] {
  const eol = eolOf(script);
  const pieces = generatedPieces(script, script);
  // The sections the compile writes only for a Blueprint's elements are its own (no Editor-saved script was there to hold them): recorded before
  // what they hold, in the order a splice gives them, so a later splice takes them out once empty.
  const sections = generatedPieces(script, "").filter((piece) => piece.id in OWN_SECTIONS);
  const out: Piece[] = [];
  const placed = new Set<string>();
  const place = (kind: string): void => {
    for (const section of sections) {
      if (OWN_SECTIONS[section.id] !== kind || placed.has(section.id)) continue;
      out.push(section);
      placed.add(section.id);
    }
  };
  for (const piece of pieces) {
    place(piece.id.split(":")[0]!);
    out.push(piece);
  }
  for (const section of sections) if (!placed.has(section.id)) out.push(section);
  return out.map((piece) => ({ id: piece.id, fingerprint: fingerprint(piece.text.replace(/\r?\n/g, eol)) }));
}

/**
 * Where a Kept element's Galaxy is in the Editor's script: a trigger's section (`gt_<name>`), from
 * the rule before its `// Trigger:` comment to past the blank line after its _Init, or a function's
 * definition (`gf_<name>`), from its signature to past the blank line after its closing brace; for a
 * function that runs in its own thread, from its `auto_gf_<name>_Trigger` global to past the blank
 * line after its trigger's function.
 */
export function keptElementSpan(script: string, name: string): { readonly start: number; readonly end: number } | undefined {
  if (name.startsWith("gt_")) return triggerSpan(script, name);
  // As a library's definition is found (a thread's globals and trigger function with it), then the blank line after it.
  const span = definitionSpan(script, name);
  if (!span) return undefined;
  const blank = /^\r?\n/.exec(script.slice(span.end));
  return { start: span.start, end: span.end + (blank ? blank[0].length : 0) };
}

// ---- A mod library's Galaxy, spliced as text. ----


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
