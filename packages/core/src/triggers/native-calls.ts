// The native-call check (#170, docs/reference/galaxy-natives.md): a map script's calls, each to a
// native or a library function, against the functions the game's own Galaxy gives it
// (data/galaxy-functions.json), its trigger library data (data/trigger-libraries.json) and the
// libraries in reach of the map define. Nothing else
// compiles Galaxy before the game does, which it does on every map load: a call with the wrong
// number of arguments, or to a function that doesn't exist, fails the load and shows only in the
// game's log.
//
// What is known, and how many arguments each takes:
//
//   - each function of a library in reach that is written as a call: a native by its identifier,
//     any other as lib<library>_gf_<identifier> (libraryFunctionName); its parameters, and an
//     event's trigger before them, as the Editor writes it (TriggerAddEventMapInit(gt_X))
//   - each native, and each function of the game's own scripts, by its declaration
//   - the natives the game's templates call (UnitGroupUnitFromEnd in Pick Each Unit,
//     TriggerQueueEnter in Action Queue), counted from the template
//   - the natives a value is written as, which no function definition holds (VALUE_NATIVES)
//
// Every native Blizzard's scripts call is among them, so a name that isn't doesn't exist, unless a
// later game build added it. A call to a
// library out of reach (VCMI, which the data doesn't hold), to a mod library's function its
// interface doesn't list (its custom script may define it), to a library's init function and to
// one the script defines is left alone; so is every name a script the map script includes could
// define. A call into a library in reach that is refused (the Campaign Mod's, from a map that doesn't
// load it; a mod's that can't be read, or whose id another mod's library has) is reported with why,
// once per library. Not a Galaxy
// compiler: names and argument counts only, from a token scan.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { type GameLibrary, gameTriggerLibraries, libraryFunctionName } from "../mods/library-galaxy.js";
import { editDistance } from "../util/edit-distance.js";

/** A call the check reports: its line in the script, the trigger or function it is in, and what is wrong. */
export type NativeCallFinding = {
  readonly line: number;
  /** The trigger, custom script or function the call is in ("the trigger Landfall"); absent outside every function. */
  readonly source?: string;
  /**
   * arguments: a known function given a count it doesn't take. unknown: a name nothing defines.
   * Either stops the map script compiling. refused: a call into a library that can't be read, or
   * that the map doesn't load. unsure: a name nothing defines, but a script that wasn't read could.
   */
  readonly kind: "arguments" | "unknown" | "refused" | "unsure";
  readonly message: string;
};

export type NativeCallOptions = {
  /** The map script `script` is compiled into: what it defines or includes, `script` can call. */
  readonly within?: string;
  /**
   * The text of a script an `include` names (`LibCmpn`, `Scripts/Shared`), or undefined when it
   * can't be found. Given, the scripts the map script includes, but the game's own, are read for the
   * functions they define, and a name one that can't be found could define is reported as unsure
   * where it is left alone otherwise.
   */
  readonly included?: (file: string) => string | undefined;
};

const DATA_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../data/galaxy-functions.json");
type GalaxyFunctions = { readonly build: string; readonly natives: Readonly<Record<string, number>>; readonly functions: Readonly<Record<string, number>> };
let loaded: GalaxyFunctions | undefined;
/** The natives and the functions of the game's own scripts, each with its argument count, as data/galaxy-functions.json holds them. */
const galaxyFunctions = (): GalaxyFunctions => (loaded ??= JSON.parse(readFileSync(DATA_PATH, "utf8")) as GalaxyFunctions);

/**
 * The natives a value is written as, by the compile and the Editor alike, with no function
 * definition of their own in the library data (write-map-script.ts, kept-trigger-galaxy.ts):
 * a placed unit, point, region or camera by its id, a unit as a reference, a unit filter.
 */
const VALUE_NATIVES: Readonly<Record<string, number>> = {
  UnitFromId: 1,
  PointFromId: 1,
  RegionFromId: 1,
  CameraInfoFromId: 1,
  UnitRefFromUnit: 1,
  UnitRefFromVariable: 1,
  UnitFilter: 4,
};

/** Galaxy's keywords that a parenthesis follows. */
const KEYWORDS = new Set(["if", "while", "for", "return", "else", "do", "break", "continue", "include", "struct", "static", "const", "native", "typedef", "sizeof", "true", "false", "null"]);

type Token = { readonly text: string; readonly at: number };

