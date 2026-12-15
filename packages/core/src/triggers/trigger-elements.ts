// A map's Triggers file as elements (ADR-0032): parsed once into its `<Element>`s and the lines
// between them (the XML declaration, Root and its item lines, a library's opening and closing), and
// written back by joining them, so a file read and written unchanged is byte for byte the same.
// The map triggers model (map-triggers.ts) reads a package's Triggers into one, and splices the
// compile's elements in beside the Kept ones on it (ADR-0010): an element is removed, replaced or
// added whole, an item line taken out of Root or a folder or added to Root, and every other line
// stays as the Editor wrote it.
//
// The Editor writes Triggers as a Root list of items (triggers, variables, categories) followed by
// one flat list of elements, each a trigger, variable, category, function call or parameter, tied
// together by Id. A custom trigger library is the same list inside a `<Library Id>` block, its
// item lines and references naming the library. Each element and line knows which list it is in:
// a map's own (outside every library it embeds) or a library's, by its Id (TriggersScope).
//
// An element is known by its type and Id together, as the Triggers reader knows it: an older Editor
// save numbers each type apart, so a Kept global and a Kept call can share an Id.

import { type CompileRecordEntry, fingerprint, type KeptEntry } from "../domain/compile-record.js";
import { xmlAttribute as attr, type XmlNode, xmlTree } from "../util/xml.js";
import { elementKey, readTriggerElement, type TriggersFile, type TriggerXmlElement } from "./triggers-file.js";

/** A line of the file outside every element: the XML declaration, Root and its item lines, a library's opening and closing. */
export type TriggersLine = { readonly kind: "line"; readonly scope: string | undefined; readonly text: string };
/** One `<Element Type Id>` of the file, from the start of its opening line to past its closing line. */
export type TriggersElement = { readonly kind: "element"; readonly scope: string | undefined; readonly type: string; readonly id: string; readonly text: string };
export type TriggersNode = TriggersLine | TriggersElement;

/**
 * Which trigger list of a Triggers file is read or spliced: a map's own (no library, the default),
 * outside every library the map embeds, or the custom library `library`, a mod's.
 */
