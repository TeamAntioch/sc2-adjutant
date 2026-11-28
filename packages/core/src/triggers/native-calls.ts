// The native-call check (#170, docs/reference/galaxy-natives.md): a map script's calls, each to a
// native or a library function, against the functions the game's trigger library data
// (data/trigger-libraries.json) and the libraries in reach of the map define. Nothing else
// compiles Galaxy before the game does, which it does on every map load: a call with the wrong
// number of arguments, or to a function that doesn't exist, fails the load and shows only in the
// game's log.
//
// What is known, and how many arguments each takes:
//
//   - each function of a library in reach that is written as a call: a native by its identifier,
//     any other as lib<library>_gf_<identifier> (libraryFunctionName); its parameters, and an
//     event's trigger before them, as the Editor writes it (TriggerAddEventMapInit(gt_X))
//   - the natives the game's templates call (UnitGroupUnitFromEnd in Pick Each Unit,
//     TriggerQueueEnter in Action Queue), counted from the template
//   - the natives a value is written as, which no function definition holds (VALUE_NATIVES)
//
// A function the library data has no definition of (a native the Editor's function list leaves
// out) is unknown, so a call to it is reported as one to check, not as an error. A call to a
// library out of reach (VCMI, which the data doesn't hold), to a mod library's function its
// interface doesn't list (its custom script may define it), to a library's init function and to
// one the script defines is left alone; so is every name a script the map script includes could
// define. Not a Galaxy compiler: names and argument counts only, from a token scan.
import { type GameLibrary, gameTriggerLibraries, libraryFunctionName } from "../mods/library-galaxy.js";

/** A call the check reports: its line in the script, the trigger or function it is in, and what is wrong. */
export type NativeCallFinding = {
  readonly line: number;
  /** The trigger, custom script or function the call is in ("the trigger Landfall"); absent outside every function. */
  readonly source?: string;
  readonly message: string;
};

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

