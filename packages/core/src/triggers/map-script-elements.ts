// A map's MapScript.galaxy as elements (ADR-0032): parsed once into the sections the Editor writes
// it in (each under a ruled `// <title>` heading: Library Initialization, Global Variables,
// Trigger Variables, each trigger's own, Trigger Initialization, Map Initialization …), and written
// back by joining them, so a script read and written unchanged is byte for byte the same. The map
// triggers model (map-triggers.ts) splices the compile's Galaxy in beside the Kept Galaxy on it
// (ADR-0010): each block of the compile's is added to, or taken out of, the one section that holds
// it, and every other line stays as the Editor wrote it.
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
// one of its kind in that order the script has (`order`, the spliced Triggers' items by name), or
// at the end of its section when none follows: a Kept trigger the author files among Compiled ones
// keeps its place when the Editor next saves. A disabled trigger, which the Editor leaves out of
// the script, is passed over.
//
// An include and its library init, once added, stay: a Kept trigger saved since may call the
// library, so they leave the record as the Kept script's own. A section the compile added goes only
// once nothing is declared in it, so a global the author has added there since stays.
//
// The blocks are delimited by the Editor's own structure (its section rules, the names in each
// line), not by markers of ours, so a script the Editor has since saved still splices: the next
// compile finds its blocks by the ids on the record.

import { fingerprint } from "../domain/compile-record.js";
import { definitionSpan } from "../mods/library-galaxy.js";

const RULE = "//--------------------------------------------------------------------------------------------------";

/** A Compiled block of Galaxy as the record lists it. */
export type GalaxyBlock = { readonly id: string; readonly fingerprint: string };

/** A block of a script the compile writes: its id, as the record names it, and its text. */
type Piece = { readonly id: string; readonly text: string };

/** A section of the script: its ruled heading's title (none for the lines before the first) and its text, heading and all. */
export type ScriptSection = { readonly title: string | undefined; readonly text: string };

/** A span of one section's text. */
type Span = { readonly start: number; readonly end: number };
/** A span of the section at `section`. */
type Located = Span & { readonly section: number };

const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A section's ruled heading, the Editor's: a rule, `// <title>`, a rule. A Custom Script block's heading is inside its section, not a section's own. */
const HEADING = (): RegExp => new RegExp(`^${escape(RULE)}\\r?\\n// ((?!Custom Script: )[^\\r\\n]*)\\r?\\n${escape(RULE)}\\r?\\n`, "gm");

/**
 * The spans of `text` no section starts in: each function's or record's body (from a line that opens
 * one, `{` last, to the `}` line that closes it), where code may hold a ruled comment of its own; and
 * the Custom Script section's blocks, through its InitCustomScript, as hand-written Galaxy may too.
 */
function unbroken(text: string): Span[] {
  const out: Span[] = [];
  const closing = /^\}[^\r\n]*\r?$/gm;
  for (const open of text.matchAll(/^[^\s/}][^\r\n]*\{[ \t]*\r?$/gm)) {
    closing.lastIndex = open.index;
    const close = closing.exec(text);
    if (close) out.push({ start: open.index, end: close.index });
  }
  const custom = new RegExp(`^${escape(RULE)}\\r?\\n// Custom Script\\r?\\n`, "m").exec(text);
  const init = custom && functionSpan(text.slice(custom.index), "void InitCustomScript () {");
  if (custom && init) out.push({ start: custom.index + 1, end: custom.index + init.end });
  return out;
}

/** `text` cut into its sections at each ruled heading outside a body (unbroken). */
function sectionsOf(text: string): ScriptSection[] {
  const inside = unbroken(text);
  const starts = [...text.matchAll(HEADING())].filter((match) => !inside.some((span) => match.index > span.start && match.index < span.end)).map((match) => ({ at: match.index, title: match[1]! }));
  const out: ScriptSection[] = [];
  if (starts.length === 0 || starts[0]!.at > 0) out.push({ title: undefined, text: text.slice(0, starts[0]?.at ?? text.length) });
  starts.forEach((start, index) => out.push({ title: start.title, text: text.slice(start.at, starts[index + 1]?.at ?? text.length) }));
  return out.filter((section) => section.text !== "");
}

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

// ---- Spans in one section's text ----

/** The span of the function `signature` (a line starting `void InitLibs () {`) in `text`, from that line to past its closing `}` line. */
function functionSpan(text: string, signature: string): { start: number; close: number; end: number } | undefined {
  const match = new RegExp(`^${escape(signature)}\\r?\\n`, "m").exec(text);
  if (!match) return undefined;
  const close = text.slice(match.index).search(/^\}\r?$/m);
  if (close < 0) return undefined;
  const at = match.index + close;
  const end = text.indexOf("\n", at);
  return { start: match.index, close: at, end: end < 0 ? text.length : end + 1 };
}