export type TriggersScope = { readonly library?: string | undefined };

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
const ITEM_LINE_START = /^[ \t]*<Item Type="([^"]+)"(?: Library="[^"]*")? Id="([^"]+)"\/>/;
const ELEMENT_OPEN = /^[ \t]*<Element Type="([^"]+)" Id="([^"]+)"(\/?)>/;
const LIBRARY_OPEN = /^[ \t]*<Library Id="([^"]+)"(\/?)>/;
const LIBRARY_CLOSE = /^[ \t]*<\/Library>/;
const REFERENCE = (): RegExp => /<\w+ Type="(\w+)"(?: Library="([^"]*)")? Id="([^"]+)"\/>/g;

/** A key of an element or item: its type and Id. */
const keyOf = (item: { readonly type: string; readonly id: string }): string => elementKey(item.type, item.id);

/** `text` split into its lines, each with its line ending (the last may have none). */
const linesOf = (text: string): string[] => (text === "" ? [] : text.split(/(?<=\n)/));

/**
 * An item line of a list, filed in Root (`inRoot`) or in a trigger folder (`folder`, a Category
 * element of the list, which holds the line): what files a trigger, global or other item.
 */
type ItemLine = {
  readonly type: string;
  readonly id: string;
  readonly text: string;
  readonly inRoot: boolean;
  readonly folder?: string;
  /** The node holding the line: the line itself in Root, or its folder's element. */
  readonly node: TriggersNode;
};

/** A list's elements by key (the last of a key, as a reader keeps it), its item lines, and each node's place in the file. */
type View = { readonly all: ReadonlyMap<string, TriggersElement>; readonly lines: readonly ItemLine[]; readonly at: ReadonlyMap<TriggersNode, number> };

export class TriggerElements {
  /** The file's line ending: the Editor writes CRLF. */
  readonly eol: string;
  readonly nodes: readonly TriggersNode[];
  private readonly views = new Map<string | undefined, View>();

  private constructor(nodes: readonly TriggersNode[], eol: string) {
    this.nodes = nodes;
    this.eol = eol;
  }

  /** `text`, a whole Triggers file, read into its elements and the lines between them. */
  static parse(text: string): TriggerElements {
    const lines = linesOf(text);
    const nodes: TriggersNode[] = [];
    let library: string | undefined;
    for (let index = 0; index < lines.length; index++) {
      const line = lines[index]!;
      if (library === undefined) {
        const open = LIBRARY_OPEN.exec(line);
        if (open) {
          nodes.push({ kind: "line", scope: undefined, text: line });
          if (!open[2]) library = open[1]!;
          continue;
        }
      } else if (LIBRARY_CLOSE.test(line)) {
        nodes.push({ kind: "line", scope: undefined, text: line });
        library = undefined;
        continue;
      }
      const element = ELEMENT_OPEN.exec(line);
      if (!element) {
        nodes.push({ kind: "line", scope: library, text: line });
        continue;
      }
      let end = index;
      if (!element[3]) while (end < lines.length - 1 && !lines[end]!.includes("</Element>")) end++;
      nodes.push({ kind: "element", scope: library, type: element[1]!, id: element[2]!, text: lines.slice(index, end + 1).join("") });
      index = end;
    }
    return new TriggerElements(nodes, text.includes("\r\n") ? "\r\n" : "\n");
  }

  /** The model of `triggers`: itself, or the file parsed. */
  static of(triggers: string | TriggerElements): TriggerElements {
    return typeof triggers === "string" ? TriggerElements.parse(triggers) : triggers;
  }

  /** The file as text: every element and line, in order. */
  write(): string {
    return this.nodes.map((node) => node.text).join("");
  }

  /** These elements with `nodes` in their place, in the same line ending. */
  private with(nodes: readonly TriggersNode[]): TriggerElements {
    return new TriggerElements(nodes, this.eol);
  }

  /** The map's own elements read into their tags (triggers-file.ts), each placed in the written file, with the node each is: made once, from these elements. */
  private derived: { readonly file: TriggersFile; readonly nodes: ReadonlyMap<TriggerXmlElement, TriggersElement> } | undefined;

  /** The map's own elements read into their tags, by type and Id, as readTriggersFile reads them. */
  file(): TriggersFile {
    if (!this.derived) {
      const elements = new Map<string, TriggerXmlElement>();
      const ids = new Set<string>();
      const nodes = new Map<TriggerXmlElement, TriggersElement>();
      let at = 0;
      for (const node of this.nodes) {
        const element = node.kind === "element" ? readTriggerElement(node.text, at, this.eol) : undefined;
        if (element) {
          ids.add(element.id);
          elements.set(keyOf(element), element);
          nodes.set(element, node as TriggersElement);
        }
        at += node.text.length;
      }
      this.derived = { file: { text: this.write(), eol: this.eol, elements, ids }, nodes };
    }
    return this.derived.file;
  }

  /** The map's own elements (outside every library) as XML trees, by type and Id, as the library reader reads them (library-xml.ts). */
  xmlElements(): Map<string, XmlNode> {
    const out = new Map<string, XmlNode>();
    for (const node of this.nodes) {
      if (node.kind !== "element" || node.scope !== undefined) continue;
      const element = xmlTree(node.text).find((each) => each.name === "Element");
      if (element) out.set(elementKey(attr(element, "Type") ?? "", attr(element, "Id") ?? ""), element);
    }
    return out;
  }

  /** The node `element` (of file()) is. */
  private nodeOf(element: TriggerXmlElement): TriggersElement {
    this.file();
    const node = this.derived!.nodes.get(element);
    if (!node) throw new Error(`Triggers has no ${element.type} ${element.id} of these elements`);
    return node;
  }

  /**
   * These elements with each of `edits`' elements (of file()) written as its text gives it: an
   * element's whole XML, in its place, or none to take it out; and each text of `after` (whole
   * elements) put after its element, in order.
   */
  edited(edits: ReadonlyMap<TriggerXmlElement, string | undefined>, after: ReadonlyMap<TriggerXmlElement, string> = new Map()): TriggerElements {
    const replace = new Map<TriggersNode, string | undefined>([...edits].map(([element, text]) => [this.nodeOf(element), text]));
    const insert = new Map<TriggersNode, string>([...after].map(([element, text]) => [this.nodeOf(element), text]));
    const out: TriggersNode[] = [];
    for (const node of this.nodes) {
      const text = replace.has(node) ? replace.get(node) : node.text;
      if (text !== undefined) out.push(...(text === node.text ? [node] : TriggerElements.parse(text).nodes.map((each) => ({ ...each, scope: node.scope }))));
      const added = insert.get(node);
      if (added !== undefined) out.push(...TriggerElements.parse(added).nodes.map((each) => ({ ...each, scope: node.scope })));
    }
    return this.with(out);
  }

  /** These elements with `text` (whole lines) put in at the start of `scope`'s Root (`at: "root"`) or after its closing line (`at: "elements"`), or before the file's `</TriggerData>` line (`at: "end"`). */
  inserted(at: "root" | "elements" | "end", text: string, scope: TriggersScope = {}): TriggerElements {
    const { open, close } = this.rootSpan(scope);
    const index = at === "root" ? open + 1 : at === "elements" ? close + 1 : this.elementsEnd({});
    if ((at === "end" ? index : open) < 0 || (at === "elements" && close < 0)) throw new Error(`Triggers has no ${at === "end" ? "</TriggerData>" : "Root"} to add elements at`);
    return this.with([...this.nodes.slice(0, index), ...TriggerElements.parse(text).nodes.map((node) => ({ ...node, scope: scope.library })), ...this.nodes.slice(index)]);
  }

  /** Whether the file has a `<Library Id>` block for `library` (an empty one too). */
  hasLibrary(library: string): boolean {
    return this.nodes.some((node) => node.kind === "line" && LIBRARY_OPEN.exec(node.text)?.[1] === library);
  }

  /** Whether `node` is in `scope`'s list. */
  private static inScope(node: TriggersNode, scope: TriggersScope): boolean {
    return node.scope === scope.library;
  }

  /** Where `scope`'s Root list opens and closes (the lines holding `<Root>` and `</Root>`), by node index, or -1 for each. */
  private rootSpan(scope: TriggersScope): { readonly open: number; readonly close: number } {
    const open = this.nodes.findIndex((node) => node.kind === "line" && TriggerElements.inScope(node, scope) && node.text.includes("<Root>"));
    if (open < 0) return { open: -1, close: -1 };
    // The line closing it, or (as one line) the line opening it.
    if (this.nodes[open]!.text.indexOf("</Root>", this.nodes[open]!.text.indexOf("<Root>")) >= 0) return { open, close: open };
    const close = this.nodes.findIndex((node, index) => index > open && node.text.includes("</Root>"));
    return { open, close };
  }

  /** `scope`'s elements by key, its item lines in file order, and each node's index. */
  private view(scope: TriggersScope): View {
    const cached = this.views.get(scope.library);
    if (cached) return cached;
    const at = new Map(this.nodes.map((node, index) => [node, index]));
    const all = new Map<string, TriggersElement>();
    for (const node of this.nodes) if (node.kind === "element" && TriggerElements.inScope(node, scope)) all.set(keyOf(node), node);
    const folders = new Set([...all.values()].filter((element) => element.type === "Category"));
    const { open, close } = this.rootSpan(scope);
    const lines: ItemLine[] = [];
    this.nodes.forEach((node, index) => {
      if (!TriggerElements.inScope(node, scope)) return;
      if (node.kind === "line") {
        const match = ITEM_LINE_START.exec(node.text);
        if (match && open >= 0 && index > open && index < close) lines.push({ type: match[1]!, id: match[2]!, text: node.text, inRoot: true, node });
        return;
      }
      if (!folders.has(node)) return;
      // A folder's item lines, past its opening line.
      for (const line of linesOf(node.text).slice(1)) {
        const match = ITEM_LINE_START.exec(line);
        if (match) lines.push({ type: match[1]!, id: match[2]!, text: line, inRoot: false, folder: node.id, node });
      }
    });
    const view = { all, lines, at };
    this.views.set(scope.library, view);
    return view;
  }

  /** The item `item` (its element) and every call and parameter it reaches in `scope`'s list, in file order. */
  private owned(item: { readonly type: string; readonly id: string }, scope: TriggersScope): TriggersElement[] {
    const { all, at } = this.view(scope);
    const found = new Map<string, TriggersElement>();
    const visit = (element: TriggersElement): void => {
      if (found.has(keyOf(element))) return;
      found.set(keyOf(element), element);
      // A category's item lines file other items, which it doesn't own.
      if (element.type === "Category") return;
      for (const match of element.text.matchAll(REFERENCE())) {
        // A reference into another library (Ntve's functions, say) is never this list's own.
        if (match[2] !== scope.library) continue;
        const child = all.get(elementKey(match[1]!, match[3]!));
        // A trigger's own Variable lines are its local variables; a function's own ParamDef, SubFuncType and Variable lines are its definition's;
        // a preset type's Item lines are its values, a structure's Variable lines its members.
        if (child && (OWNED_TYPES.has(child.type) || ITEM_OWNED[element.type]?.has(child.type))) visit(child);
      }
    };
    const root = all.get(keyOf(item));
    if (root) visit(root);
    return [...found.values()].sort((a, b) => at.get(a)! - at.get(b)!);
  }

  /** A filed item's whole XML: its item line and its elements, for its fingerprint. */
  private itemText(line: ItemLine, scope: TriggersScope): string {
    return [line.text, ...this.owned(line, scope).map((element) => element.text)].join("");
  }

  /** Every item line of `scope`, in Root or in a trigger folder. */
  itemLines(scope: TriggersScope = {}): readonly Omit<ItemLine, "node">[] {
    return this.view(scope).lines;
  }

  /**
   * Each item of `scope`'s list a splice writes (a trigger, global variable, library function,
   * category, preset type, structure, comment or custom script), filed in Root or a folder, by
   * element key (type and Id): its type, Id and whole XML, as a record's fingerprint is taken of it.
   */
  itemTexts(scope: TriggersScope = {}): Map<string, { readonly type: string; readonly id: string; readonly text: string }> {
    const out = new Map<string, { type: string; id: string; text: string }>();
    for (const line of this.view(scope).lines) if (itemKind(line.type)) out.set(keyOf(line), { type: line.type, id: line.id, text: this.itemText(line, scope) });
    return out;
  }

  /**
   * Each item `scope` files in Root or a folder, by element key (type and Id): its type and Id, the
   * folder it's in (none for Root) and the elements it owns, in order, each with LF line ends and
   * none after it.
   */
  items(scope: TriggersScope = {}): Map<string, { readonly type: string; readonly id: string; readonly folder?: string; readonly elements: readonly string[] }> {
    const out = new Map<string, { type: string; id: string; folder?: string; elements: string[] }>();
    for (const line of this.view(scope).lines) {
      out.set(keyOf(line), { type: line.type, id: line.id, ...(line.folder ? { folder: line.folder } : {}), elements: this.owned(line, scope).map((element) => element.text.replace(/\r?\n$/, "").replace(/\r\n/g, "\n")) });
    }
    return out;
  }

  /** Each Compiled item these elements hold (one with its own elements here, not just a line filing a Kept one), with its fingerprint. */
  compiledItems(scope: TriggersScope = {}): SplicedItem[] {
    const { all, lines } = this.view(scope);
    const seen = new Set<string>();
    return lines.flatMap((line) => {
      const kind = itemKind(line.type);
      if (!kind || !all.has(keyOf(line)) || seen.has(keyOf(line))) return [];
      seen.add(keyOf(line));
      return [{ kind, id: line.id, fingerprint: fingerprint(this.itemText(line, scope)) }];
    });
  }

  /**
   * The Kept items of `scope`'s list: every item but those `compiled` lists (by element key). On a
   * Mission, filed in Root or a folder (the compile's own too); in a mod's library, filed in Root,
   * as before Trigger Folders (its categories are the Mod Blueprint's).
   */
  keptItems(compiled: ReadonlySet<string>, scope: TriggersScope = {}): { readonly type: string; readonly id: string }[] {
    return this.view(scope)
      .lines.filter((item) => (compilesFolders(scope) || item.inRoot) && !compiled.has(keyOf(item)))
      .map(({ type, id }) => ({ type, id }));
  }

  /**
   * These elements (the package's) with the previous compile's items (`previous`, by element key)
   * taken out and those of `generated` (a whole Triggers file's, or none) put in. One the author
   * has filed in a trigger folder of their own stays filed there, unless `generated` is a mod
   * library's that files it in a category of its own; one `generated` files in Root goes at the
   * end of Root, and the author's folders are never written. A mod library's category files its
   * items itself, Kept ones too, so a Kept item it no longer files would be lost, and is refused.
   * On a Mission, a Kept item the author filed in a folder an earlier compile wrote stays in it, or
   * goes to the end of Root once the compile no longer writes that folder. A Compiled element whose
   * Id a Kept one has is refused, unless it replaces the package's element of its own type and Id,
   * whose Id an older save already shared.
   */
  splice(
    generated: TriggerElements | undefined,
    previous: ReadonlySet<string>,
    /** Compiled items the author kept (compile-map --keep), by element key: left as the package has them, and not added. */
    skip: ReadonlySet<string> = new Set(),
    /** The trigger list spliced, in these elements and `generated` alike: a map's own by default. */
    scope: TriggersScope = {},
    /**
     * Items written in place, by element key: one the package has already (in `previous`) keeps its
     * Root line where it stands, and its elements go where its old ones began, rather than at the
     * ends of Root and the file. A Mission Blueprint's own elements (ADR-0026), so one converted
     * from Kept stays where the Editor had it.
     */
    inPlace: ReadonlySet<string> = new Set(),
  ): { readonly elements: TriggerElements; readonly items: SplicedItem[] } {
    const eol = this.eol;
    if (scope.library !== undefined && !this.hasLibrary(scope.library)) throw new Error(`Triggers has no library ${scope.library} to add the compile's triggers to`);
    const opened = this.withRootOpened(scope);
    const { all, lines } = opened.view(scope);
    const freshView = generated?.view(scope);
    const freshElements = freshView?.all ?? new Map<string, TriggersElement>();
    const generatedLines = freshView?.lines ?? [];
    // In a folder the author kept (--keep): it files its items as the package has it.
    const inKeptFolder = (line: { readonly folder?: string }): boolean => line.folder !== undefined && skip.has(elementKey("Category", line.folder));
    const allFresh = generatedLines.filter((line) => !skip.has(keyOf(line)));
    // The items the compile writes: each with elements of its own in `generated`, once.
    const items = [...new Map(allFresh.filter((line) => itemKind(line.type) && freshElements.has(keyOf(line))).map((line) => [keyOf(line), line])).values()];
    const freshLines = allFresh.filter((line) => !inKeptFolder(line));
    const inFreshFolder = new Set(freshLines.filter((line) => line.folder !== undefined).map(keyOf));
    const inFreshRoot = new Set(freshLines.filter((line) => line.inRoot).map(keyOf));
    // Where the compile files each item, those the author kept (--keep) too: one they filed in a folder of their own stays there.
    const inFreshFolderAll = new Set(generatedLines.filter((line) => line.folder !== undefined && !inKeptFolder(line)).map(keyOf));
    // The previous compile's items, by the item lines filing them in Root or a folder: a trigger's comment or local variable may share an item's Id in an older map, but is no item.
    const previousLines = lines.filter((line) => previous.has(keyOf(line)) && itemKind(line.type));
    // Once each: an item may be filed both in Root and in a folder.
    const filedItems = new Set(previousLines.map((line) => all.get(keyOf(line))).filter((element): element is TriggersElement => element !== undefined));
    // One whose line is gone (a hand edit) is still the previous compile's, when no filed item has its Id and no element references it as its own.
    const references = new Set([...all.values()].flatMap((element) => [...element.text.matchAll(REFERENCE())].filter((match) => match[2] === scope.library).map((match) => elementKey(match[1]!, match[3]!))));
    const filedKeys = new Set(lines.map(keyOf));
    const unfiled = [...all.values()].filter((element) => previous.has(keyOf(element)) && itemKind(element.type) && !filedKeys.has(keyOf(element)) && !references.has(keyOf(element)));
    const previousItems = [...filedItems, ...unfiled];
    const cutElements = previousItems.flatMap((element) => opened.owned(element, scope));
    const cutSet = new Set<TriggersNode>(cutElements);
    const insideCut = (line: ItemLine): boolean => !line.inRoot && cutSet.has(line.node);
    // The items written in place: each the compile writes that the package has as a previous item.
    const placed = new Set(items.map(keyOf).filter((each) => inPlace.has(each) && previousItems.some((element) => keyOf(element) === each)));
    // Each one's Root line stays where it is, when the compile files it in Root alone.
    const placedInRoot = new Set(lines.filter((line) => line.inRoot && placed.has(keyOf(line)) && inFreshRoot.has(keyOf(line)) && !inFreshFolder.has(keyOf(line))).map(keyOf));
    // A Mission's compile works out its own folders and never files a Kept item; a Mod Blueprint's categories file every item they hold.
    const compileFiles = compilesFolders(scope);
    // Filed in a folder the compile doesn't write, by the author, and given Root by the compile (or, on a Mission, a folder of the compile's): its line stays where it is.
    const filed = new Set(lines.filter((line) => !line.inRoot && !insideCut(line) && !inKeptFolder(line) && ((inFreshRoot.has(keyOf(line)) && !inFreshFolder.has(keyOf(line))) || (compileFiles && inFreshFolderAll.has(keyOf(line))))).map(keyOf));
    const cutLines = lines.filter((line) => !insideCut(line) && !filed.has(keyOf(line)) && !inKeptFolder(line) && (previous.has(keyOf(line)) || inFreshFolderAll.has(keyOf(line)) || (line.inRoot && inFreshRoot.has(keyOf(line)))) && !(line.inRoot && placedInRoot.has(keyOf(line))));
    // A Kept item filed in a folder the compile now writes, which no longer files it, would be lost; one the author kept (--keep) counts as filed where the compile files it.
    const filedAnywhere = new Set(generatedLines.filter((line) => !inKeptFolder(line)).map(keyOf));
    const lost = lines.filter((line) => insideCut(line) && !previous.has(keyOf(line)) && !filedAnywhere.has(keyOf(line)) && itemKind(line.type) !== undefined);
    if (lost.length > 0 && !compileFiles) throw new Error(`The compile writes the folder${lost.length === 1 ? "" : "s"} ${[...new Set(lost.map((line) => line.folder))].join(", ")} without the Kept ${lost.map((line) => `${line.type} ${line.id}`).join(", ")} filed there: file ${lost.length === 1 ? "it" : "each"} in the Blueprint (in a category or Root), or it would be lost`);
    // On a Mission, such an item stays in its folder when the compile still writes that folder, else goes in Root.
    const writesFolder = (id: string | undefined): id is string => id !== undefined && items.some((item) => item.type === "Category" && item.id === id);
    const keptInFolder = new Map<string, Map<string, string>>();
    for (const line of lost) if (writesFolder(line.folder)) keptInFolder.set(line.folder, (keptInFolder.get(line.folder) ?? new Map<string, string>()).set(keyOf(line), line.text));
    const folderOrder = (id: string): string[] => lines.filter((line) => line.folder === id).map(keyOf);
    const keptToRoot = lost.filter((line) => !writesFolder(line.folder)).map((line) => line.text);
    const asLines = (text: string): string => text.replace(/\r?\n/g, eol).replace(new RegExp(`(${eol})?$`), eol);
    // A compiled element as it is written: a Mission's folder refiled with the Kept items it keeps.
    const writtenText = (element: TriggersElement): string => (element.type === "Category" ? refiled(element.text, filed, keptInFolder.get(element.id) ?? new Map(), folderOrder(element.id)) : element.text);
    const fresh = (text: string): TriggersNode[] => TriggerElements.parse(text).nodes.map((node) => ({ ...node, scope: scope.library }));
    // Each placed item's elements go where its first old one began.
    const placedElements = new Set<string>();
    const replacements = new Map<TriggersNode, TriggersNode[]>();
    for (const each of placed) {
      const now = generated!.owned(items.find((item) => keyOf(item) === each)!, scope);
      for (const element of now) placedElements.add(keyOf(element));
      // Its old elements begin with its own element, which made it a previous item.
      const old = opened.owned(all.get(each)!, scope);
      replacements.set(old[0]!, fresh(now.map((element) => asLines(writtenText(element))).join("")));
    }
    // A folder of the author's that loses an item line keeps its other lines.
    const cutFromFolder = new Map<TriggersNode, Set<string>>();
    for (const line of cutLines) if (!line.inRoot) cutFromFolder.set(line.node, (cutFromFolder.get(line.node) ?? new Set()).add(line.text));
    const cutRoot = new Set(cutLines.filter((line) => line.inRoot).map((line) => line.node));
    const out: TriggersNode[] = [];
    for (const node of opened.nodes) {
      const replacement = replacements.get(node);
      if (replacement) out.push(...replacement);
      else if (cutSet.has(node) || cutRoot.has(node)) continue;
      else if (cutFromFolder.has(node)) out.push({ ...node, text: withoutLines(node.text, cutFromFolder.get(node)!) });
      else out.push(node);
    }
    let kept = opened.with(out);

    const rootLines = [...keptToRoot, ...freshLines.filter((line) => line.inRoot && !filed.has(keyOf(line)) && !placedInRoot.has(keyOf(line))).map((line) => line.text)].map(asLines).join("");
    if (generated === undefined && rootLines === "") return { elements: kept, items: [] };
    const { open: rootOpen, close: rootEnd } = kept.rootSpan(scope);
    if (rootOpen < 0 || rootEnd < 0) throw new Error("Triggers has no Root list to add the compile's triggers to");
    kept = kept.with([...kept.nodes.slice(0, rootEnd), ...fresh(rootLines), ...kept.nodes.slice(rootEnd)]);
    if (generated === undefined) return { elements: kept, items: [] };

    // A Kept element by its Id alone: a Compiled element may have no Id a Kept one of any type has, as the Editor numbers them.
    const keptIds = new Map([...kept.view(scope).all.values()].map((element) => [element.id, element]));
    // The exception: one that replaces the package's own element of its type and Id (a converted Kept item), whose Id an older save already shared.
    const replaced = new Set(cutElements.map(keyOf));
    // The compile's elements in the order it wrote them, which for a library is the Editor's.
    const written = new Map<string, TriggersElement>();
    for (const item of items) for (const element of generated.owned(item, scope)) if (!placedElements.has(keyOf(element))) written.set(keyOf(element), element);
    const freshAt = freshView!.at;
    const blocks: string[] = [];
    for (const element of [...written.values()].sort((a, b) => freshAt.get(a)! - freshAt.get(b)!)) {
      const clash = replaced.has(keyOf(element)) ? undefined : keptIds.get(element.id);
      if (clash) throw new Error(`The compile's ${element.type} ${element.id} has the element Id of a Kept ${clash.type} in Triggers; not compiled`);
      blocks.push(writtenText(element));
    }
    const dataClose = kept.elementsEnd(scope);
    if (dataClose < 0) throw new Error(`Triggers has no ${scope.library === undefined ? "</TriggerData>" : `</Library> for ${scope.library}`} to add the compile's triggers before`);
    kept = kept.with([...kept.nodes.slice(0, dataClose), ...fresh(blocks.map(asLines).join("")), ...kept.nodes.slice(dataClose)]);
    const spliced = generated.compiledItems(scope).filter((item) => !skip.has(recordedItemKey(item)));
    if (!compileFiles) return { elements: kept, items: spliced };
    // A Mission's folder is recorded as the package has it, without those the author filed elsewhere, and without the Item lines it doesn't own (compileFolderText).
    const inPackage = kept.itemTexts(scope);
    const own = new Set(spliced.map(recordedItemKey));
    return {
      elements: kept,
      items: spliced.map((item) => {
        const folder = item.kind === "category" ? inPackage.get(recordedItemKey(item)) : undefined;
        return folder ? { ...item, fingerprint: fingerprint(compileFolderText(folder.text, (each) => own.has(each))) } : item;
      }),
    };
  }

  /** These elements with `scope`'s Root opened up where the Editor saved it empty (`<Root/>`), so items can go in it. */
  private withRootOpened(scope: TriggersScope): TriggerElements {
    const at = this.nodes.findIndex((node) => node.kind === "line" && TriggerElements.inScope(node, scope) && /^([ \t]*)<Root\s*\/>/.test(node.text));
    if (at < 0) return this;
    const node = this.nodes[at]!;
    const opened = node.text.replace(/^([ \t]*)<Root\s*\/>/, (_, indent: string) => `${indent}<Root>${this.eol}${indent}</Root>`);
    return this.with([...this.nodes.slice(0, at), ...linesOf(opened).map((text): TriggersLine => ({ kind: "line", scope: node.scope, text })), ...this.nodes.slice(at + 1)]);
  }

  /** The index of the node `scope`'s new elements go before: its `</Library>` line, or the file's `</TriggerData>` line; -1 where it has none. */
  private elementsEnd(scope: TriggersScope): number {
    if (scope.library === undefined) return this.nodes.findIndex((node) => node.kind === "line" && node.scope === undefined && /^[ \t]*<\/TriggerData>/.test(node.text));
    const open = this.nodes.findIndex((node) => node.kind === "line" && LIBRARY_OPEN.exec(node.text)?.[1] === scope.library);
    if (open < 0 || LIBRARY_OPEN.exec(this.nodes[open]!.text)?.[2]) return -1;
    return this.nodes.findIndex((node, index) => index > open && node.kind === "line" && LIBRARY_CLOSE.test(node.text));
  }
}

/** `text` without the lines of `drop` (whole lines, each with its line ending). */
function withoutLines(text: string, drop: ReadonlySet<string>): string {
  return linesOf(text)
    .filter((line) => !drop.has(line))
    .join("");
}

/**
 * Whether the compile works out the folders of `scope`'s list itself, filing only its own items in
 * them: a Mission's Trigger Folders. A mod's library is filed by its Mod Blueprint's categories,
 * which file Kept items too.
 */
const compilesFolders = (scope: TriggersScope): boolean => scope.library === undefined;

/**
 * A Mission's compile folder's text (its item text, as itemTexts has it) as its record's
 * fingerprint covers it: without the Item lines of items the compile doesn't own there (`owns`, by element key), so the
 * author filing a Kept item in it, or a Compiled one out of it into their own folder, is no Editor
 * change. The author's filing wins (TriggerElements.splice).
 */
export function compileFolderText(text: string, owns: (key: string) => boolean): string {
  return text.replace(ITEM_LINE(), (line, type: string, id: string) => (owns(elementKey(type, id)) ? line : "\0")).replace(/^\0\r?\n/gm, "");
}

/**
 * A folder's element `text` without the item lines of `drop`, and with the Kept lines `add` (whole
 * lines), each put back after the item it followed in the package's folder (`order`, in order), or
 * first when nothing before it is still there. Items are known by their element keys throughout.
 */
function refiled(text: string, drop: ReadonlySet<string>, add: ReadonlyMap<string, string>, order: readonly string[]): string {
  const kept = text.replace(ITEM_LINE(), (line, type: string, id: string) => (drop.has(elementKey(type, id)) ? "\0" : line)).replace(/^\0\r?\n/gm, "");
  if (add.size === 0) return kept;
  const lineEnd = (index: number): number => {
    const newline = kept.indexOf("\n", index);
    return newline < 0 ? kept.length : newline + 1;
  };
  const lines = [...kept.matchAll(ITEM_LINE())].map((match) => ({ key: elementKey(match[1]!, match[2]!), text: kept.slice(match.index, lineEnd(match.index + match[0].length)) }));
  for (const [item, line] of add) {
    const before = order.slice(0, order.indexOf(item)).reverse().find((each) => lines.some((other) => other.key === each));
    lines.splice(before === undefined ? 0 : lines.findIndex((other) => other.key === before) + 1, 0, { key: item, text: line });
  }
  const first = kept.search(ITEM_LINE());
  const at = first < 0 ? kept.lastIndexOf("\n", kept.lastIndexOf("</Element>")) + 1 : first;
  return kept.slice(0, at) + lines.map((line) => line.text).join("") + kept.slice(at).replace(ITEM_LINE(), "\0").replace(/^\0\r?\n/gm, "");
}