/** The script's tokens, comments left out: strings and character literals whole, so a call inside one isn't read. */
function tokens(script: string): Token[] {
  const found: Token[] = [];
  for (const match of script.matchAll(/\/\/[^\n]*|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|[A-Za-z_]\w*|\d+(?:\.\d+)?|\S/g)) {
    if (!match[0].startsWith("//")) found.push({ text: match[0], at: match.index });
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

type ScannedCall = { readonly name: string; readonly args: number; readonly at: number; readonly within?: string };
type Scan = { readonly calls: readonly ScannedCall[]; readonly defined: ReadonlySet<string>; readonly includes: readonly string[]; readonly bodies: ReadonlyMap<string, number> };

/**
 * A script's calls, each with its argument count and the function it is in; the functions it
 * defines or declares (a name after its type: `bool gt_X_Func (`, `native int F (`); its includes;
 * and where each defined function's definition starts.
 */
function scan(script: string): Scan {
  const list = tokens(script);
  const defined = new Set<string>();
  const includes: string[] = [];
  const bodies = new Map<string, number>();
  // Each function body's tokens, by the function's name.
  const spans: { readonly name: string; readonly from: number; readonly to: number }[] = [];
  const calls: { name: string; args: number; at: number; index: number }[] = [];
  for (let index = 0; index < list.length; index++) {
    const { text, at } = list[index]!;
    if (text === "include" && list[index + 1]?.text.startsWith('"')) includes.push(list[index + 1]!.text.slice(1, -1));
    if (!isName(text) || list[index + 1]?.text !== "(") continue;
    const close = closing(list, index + 1);
    // An unclosed call (Declare Next Town's template is `AIDeclareTown(` alone) can't be counted.
    if (close < 0) continue;
    if (isName(list[index - 1]?.text)) {
      defined.add(text);
      if (list[close + 1]?.text === "{") {
        const end = closing(list, close + 1);
        spans.push({ name: text, from: close + 1, to: end < 0 ? list.length : end });
        bodies.set(text, at);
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
    calls.push({ name: text, args, at, index });
  }
  return {
    calls: calls.map(({ name, args, at, index }) => {
      const within = spans.find((span) => index > span.from && index < span.to)?.name;
      return { name, args, at, ...(within ? { within } : {}) };
    }),
    defined,
    includes,
    bodies,
  };
}

/** How many arguments each known function takes, by its Galaxy name, and the names that exist with a count unknown. */
type Signatures = { readonly arities: ReadonlyMap<string, ReadonlySet<number>>; readonly uncounted: ReadonlySet<string> };

const add = (arities: Map<string, Set<number>>, name: string, count: number): void => {
  const counts = arities.get(name) ?? new Set<number>();
  counts.add(count);
  arities.set(name, counts);
};

/** A template's text with its macros (#PARAM(p), #AUTOVAR(v)) each a plain value, so its calls can be counted. */
function filledTemplate(script: string): string {
  let text = script;
  for (let before = ""; before !== text; ) {
    before = text;
    text = text.replace(/#[A-Z]+\((?:"[^"]*"|[^()"])*\)/g, "x");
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
  // A template's count is the Editor's own, so it stands beside the definition's (BitMaskCountOnBits is defined with 2, called with 1).
  for (const [name, counts] of templateNatives()) for (const count of counts) add(arities, name, count);
  for (const [name, count] of Object.entries(VALUE_NATIVES)) add(arities, name, count);
  const found = { arities, uncounted };
  known.set(libraries, found);
  return found;
}

const argumentsWord = (count: number): string => `${count} argument${count === 1 ? "" : "s"}`;
const counts = (set: ReadonlySet<number>): string => [...set].sort((a, b) => a - b).join(" or ");

/** What a section header (`// Trigger: Landfall` between two rules) names, as a source. */
function sourceOf(header: string | undefined, fn: string): string {
  const trigger = header?.match(/^Trigger: (.+)$/)?.[1];
  if (trigger) return `the trigger ${trigger}`;
  const custom = header?.match(/^Custom Script: (.+)$/)?.[1];
  if (custom) return `the custom script ${custom}`;
  return `the function ${fn}`;
}

/**
 * Every call in `script` (a whole MapScript.galaxy) to a native or a library function given a
 * number of arguments it doesn't take, and every name called that nothing in reach defines, once,
 * where it is first called. `libraries` are those in reach of the map; the game's when not given.
 */
export function nativeCallFindings(script: string, libraries: Readonly<Record<string, GameLibrary>> = gameTriggerLibraries()): NativeCallFinding[] {
  const { calls, defined, includes, bodies } = scan(script);
  const { arities, uncounted } = signatures(libraries);
  const game = gameTriggerLibraries();
  // A script the map script includes that isn't a library's could define any name.
  const unseen = includes.some((file) => !file.startsWith("TriggerLibs/") && !(file.startsWith("Lib") && Object.hasOwn(libraries, file.slice(3))));
  const headers = [...script.matchAll(/^\/\/-{20,}\r?\n\/\/ ([^\r\n]+)\r?\n\/\/-{20,}/gm)].map((match) => ({ at: match.index, text: match[1]! }));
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
    const start = bodies.get(call.within)!;
    const header = headers.filter((candidate) => candidate.at < start).at(-1)?.text;
    return { line: lineOf(call.at), source: sourceOf(header, call.within) };
  };

  const findings: { readonly at: number; readonly finding: NativeCallFinding }[] = [];
  const unknown = new Map<string, ScannedCall[]>();
  for (const call of calls) {
    if (defined.has(call.name) || uncounted.has(call.name)) continue;
    const known = arities.get(call.name);
    if (known) {
      if (!known.has(call.args)) {
        const message = `${call.name} is given ${argumentsWord(call.args)} but takes ${counts(known)}, so the game won't compile the map script and the map won't load: give it ${counts(known)}`;
        findings.push({ at: call.at, finding: { ...where(call), message } });
      }
      continue;
    }
    const library = /^lib([A-Za-z0-9]+)_(.*)$/.exec(call.name);
    // A library's init function, one out of reach, and a mod library's own Galaxy are left alone.
    if (library && (library[2] === "InitLib" || !Object.hasOwn(game, library[1]!) || !Object.hasOwn(libraries, library[1]!))) continue;
    if (unseen) continue;
    unknown.set(call.name, [...(unknown.get(call.name) ?? []), call]);
  }
  for (const [name, found] of unknown) {
    const first = found[0]!;
    const many = found.length > 1 ? ` (${found.length} calls)` : "";
    const message = `${name}${many} is defined neither by a trigger library in reach of the map nor by the script, so if it doesn't exist the game won't compile the map script: check its name. A native the Editor's function list leaves out isn't in the library data, so if ${name} is one, this is fine`;
    findings.push({ at: first.at, finding: { ...where(first), message } });
  }
  return findings.sort((a, b) => a.at - b.at).map(({ finding }) => finding);
}

/** The findings as compile warnings: `MapScript.galaxy line 12 (the trigger Landfall): …`. */
export function nativeCallWarnings(script: string, libraries?: Readonly<Record<string, GameLibrary>>, file = "MapScript.galaxy"): string[] {
  return nativeCallFindings(script, libraries).map((finding) => `${file} line ${finding.line}${finding.source ? ` (${finding.source})` : ""}: ${finding.message}`);
}