/** A whole line of `text` matching `pattern` (anchored to the line), or undefined. */
function lineMatching(text: string, pattern: string, from = 0, to = text.length): { start: number; end: number; text: string } | undefined {
  const regex = new RegExp(`^${pattern}\\r?\\n`, "gm");
  regex.lastIndex = from;
  const match = regex.exec(text);
  if (!match || match.index >= to) return undefined;
  return { start: match.index, end: match.index + match[0].length, text: match[0] };
}

/** Where a trigger's section is in `text`: from the rule before its `// Trigger:` comment to past the blank line after its _Init. */
function triggerSpan(text: string, name: string): Span | undefined {
  const func = new RegExp(`^bool ${escape(name)}_Func \\(`, "m").exec(text);
  if (!func) return undefined;
  // Back over "// Trigger: <title>" and the rule above it.
  let start = func.index;
  for (let rules = 0; rules < 2; ) {
    start = text.lastIndexOf("\n", start - 2) + 1;
    if (text.startsWith(RULE, start)) rules += 1;
    if (start === 0) break;
  }
  const init = functionSpan(text, `void ${name}_Init () {`);
  if (!init || init.start < func.index) return undefined;
  const blank = /^\r?\n/.exec(text.slice(init.end));
  return { start, end: init.end + (blank ? blank[0].length : 0) };
}

/** A Custom Script section's text past its heading: its blocks, through the InitCustomScript it ends with and the blank line after; with no InitCustomScript, all of it. */
function customScriptBody(text: string, start: number): Span {
  const init = functionSpan(text.slice(start), "void InitCustomScript () {");
  if (!init) return { start, end: text.length };
  const blank = /^\r?\n/.exec(text.slice(start + init.end));
  return { start, end: start + init.end + (blank ? blank[0].length : 0) };
}

/** Where a function or record's definition is in `text`: its `definitionSpan`, and the blank line after it. */
function definitionWithBlank(text: string, name: string): Span | undefined {
  const span = definitionSpan(text, name);
  if (!span) return undefined;
  const blank = /^\r?\n/.exec(text.slice(span.end));
  return { start: span.start, end: span.end + (blank ? blank[0].length : 0) };
}

export class MapScriptElements {
  readonly sections: readonly ScriptSection[];
  /** The script's line ending: the Editor writes CRLF. */
  readonly eol: string;

  private constructor(sections: readonly ScriptSection[], eol: string) {
    this.sections = sections;
    this.eol = eol;
  }

  /** `text`, a whole MapScript.galaxy, read into its sections. */
  static parse(text: string): MapScriptElements {
    return new MapScriptElements(sectionsOf(text), eolOf(text));
  }

  /** The model of `script`: itself, or the script parsed. */
  static of(script: string | MapScriptElements): MapScriptElements {
    return typeof script === "string" ? MapScriptElements.parse(script) : script;
  }

  /** The script as text: every section, in order. */
  write(): string {
    return this.sections.map((section) => section.text).join("");
  }

  /** The section at `index` with its text from `start` to `end` replaced by `text`, read into sections again (an added heading opens one, a section emptied goes). */
  private edited(index: number, start: number, end: number, text: string): MapScriptElements {
    const section = this.sections[index]!.text;
    return new MapScriptElements([...this.sections.slice(0, index), ...sectionsOf(section.slice(0, start) + text + section.slice(end)), ...this.sections.slice(index + 1)], this.eol);
  }

  /** The script with `text` put in at `at`. */
  private insertedAt(at: { readonly section: number; readonly start: number }, text: string): MapScriptElements {
    return this.edited(at.section, at.start, at.start, text);
  }

  /** The script without the span `span`. */
  private removed(span: Located | undefined): MapScriptElements {
    return span ? this.edited(span.section, span.start, span.end, "") : this;
  }

  /** The first span `find` finds in a section, in order. */
  private first<T extends object>(find: (text: string, title: string | undefined) => T | undefined): (T & { readonly section: number }) | undefined {
    for (let section = 0; section < this.sections.length; section++) {
      const found = find(this.sections[section]!.text, this.sections[section]!.title);
      if (found) return { ...found, section };
    }
    return undefined;
  }

  /** The function `signature`'s span. */
  private fn(signature: string): (Located & { readonly close: number }) | undefined {
    return this.first((text) => functionSpan(text, signature));
  }

  /** The section `title`'s body: its lines after its heading, up to the next rule; `header` is where its heading starts. */
  private section(title: string): { readonly section: number; readonly header: number; readonly start: number; readonly end: number } | undefined {
    return this.first((text, own) => {
      if (own !== title) return undefined;
      const heading = HEADING().exec(text)!;
      const start = heading[0].length;
      const next = text.slice(start).search(new RegExp(`^${escape(RULE)}\\r?$`, "m"));
      return { header: 0, start, end: next < 0 ? text.length : start + next };
    });
  }