/**
 * The script's tokens, comments left out: strings and character literals whole, so a call inside one
 * isn't read. A block comment is left out too (an unclosed one to the end), though no Editor save or
 * Galaxy source here shows whether Galaxy has them: a call in commented-out code isn't reported.
 */
function tokens(script: string): Token[] {
  const found: Token[] = [];
  for (const match of script.matchAll(/\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$(?![\s\S]))|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|[A-Za-z_]\w*|\d+(?:\.\d+)?|\S/g)) {
    if (!match[0].startsWith("//") && !match[0].startsWith("/*")) found.push({ text: match[0], at: match.index });
  }
  return found;
}

const isName = (text: string | undefined): boolean => text !== undefined && /^[A-Za-z_]\w*$/.test(text) && !KEYWORDS.has(text);

/** The index of the token closing the bracket `open` opens, or -1 when nothing does. */
function closing(list: readonly Token[], open: number): number {
  let depth = 0;
  for (let at = open; at < list.length; at++) {
    const text = list[at]!.text;
    if (text === "(" || text === "[" || text === "{") depth++;
    else if (text === ")" || text === "]" || text === "}") {
      depth--;
      if (depth === 0) return at;
    }
  }
  return -1;
}

type ScannedCall = {
  readonly name: string;
  readonly args: number;
  readonly at: number;
  /** The function the call is in, and the section header (`Trigger: Landfall`) last before its definition. */
  readonly within?: string;
  readonly header?: string;
};
type Scan = { readonly calls: readonly ScannedCall[]; readonly defined: ReadonlySet<string>; readonly bodies: readonly { readonly name: string; readonly at: number }[]; readonly includes: readonly string[] };
type Header = { readonly at: number; readonly text: string };

/** Each section header (`// Trigger: Landfall` between two rules): its text and where it starts, in order. */
const sectionHeaders = (script: string): Header[] => [...script.matchAll(/^\/\/-{20,}\r?\n\/\/ ([^\r\n]+)\r?\n\/\/-{20,}/gm)].map((match) => ({ at: match.index, text: match[1]! }));

/** The text of the last of `headers` (in order) that starts before `at`. */
function headerBefore(headers: readonly Header[], at: number): string | undefined {
  let low = 0;
  let high = headers.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (headers[mid]!.at < at) low = mid + 1;
    else high = mid;
  }
  return low > 0 ? headers[low - 1]!.text : undefined;
}

/**
 * A script's calls, each with its argument count, the function it is in and that function's
 * section header; the functions it defines or declares (a name after its type: `bool gt_X_Func (`,
 * `native int F (`) and its funcref variables (`funcref<gf_X> lv_cb`), which are called as
 * functions; each function it defines with a body, as often as it does; and its includes. One walk: bodies don't nest, and headers are looked up once a body.
 */
function scan(script: string): Scan {
  const list = tokens(script);
  const headers = sectionHeaders(script);
  const defined = new Set<string>();
  const bodies: { name: string; at: number }[] = [];
  const includes: string[] = [];
  const calls: ScannedCall[] = [];
  // The function whose body the walk is in, with its header and its closing token's index.
  let body: { readonly name: string; readonly header?: string; readonly to: number } | undefined;
  for (let index = 0; index < list.length; index++) {
    const { text, at } = list[index]!;
    if (body && index >= body.to) body = undefined;
    if (text === "include" && list[index + 1]?.text.startsWith('"')) includes.push(list[index + 1]!.text.slice(1, -1));
    if (text === "funcref" && list[index + 1]?.text === "<") {
      // funcref<gf_X> name, or funcref<gf_X>[4] name.
      let after = index + 2;
      while (after < list.length && list[after]!.text !== ">") after++;
      after++;
      while (list[after]?.text === "[") {
        const end = closing(list, after);
        after = end < 0 ? list.length : end + 1;
      }
      if (isName(list[after]?.text)) defined.add(list[after]!.text);
      continue;
    }
    if (!isName(text) || list[index + 1]?.text !== "(") continue;
    const close = closing(list, index + 1);
    // An unclosed call (Declare Next Town's template is `AIDeclareTown(` alone) can't be counted.
    if (close < 0) continue;
    if (isName(list[index - 1]?.text)) {
      defined.add(text);
      if (!body && list[close + 1]?.text === "{") {
        bodies.push({ name: text, at });
        const end = closing(list, close + 1);
        const header = headerBefore(headers, at);
        body = { name: text, ...(header !== undefined ? { header } : {}), to: end < 0 ? list.length : end };
      }
      continue;
    }
    let args = list[index + 2]?.text === ")" ? 0 : 1;
    let depth = 0;
    for (let inner = index + 1; inner < close; inner++) {
      const t = list[inner]!.text;
      if (t === "(" || t === "[" || t === "{") depth++;
      else if (t === ")" || t === "]" || t === "}") depth--;
      else if (t === "," && depth === 1) args++;
    }
    calls.push({ name: text, args, at, ...(body ? { within: body.name, ...(body.header !== undefined ? { header: body.header } : {}) } : {}) });
  }
  return { calls, defined, bodies, includes };
}