  /** The first section whose title `test` takes, at its heading. */
  private sectionTitled(test: (title: string) => boolean): { readonly section: number; readonly start: number } | undefined {
    const section = this.sections.findIndex((each) => each.title !== undefined && test(each.title));
    return section < 0 ? undefined : { section, start: 0 };
  }

  /** The Custom Script section's body. */
  private customScripts(): { readonly section: number; readonly header: number; readonly start: number; readonly end: number } | undefined {
    return this.first((text, title) => (title === "Custom Script" ? { header: 0, ...customScriptBody(text, HEADING().exec(text)![0].length) } : undefined));
  }

  /** A line matching `pattern` in the span `within` of its section, or anywhere when none is given. */
  private line(pattern: string, within?: { readonly section: number; readonly start: number; readonly end: number }): (Located & { readonly text: string }) | undefined {
    if (within) {
      const found = lineMatching(this.sections[within.section]!.text, pattern, within.start, within.end);
      return found && { ...found, section: within.section };
    }
    return this.first((text) => lineMatching(text, pattern));
  }

  /** The text of `span`. */
  private textOf(span: Located): string {
    return this.sections[span.section]!.text.slice(span.start, span.end);
  }

  /** Where a block `id` (as the record names one: `function-declaration:gf_<name>`, `trigger:gt_<name>`, …) is, or undefined. */
  private blockSpan(id: string): Located | undefined {
    const [kind, name = ""] = id.split(/:(.*)/s);
    switch (kind) {
      case "variable": {
        const section = this.section("Global Variables");
        return section && this.line(`\\S[^\\r\\n]* ${globalPattern(name)};`, section);
      }
      case "variable-init": {
        const globals = this.fn("void InitGlobals () {");
        return globals && this.line(`    ${globalPattern(name)} = [^\\r\\n]*;`, globals);
      }
      case "trigger-variable": {
        const section = this.section("Trigger Variables");
        return section && this.line(`trigger ${escape(name)};`, section);
      }
      case "trigger":
        return this.first((text) => triggerSpan(text, name));
      case "trigger-init": {
        const triggers = this.fn("void InitTriggers () {");
        return triggers && this.line(`    ${escape(name)}_Init\\(\\);`, triggers);
      }
      case "function-declaration": {
        const section = this.section("Global Function Declarations");
        return section && this.line(`\\S[^\\r\\n(]* ${escape(name)} \\([^\\r\\n]*\\);`, section);
      }
      case "function": {
        const section = this.section("Global Functions");
        const span = section && this.keptElement(name);
        return span && span.section === section.section && span.start >= section.start && span.start < section.end ? span : undefined;
      }
      case "structure": {
        // From its `struct` line through its `};` and the blank line after it.
        const section = this.section("Global Structures");
        const open = section && this.line(`struct ${escape(name)} \\{`, section);
        if (!section || !open) return undefined;
        const close = this.line("\\};", { section: section.section, start: open.end, end: section.end });
        if (!close) return undefined;
        const blank = /^\r?\n/.exec(this.sections[section.section]!.text.slice(close.end));
        return { section: section.section, start: open.start, end: close.end + (blank ? blank[0].length : 0) };
      }
      case "preset-value": {
        const section = this.section("Global Preset Declarations");
        return section && this.line(`const \\S+ ${escape(name)} = [^\\r\\n]*;`, section);
      }
      case "custom-script": {
        // From the rule before its "// Custom Script: <name>" heading to the next block's rule, or InitCustomScript.
        const section = this.customScripts();
        if (!section) return undefined;
        const text = this.sections[section.section]!.text;
        const heading = new RegExp(`^${escape(RULE)}\\r?\\n// Custom Script: ${escape(name)}\\r?\\n${escape(RULE)}\\r?\\n`, "m").exec(text.slice(section.start, section.end));
        if (!heading) return undefined;
        const start = section.start + heading.index;
        const rest = text.slice(start + heading[0].length, section.end);
        const next = rest.search(new RegExp(`^(?:${escape(RULE)}\\r?\\n// Custom Script: |void InitCustomScript \\(\\) \\{)`, "m"));
        return { section: section.section, start, end: next < 0 ? section.end : start + heading[0].length + next };
      }
      case "custom-script-init": {
        const init = this.fn("void InitCustomScript () {");
        return init && this.line(`    ${escape(name)}\\(\\);`, init);
      }
      default:
        return undefined;
    }
  }

  /** The text of the block `id` (as the record names one: `function-declaration:gf_<name>`, `trigger:gt_<name>`, …), or undefined where the script has none. */
  block(id: string): string | undefined {
    const span = this.blockSpan(id);
    return span && this.textOf(span);
  }

  /**
   * Where a Kept element's Galaxy is in the Editor's script: a trigger's section (`gt_<name>`), from
   * the rule before its `// Trigger:` comment to past the blank line after its _Init, or a function's
   * definition (`gf_<name>`), from its signature to past the blank line after its closing brace; for a
   * function that runs in its own thread, from its `auto_gf_<name>_Trigger` global to past the blank
   * line after its trigger's function.
   */
  private keptElement(name: string): Located | undefined {
    return this.first((text) => (name.startsWith("gt_") ? triggerSpan(text, name) : definitionWithBlank(text, name)));
  }

  /** The Galaxy the Editor writes for a Kept trigger or function (by its Galaxy name, gt_ or gf_); undefined where the script has none. */
  keptSection(name: string): string | undefined {
    const span = this.keptElement(name);
    return span && this.textOf(span);
  }

  /** The script with the Galaxy of the Kept trigger or function `name` (keptSection) replaced by `text`, in the script's line endings; undefined where the script has none. */
  withKeptSection(name: string, text: string): MapScriptElements | undefined {
    const span = this.keptElement(name);
    return span && this.edited(span.section, span.start, span.end, text.replace(/\r?\n/g, this.eol));
  }

  /** The script with the Galaxy of the Kept trigger or function `name` (keptSection) as `edit` gives it from what it is, every character as `edit` leaves it; undefined where the script has none. */
  withKeptEdit(name: string, edit: (text: string) => string): MapScriptElements | undefined {
    const span = this.keptElement(name);
    return span && this.edited(span.section, span.start, span.end, edit(this.textOf(span)));
  }

  /** Where the span of the Kept trigger or function `name` (keptSection) is in the script's text, or undefined. */
  keptSpan(name: string): Span | undefined {
    const span = this.keptElement(name);
    if (!span) return undefined;
    const before = this.sections.slice(0, span.section).reduce((length, section) => length + section.text.length, 0);
    return { start: before + span.start, end: before + span.end };
  }

  /** Whether the Custom Script section holds a block. */
  private hasCustomScripts(): boolean {
    const section = this.customScripts();
    return section !== undefined && /^\/\/ Custom Script: /m.test(this.sections[section.section]!.text.slice(section.start, section.end));
  }

  /** Whether the Global Variables section declares anything. */
  private declaresGlobals(): boolean {
    const section = this.section("Global Variables");
    return section !== undefined && /^\S[^\r\n]* \w+;\r?$/m.test(this.sections[section.section]!.text.slice(section.start, section.end));
  }

  /** The body of `section` (a section's span), as text. */
  private body(section: { readonly section: number; readonly start: number; readonly end: number }): string {
    return this.sections[section.section]!.text.slice(section.start, section.end);
  }

  /** A whole section (its heading through its body's end) when `empty` holds for its body. */
  private emptySection(section: { readonly section: number; readonly header: number; readonly start: number; readonly end: number } | undefined, empty: (body: string) => boolean): Located | undefined {
    return section && empty(this.body(section)) ? { section: section.section, start: section.header, end: section.end } : undefined;
  }

  /** The script without the block `id`, wherever it is; a block that isn't there is left. */
  private without(id: string): MapScriptElements {
    const [kind] = id.split(/:(.*)/s);
    switch (kind) {
      case "include":
      case "lib-init":
        return this;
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
        return this.removed(this.blockSpan(id));
      case "structures":
        return this.removed(this.emptySection(this.section("Global Structures"), (body) => !/^struct /m.test(body)));
      case "preset-declarations":
        return this.removed(this.emptySection(this.section("Global Preset Declarations"), (body) => !/^\S/m.test(body)));
      case "presets": {
        // The Editor writes an empty Global Presets wherever it declares a preset type's constants: it goes once they have.
        const declarations = this.section("Global Preset Declarations");
        const declares = declarations !== undefined && /^\S/m.test(this.body(declarations));
        return this.removed(this.emptySection(this.section("Global Presets"), (body) => !declares && !/^\S/m.test(body)));
      }
      case "custom-scripts":
        // With no block left, the section goes, and its InitCustomScript with it when that calls nothing.
        return this.removed(this.emptySection(this.customScripts(), (body) => !this.hasCustomScripts() && /^void InitCustomScript \(\) \{\r?\n\}\r?\n(?:\r?\n)?$/.test(body)));
      case "custom-script-init-call": {
        const map = this.fn("void InitMap () {");
        return this.removed(map && !this.customScripts() ? this.line("    InitCustomScript\\(\\);", map) : undefined);
      }
      case "function-declarations":
        return this.removed(this.emptySection(this.section("Global Function Declarations"), (body) => !/^\S/m.test(body)));
      case "functions":
        return this.removed(this.emptySection(this.section("Global Functions"), (body) => !/^\S/m.test(body)));
      case "global-variables":
        return this.removed(this.emptySection(this.section("Global Variables"), () => !this.declaresGlobals()));
      case "init-globals-call": {
        const map = this.fn("void InitMap () {");
        return this.removed(map && !this.declaresGlobals() ? this.line("    InitGlobals\\(\\);", map) : undefined);
      }
      default:
        throw new Error(`Unknown Galaxy block ${id} on the compile record`);
    }
  }