/** How many arguments each known function takes, by its Galaxy name, and the names that exist with a count unknown. */
type Signatures = { readonly arities: ReadonlyMap<string, ReadonlySet<number>>; readonly uncounted: ReadonlySet<string> };

const add = (arities: Map<string, Set<number>>, name: string, count: number): void => {
  const counts = arities.get(name) ?? new Set<number>();
  counts.add(count);
  arities.set(name, counts);
};

/**
 * A template's text with its macros (#PARAM(p), #AUTOVAR(v)) each a plain value, so its calls can be
 * counted. The value is a number, not a name: a name before a call (Action Queue's
 * `#SUBFUNCS(actions)` then `TriggerQueueExit();`) would read as its type, and the call as a definition.
 */
function filledTemplate(script: string): string {
  let text = script;
  for (let before = ""; before !== text; ) {
    before = text;
    text = text.replace(/#[A-Z]+\((?:"[^"]*"|[^()"])*\)/g, "0");
  }
  return text.replace(/#[A-Z]+/g, "");
}

let gameTemplateNatives: ReadonlyMap<string, ReadonlySet<number>> | undefined;
/** The natives the game's templates call, which no function definition may hold, with each one's counts. */
function templateNatives(): ReadonlyMap<string, ReadonlySet<number>> {
  if (gameTemplateNatives) return gameTemplateNatives;
  const found = new Map<string, Set<number>>();
  for (const library of Object.values(gameTriggerLibraries())) {
    for (const fn of Object.values(library.functions)) {
      if (fn.script === undefined) continue;
      for (const call of scan(filledTemplate(fn.script)).calls) if (/^[A-Z]/.test(call.name)) add(found, call.name, call.args);
    }
  }
  return (gameTemplateNatives = found);
}

const known = new WeakMap<Readonly<Record<string, GameLibrary>>, Signatures>();

/** The functions the libraries in reach define as calls, with their counts. */
function signatures(libraries: Readonly<Record<string, GameLibrary>>): Signatures {
  const cached = known.get(libraries);
  if (cached) return cached;
  const game = gameTriggerLibraries();
  const arities = new Map<string, Set<number>>();
  const uncounted = new Set<string>();
  for (const [id, library] of Object.entries(libraries)) {
    if (library.refused !== undefined) continue;
    for (const [fnId, fn] of Object.entries(library.functions)) {
      // An operator and a function written from its template aren't calls by their name.
      if (fn.flags.includes("operator") || fn.script !== undefined) continue;
      // A game function with no identifier has no Galaxy name the engine writes; a mod's is its name's.
      if (fn.identifier === undefined && (fn.name === undefined || library === game[id])) continue;
      const name = libraryFunctionName(id, { identifier: fn.identifier, name: fn.name ?? "", flags: fn.flags });
      if (library.unreadable?.[fnId] !== undefined) uncounted.add(name);
      else add(arities, name, fn.params.length + (fn.flags.includes("event") ? 1 : 0));
    }
  }
  const own = galaxyFunctions();
  for (const [name, count] of [...Object.entries(own.natives), ...Object.entries(own.functions)]) add(arities, name, count);
  // A template's count is the Editor's own, so it stands beside the definition's (BitMaskCountOnBits is defined with 2, called with 1).
  for (const [name, counts] of templateNatives()) for (const count of counts) add(arities, name, count);
  for (const [name, count] of Object.entries(VALUE_NATIVES)) add(arities, name, count);
  const found = { arities, uncounted };
  known.set(libraries, found);
  return found;
}

const argumentsWord = (count: number): string => `${count} argument${count === 1 ? "" : "s"}`;
const counts = (set: ReadonlySet<number>): string => [...set].sort((a, b) => a - b).join(" or ");

/** A Galaxy name's words, lower-cased: ActorFromUnit is actor, from, unit. */
const words = (name: string): string[] => (name.match(/[A-Z]+(?![a-z])|[A-Z]?[a-z]+|\d+/g) ?? []).map((word) => word.toLowerCase());

/**
 * Up to three of `known` that `name` may be meant for: those a letter or two off, then those that
 * have all its words in order and one or two more (ActorScopeFromUnit, for ActorFromUnit).
 */
function meant(name: string, known: Iterable<string>): string[] {
  const lower = name.toLowerCase();
  const wanted = words(name);
  const near: { readonly other: string; readonly rank: number }[] = [];
  for (const other of known) {
    if (Math.abs(other.length - name.length) <= 2 && name.length > 4) {
      const distance = editDistance(lower, other.toLowerCase());
      if (distance <= 2) {
        near.push({ other, rank: distance });
        continue;
      }
    }
    const has = words(other);
    const more = has.length - wanted.length;
    if (wanted.length < 2 || more < 1 || more > 2) continue;
    let next = 0;
    for (const word of has) if (word === wanted[next]) next++;
    if (next === wanted.length) near.push({ other, rank: 2 + more });
  }
  return near.sort((a, b) => a.rank - b.rank || (a.other < b.other ? -1 : 1)).slice(0, 3).map(({ other }) => other);
}

/** What a section header (`// Trigger: Landfall` between two rules) names, as a source. */
function sourceOf(header: string | undefined, fn: string): string {
  const trigger = header?.match(/^Trigger: (.+)$/)?.[1];
  if (trigger) return `the trigger ${trigger}`;
  const custom = header?.match(/^Custom Script: (.+)$/)?.[1];
  if (custom) return `the custom script ${custom}`;
  return `the function ${fn}`;
}

/**
 * What the scripts `includes` names, and those they include, define, but the game's own
 * (TriggerLibs/, whose functions the data holds), each read by `read`; and the ones it can't find.
 */
function includedScripts(includes: readonly string[], read: NativeCallOptions["included"]): { readonly defined: ReadonlySet<string>; readonly unread: readonly string[] } {
  const defined = new Set<string>();
  const unread: string[] = [];
  const seen = new Set<string>();
  const queue = [...includes];
  for (const file of queue) {
    if (file.startsWith("TriggerLibs/") || seen.has(file)) continue;
    seen.add(file);
    const text = read?.(file);
    if (text === undefined) {
      unread.push(file);
      continue;
    }
    const found = scan(text);
    for (const name of found.defined) defined.add(name);
    queue.push(...found.includes);
  }
  return { defined, unread };
}

/**
 * Every call in `script` (a whole MapScript.galaxy) to a native or a library function given a
 * number of arguments it doesn't take, every name called that nothing in reach defines, once,
 * where it is first called, and the first call into each refused library. `libraries` are those
 * in reach of the map; the game's when not given.
 */
export function nativeCallFindings(script: string, libraries: Readonly<Record<string, GameLibrary>> = gameTriggerLibraries(), { within, included }: NativeCallOptions = {}): NativeCallFinding[] {
  const own = scan(script);
  const around = within !== undefined ? scan(within) : undefined;
  const { calls } = own;
  const defined = new Set([...own.defined, ...(around?.defined ?? [])]);
  const includes = [...own.includes, ...(around?.includes ?? [])];
  const { arities, uncounted } = signatures(libraries);
  const game = gameTriggerLibraries();
  // A script the map script includes that isn't a library's could define any name.
  const inReach = (file: string): boolean => file.startsWith("Lib") && Object.hasOwn(libraries, file.slice(3));
  const { defined: elsewhere, unread } = includedScripts(includes, included);
  const unseen = unread.some((file) => !inReach(file));
  const lineStarts = [0, ...[...script.matchAll(/\n/g)].map((match) => match.index + 1)];
  const lineOf = (at: number): number => {
    let low = 0;
    let high = lineStarts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (lineStarts[mid]! <= at) low = mid;
      else high = mid - 1;
    }
    return low + 1;
  };
  const where = (call: ScannedCall): Pick<NativeCallFinding, "line" | "source"> => {
    if (call.within === undefined) return { line: lineOf(call.at) };
    return { line: lineOf(call.at), source: sourceOf(call.header, call.within) };
  };

  const findings: { readonly at: number; readonly finding: NativeCallFinding }[] = [];
  const unknown = new Map<string, ScannedCall[]>();
  const refused = new Set<string>();
  const reported = new Set<string>();
  for (const call of calls) {
    if (defined.has(call.name) || uncounted.has(call.name)) continue;
    const library = /^lib([A-Za-z0-9]+)_(.*)$/.exec(call.name);
    const into = library?.[1];
    const why = into !== undefined && Object.hasOwn(libraries, into) ? libraries[into]!.refused : undefined;
    if (into !== undefined && why !== undefined) {
      if (!refused.has(into)) findings.push({ at: call.at, finding: { ...where(call), kind: "refused", message: `${call.name} calls into the library ${into}, but ${why}` } });
      refused.add(into);
      continue;
    }
    const known = arities.get(call.name);
    if (known) {
      if (!known.has(call.args)) {
        const message = `${call.name} is given ${argumentsWord(call.args)} but takes ${counts(known)}, so the game won't compile the map script and the map won't load: give it ${counts(known)}`;
        findings.push({ at: call.at, finding: { ...where(call), kind: "arguments", message } });
      }
      continue;
    }
    if (elsewhere.has(call.name)) continue;
    // A library's init function, one out of reach, and a mod library's own Galaxy are left alone.
    if (library && (library[2] === "InitLib" || !Object.hasOwn(game, library[1]!) || !Object.hasOwn(libraries, library[1]!))) {
      if (included !== undefined && library[2] !== "InitLib" && Object.hasOwn(libraries, library[1]!) && !reported.has(call.name)) {
        reported.add(call.name);
        const message = `${call.name} is neither in the library ${library[1]}'s interface nor in its script, so unless the mod's next compile adds it, the game won't compile the map script and the map won't load: check its name`;
        findings.push({ at: call.at, finding: { ...where(call), kind: "unsure", message } });
      }
      continue;
    }
    if (unseen && included === undefined) continue;
    const named = unknown.get(call.name);
    if (named) named.push(call);
    else unknown.set(call.name, [call]);
  }
  for (const [name, found] of unknown) {
    const first = found[0]!;
    const many = found.length > 1 ? ` (${found.length} calls)` : "";
    const close = meant(name, new Set([...arities.keys(), ...defined, ...elsewhere]));
    const didYouMean = close.length > 0 ? `. Did you mean ${close.join(" or ")}?` : ": check its name";
    const nothing = `the game (as of build ${galaxyFunctions().build}), the trigger libraries in reach of the map and the script define no function of that name`;
    const message = unread.length > 0
      ? `${name}${many} was found nowhere: ${nothing}. Unless ${unread.join(" or ")}, which the map script includes and this check hasn't read, defines it, the game won't compile the map script and the map won't load${didYouMean}`
      : `${name}${many} doesn't exist: ${nothing}, so the game won't compile the map script and the map won't load${didYouMean}`;
    findings.push({ at: first.at, finding: { ...where(first), kind: unread.length > 0 ? "unsure" : "unknown", message } });
  }
  return findings.sort((a, b) => a.at - b.at).map(({ finding }) => finding);
}

/**
 * The functions `script` (a whole MapScript.galaxy) defines more than once, each with its lines:
 * the game won't compile a script that does. A declaration ahead of its definition isn't one.
 */
export function functionsDefinedTwice(script: string): { readonly name: string; readonly lines: readonly number[] }[] {
  const lines = new Map<string, number[]>();
  for (const { name, at } of scan(script).bodies) lines.set(name, [...(lines.get(name) ?? []), script.slice(0, at).split("\n").length]);
  return [...lines].filter(([, at]) => at.length > 1).map(([name, at]) => ({ name, lines: at }));
}

/** A finding as a line of text: `MapScript.galaxy line 12 (the trigger Landfall): …`. */
export const describeNativeCall = (finding: NativeCallFinding, file = "MapScript.galaxy"): string => `${file} line ${finding.line}${finding.source ? ` (${finding.source})` : ""}: ${finding.message}`;

/** The findings as compile warnings. */
export function nativeCallWarnings(script: string, libraries?: Readonly<Record<string, GameLibrary>>): string[] {
  return nativeCallFindings(script, libraries).map((finding) => describeNativeCall(finding));
}