  /** The Compiled pieces of this script (a whole one as writeMapScript writes it), each with its block id, in script order: those `kept` (the Kept script) lacks of its includes, library inits and sections, and all its own blocks. */
  private pieces(kept: MapScriptElements | undefined): Piece[] {
    const pieces: Piece[] = [];
    const text = (span: Located): string => this.textOf(span);
    const all = <T>(find: (text: string) => Iterable<T>): T[] => this.sections.flatMap((section) => [...find(section.text)]);
    for (const line of all((each) => each.match(/^include "[^"]+"\r?\n/gm) ?? [])) {
      const path = /"([^"]+)"/.exec(line)![1]!;
      if (!kept?.line(`include "${escape(path)}"`)) pieces.push({ id: `include:${path}`, text: line });
    }
    const libs = this.fn("void InitLibs () {");
    const keptLibs = kept?.fn("void InitLibs () {");
    for (const line of libs ? this.sections[libs.section]!.text.slice(libs.start, libs.close).split(/(?<=\n)/).slice(1) : []) {
      const name = /^    (\w+)\(\);/.exec(line)?.[1];
      if (name && !(keptLibs && kept!.line(`    ${name}\\(\\);`, keptLibs))) pieces.push({ id: `lib-init:${name}`, text: line });
    }
    const eol = this.eol;
    const structures = this.section("Global Structures");
    if (structures) {
      if (!kept?.section("Global Structures")) pieces.push({ id: "structures", text: [RULE, "// Global Structures", RULE, ""].join(eol) });
      for (const match of this.body(structures).matchAll(/^struct (gs_\w+) \{\r?$/gm)) {
        const span = this.blockSpan(`structure:${match[1]}`);
        if (span) pieces.push({ id: `structure:${match[1]}`, text: text(span) });
      }
    }
    const presets = this.section("Global Preset Declarations");
    if (presets) {
      // Global Presets first: it goes only once the declarations have, which a later splice takes out in reverse.
      if (!kept?.section("Global Presets") && this.section("Global Presets")) pieces.push({ id: "presets", text: [RULE, "// Global Presets", RULE, "", ""].join(eol) });
      if (!kept?.section("Global Preset Declarations")) pieces.push({ id: "preset-declarations", text: [RULE, "// Global Preset Declarations", RULE, "", ""].join(eol) });
      for (const match of this.body(presets).matchAll(/^const \S+ (ge_\w+) = [^\r\n]*;\r?\n/gm)) pieces.push({ id: `preset-value:${match[1]}`, text: match[0] });
    }
    const globals = this.section("Global Variables");
    if (globals) {
      const declarations = this.body(globals).match(/^\S[^\r\n]* gv_\w+;\r?\n/gm) ?? [];
      const initGlobals = this.fn("void InitGlobals () {")!;
      const inits = this.sections[initGlobals.section]!.text.slice(initGlobals.start, initGlobals.close).split(/(?<=\n)/).slice(1).filter((line) => /^    gv_\w+ = /.test(line));
      if (!kept?.section("Global Variables")) {
        // The section with nothing in it yet, as the Editor writes it: the rules, a blank line, an empty InitGlobals.
        pieces.push({ id: "global-variables", text: [RULE, "// Global Variables", RULE, "", "void InitGlobals () {", "}", "", ""].join(eol) });
        pieces.push({ id: "init-globals-call", text: this.line("    InitGlobals\\(\\);")!.text });
      }
      for (const line of declarations) pieces.push({ id: `variable:${/ (gv_\w+);/.exec(line)![1]}`, text: line });
      for (const line of inits) pieces.push({ id: `variable-init:${/^    (gv_\w+) = /.exec(line)![1]}`, text: line });
    }
    const functionDeclarations = this.section("Global Function Declarations");
    if (functionDeclarations) {
      const declarations = [...this.body(functionDeclarations).matchAll(/^\S[^\r\n(]* (gf_\w+) \([^\r\n]*\);\r?\n/gm)];
      if (!kept?.section("Global Function Declarations")) pieces.push({ id: "function-declarations", text: [RULE, "// Global Function Declarations", RULE, "", ""].join(eol) });
      for (const match of declarations) pieces.push({ id: `function-declaration:${match[1]}`, text: match[0] });
      if (!kept?.section("Global Functions")) pieces.push({ id: "functions", text: [RULE, "// Global Functions", RULE, ""].join(eol) });
      for (const match of declarations) {
        const span = this.keptElement(match[1]!);
        if (span) pieces.push({ id: `function:${match[1]}`, text: text(span) });
      }
    }
    const customScripts = this.customScripts();
    if (customScripts) {
      // The call first: it goes only once the section has, which a later splice takes out in reverse.
      if (!kept?.customScripts()) {
        const call = this.line("    InitCustomScript\\(\\);");
        if (!call) throw new Error("The compile's script has a Custom Script section but no InitCustomScript() call in InitMap");
        pieces.push({ id: "custom-script-init-call", text: call.text });
        pieces.push({ id: "custom-scripts", text: [RULE, "// Custom Script", RULE, "void InitCustomScript () {", "}", "", ""].join(eol) });
      }
      for (const match of this.body(customScripts).matchAll(/^\/\/ Custom Script: ([^\r\n]*)\r?$/gm)) {
        const span = this.blockSpan(`custom-script:${match[1]}`);
        if (span) pieces.push({ id: `custom-script:${match[1]}`, text: text(span) });
      }
      const init = this.fn("void InitCustomScript () {");
      for (const line of init ? this.sections[init.section]!.text.slice(init.start, init.close).split(/(?<=\n)/).slice(1) : []) {
        const name = /^ {4}(\w+)\(\);/.exec(line)?.[1];
        if (name) pieces.push({ id: `custom-script-init:${name}`, text: line });
      }
    }
    const triggerVariables = this.section("Trigger Variables");
    const names = triggerVariables ? [...this.body(triggerVariables).matchAll(/^trigger (gt_\w+);\r?\n/gm)] : [];
    for (const match of names) pieces.push({ id: `trigger-variable:${match[1]}`, text: match[0] });
    for (const match of names) pieces.push({ id: `trigger:${match[1]}`, text: text(this.blockSpan(`trigger:${match[1]}`)!) });
    for (const match of names) pieces.push({ id: `trigger-init:${match[1]}`, text: this.line(`    ${match[1]}_Init\\(\\);`)!.text });
    return pieces;
  }

  /** The script with `piece` put where the Editor would place it. */
  private inserted(piece: Piece, order: readonly (readonly string[])[]): MapScriptElements {
    const [kind] = piece.id.split(":");
    const text = piece.text.replace(/\r?\n/g, this.eol);
    const before = (find: (name: string) => { readonly section: number; readonly start: number } | undefined): { readonly section: number; readonly start: number } | undefined => nextBlock(piece, order, find);
    const need = <T>(value: T | undefined | null, what: string): T => {
      if (value === undefined || value === null) throw new Error(`MapScript.galaxy has no ${what}, so the compile can't add its Galaxy beside the Kept triggers; save the map in the Editor, then compile again`);
      return value;
    };
    /** After the last line of `section`'s body matching `declaration`, or at its start. */
    const afterLast = (section: { readonly section: number; readonly start: number; readonly end: number }, declaration: RegExp): { readonly section: number; readonly start: number } => {
      const last = [...this.body(section).matchAll(declaration)].at(-1);
      return { section: section.section, start: last ? section.start + last.index + last[0].length : section.start };
    };
    const titled = (...titles: readonly string[]): ((title: string) => boolean) => (title) => titles.some((each) => (each.endsWith(": ") ? title.startsWith(each) : title === each));
    switch (kind) {
      case "include": {
        const includes = this.sections.flatMap((section, index) => [...section.text.matchAll(/^include "[^"]+"\r?\n/gm)].map((match) => ({ section: index, start: match.index + match[0].length })));
        return this.insertedAt(need(includes.at(-1), "include lines"), text);
      }
      case "lib-init": {
        const libs = need(this.fn("void InitLibs () {"), "InitLibs");
        return this.insertedAt({ section: libs.section, start: libs.close }, text);
      }
      case "variable": {
        const section = need(this.section("Global Variables"), "Global Variables section");
        const next = before((name) => this.line(`\\S[^\\r\\n]* ${globalPattern(name)};`, section));
        return this.insertedAt(next ?? afterLast(section, /^\S[^\r\n]* \w+;\r?\n/gm), text);
      }
      case "variable-init": {
        const globals = need(this.fn("void InitGlobals () {"), "InitGlobals");
        const body = { section: globals.section, start: globals.start, end: globals.close };
        return this.insertedAt(before((name) => this.line(`    ${globalPattern(name)} = [^\\r\\n]*;`, body)) ?? { section: globals.section, start: globals.close }, text);
      }
      case "global-variables":
        // After the sections that come before it (libraries, structures), before the declarations and triggers.
        return this.insertedAt(need(this.sectionTitled(titled("Global Function Declarations", "Trigger Variables", "Global Functions", "Trigger: ")), "Trigger Variables section"), text);
      case "init-globals-call": {
        const map = need(this.fn("void InitMap () {"), "InitMap");
        const libs = need(this.line("    InitLibs\\(\\);", { section: map.section, start: map.start, end: this.sections[map.section]!.text.length }), "InitLibs() call in InitMap");
        return this.insertedAt({ section: libs.section, start: libs.end }, text);
      }
      case "trigger-variable": {
        const section = need(this.section("Trigger Variables"), "Trigger Variables section");
        const next = before((name) => this.line(`trigger ${escape(name)};`, section));
        return this.insertedAt(next ?? afterLast(section, /^trigger \w+;\r?\n/gm), text);
      }
      case "trigger": {
        const initialization = need(this.sectionTitled(titled("Trigger Initialization")), "Trigger Initialization section");
        return this.insertedAt(before((name) => this.first((each) => triggerSpan(each, name))) ?? initialization, text);
      }
      case "trigger-init": {
        const triggers = need(this.fn("void InitTriggers () {"), "InitTriggers");
        const body = { section: triggers.section, start: triggers.start, end: triggers.close };
        return this.insertedAt(before((name) => this.line(`    ${escape(name)}_Init\\(\\);`, body)) ?? { section: triggers.section, start: triggers.close }, text);
      }
      case "function-declarations":
        // Just before Trigger Variables, after the globals.
        return this.insertedAt(need(this.sectionTitled(titled("Trigger Variables")), "Trigger Variables section"), text);
      case "function-declaration": {
        const section = need(this.section("Global Function Declarations"), "Global Function Declarations section");
        return this.insertedAt(before((name) => this.blockSpan(`function-declaration:${name}`)) ?? afterLast(section, /^\S[^\r\n]*;\r?\n/gm), text);
      }
      case "functions":
        // Before the first trigger's section, after Trigger Variables and any custom script.
        return this.insertedAt(need(this.sectionTitled(titled("Trigger: ", "Trigger Initialization")), "Trigger Initialization section"), text);
      case "function": {
        const section = need(this.section("Global Functions"), "Global Functions section");
        return this.insertedAt(before((name) => this.blockSpan(`function:${name}`)) ?? { section: section.section, start: section.end }, text);
      }
      case "structures":
        // After the libraries and constants, before the preset declarations and the globals.
        return this.insertedAt(need(this.sectionTitled(titled("Global Preset Declarations", "Global Variables", "Global Function Declarations", "Trigger Variables")), "Trigger Variables section"), text);
      case "structure": {
        const section = need(this.section("Global Structures"), "Global Structures section");
        return this.insertedAt(before((name) => this.blockSpan(`structure:${name}`)) ?? { section: section.section, start: section.end }, text);
      }
      case "preset-declarations":
        return this.insertedAt(need(this.sectionTitled(titled("Global Variables", "Global Function Declarations", "Trigger Variables")), "Trigger Variables section"), text);
      case "preset-value": {
        const section = need(this.section("Global Preset Declarations"), "Global Preset Declarations section");
        return this.insertedAt(before((name) => this.blockSpan(`preset-value:${name}`)) ?? afterLast(section, /^\S[^\r\n]*;\r?\n/gm), text);
      }
      case "presets":
        // After Trigger Variables, before custom script, the functions and the triggers.
        return this.insertedAt(need(this.sectionTitled(titled("Custom Script", "Global Functions", "Trigger: ", "Trigger Initialization")), "Trigger Initialization section"), text);
      case "custom-scripts":
        return this.insertedAt(need(this.sectionTitled(titled("Global Functions", "Trigger: ", "Trigger Initialization")), "Trigger Initialization section"), text);
      case "custom-script-init-call": {
        // After InitGlobals' call, or InitLibs' where there is none.
        const map = need(this.fn("void InitMap () {"), "InitMap");
        const after = this.line("    InitGlobals\\(\\);", map) ?? need(this.line("    InitLibs\\(\\);", map), "InitLibs() call in InitMap");
        return this.insertedAt({ section: after.section, start: after.end }, text);
      }
      case "custom-script": {
        const section = need(this.customScripts(), "Custom Script section");
        const init = this.line("void InitCustomScript \\(\\) \\{", section);
        return this.insertedAt(before((name) => this.blockSpan(`custom-script:${name}`)) ?? (init ? { section: section.section, start: init.start } : { section: section.section, start: section.end }), text);
      }
      case "custom-script-init": {
        const init = need(this.fn("void InitCustomScript () {"), "InitCustomScript");
        return this.insertedAt(before((name) => this.blockSpan(`custom-script-init:${name}`)) ?? { section: init.section, start: init.close }, text);
      }
      default:
        throw new Error(`Unknown Galaxy block ${piece.id}`);
    }
  }

  /** The names the script declares for triggers (gt_), globals (gv_), functions (gf_), records (gs_) and preset values (ge_). */
  private declaredNames(): Set<string> {
    const names = new Set<string>();
    for (const title of ["Trigger Variables", "Global Variables"]) {
      const section = this.section(title);
      if (!section) continue;
      for (const match of this.body(section).matchAll(/^\S[^\r\n]* (g[tv]_\w+);/gm)) names.add(editorForm(match[1]!));
    }
    const functions = this.section("Global Function Declarations");
    if (functions) for (const match of this.body(functions).matchAll(/^\S[^\r\n(]* (gf_\w+) \(/gm)) names.add(match[1]!);
    const structures = this.section("Global Structures");
    if (structures) for (const match of this.body(structures).matchAll(/^struct (gs_\w+) \{/gm)) names.add(match[1]!);
    const presets = this.section("Global Preset Declarations");
    if (presets) for (const match of this.body(presets).matchAll(/^const \S+ (ge_\w+) = /gm)) names.add(match[1]!);
    return names;
  }

  /**
   * This script (the Editor's MapScript.galaxy) with the blocks the previous compile wrote
   * (`previous`, by id) taken out and the Compiled blocks of `generated` (a whole script as
   * writeMapScript writes it from the Compiled triggers, or none) put in.
   */
  splice(
    generated: MapScriptElements | undefined,
    previous: readonly string[],
    /** Script names (gt_, gv_) of Compiled triggers and globals the author kept: their blocks are left as the script has them, and not added. */
    skip: ReadonlySet<string> = new Set(),
    /** The spliced Triggers' globals and triggers, each by the script names it may have, in its folder tree's order (triggerTreeScriptNames); without it, each block goes at the end of its section. */
    order: readonly (readonly string[])[] = [],
  ): { readonly elements: MapScriptElements; readonly blocks: GalaxyBlock[] } {
    // Lines inside a block go before the lines that hold them; removing in reverse record order keeps that.
    let script: MapScriptElements = this;
    for (const id of [...previous].reverse()) script = script.without(id);
    if (generated === undefined) return { elements: script, blocks: [] };
    const eol = this.eol;
    const skipped = new Set([...skip].map(editorForm));
    const pieces = generated.pieces(script).filter((piece) => {
      const name = /^(?:trigger-variable|trigger|trigger-init|variable|variable-init|function-declaration|function):(.*)$/.exec(piece.id)?.[1];
      return name === undefined || !skipped.has(editorForm(name));
    });
    const taken = script.declaredNames();
    for (const piece of pieces) {
      const name = /^(?:trigger-variable|variable|function-declaration|structure|preset-value):(.*)$/.exec(piece.id)?.[1];
      const kind = name?.startsWith("gt_") ? "trigger" : name?.startsWith("gf_") ? "function" : name?.startsWith("gs_") ? "record" : name?.startsWith("ge_") ? "preset value" : "variable";
      if (name && taken.has(editorForm(name))) throw new Error(`MapScript.galaxy already declares ${name}, a Kept ${kind}; the compile's would have the same script name`);
    }
    for (const piece of pieces) script = script.inserted(piece, order);
    return { elements: script, blocks: pieces.map((piece) => ({ id: piece.id, fingerprint: fingerprint(piece.text.replace(/\r?\n/g, eol)) })) };
  }

  /**
   * The blocks of `generated` (a whole script as writeMapScript writes it) that this script (the
   * Editor's) already has a block of the same id for, each with both texts: a Kept trigger's or
   * global's Galaxy the compile would write over (one converted from Kept, ADR-0026).
   */
  shared(generated: MapScriptElements): { readonly id: string; readonly kept: string; readonly compiled: string }[] {
    return generated.pieces(this).flatMap((piece) => {
      const kept = this.block(piece.id);
      return kept !== undefined ? [{ id: piece.id, kept, compiled: piece.text }] : [];
    });
  }

  /**
   * The blocks of a whole script the compile wrote (no Kept triggers beside it): each trigger's and
   * global's, as a later splice would find them once the Editor has saved the script with Kept
   * triggers in it. Its includes and library inits stay, as the Kept script's own.
   */
  recordedBlocks(): GalaxyBlock[] {
    const pieces = this.pieces(this);
    // The sections the compile writes only for a Blueprint's elements are its own (no Editor-saved script was there to hold them): recorded before
    // what they hold, in the order a splice gives them, so a later splice takes them out once empty.
    const sections = this.pieces(undefined).filter((piece) => piece.id in OWN_SECTIONS);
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
    return out.map((piece) => ({ id: piece.id, fingerprint: fingerprint(piece.text.replace(/\r?\n/g, this.eol)) }));
  }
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
function nextBlock<At extends { readonly section: number; readonly start: number }>(piece: Piece, order: readonly (readonly string[])[], find: (name: string) => At | undefined): At | undefined {
  const name = piece.id.split(/:(.*)/s)[1] ?? "";
  // A trigger's, global's, function's, record's or preset value's name by its prefix (gt_, gv_, gf_, gs_, ge_); a custom script's name and its init function's by none.
  const kindOf = (text: string): string => (/^g[tvfse]_/.test(text) ? text.slice(0, 3) : "");
  for (const names of following(order, name)) {
    for (const next of names) {
      if (kindOf(next) !== kindOf(name)) continue;
      const span = find(next);
      if (span) return span;
    }
  }
  return undefined;
}
