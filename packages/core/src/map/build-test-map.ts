// A test map with a Debug Menu, from a spec file: a copy of a map under a git-ignored output/
// folder, the test's own Galaxy if it has any, and a floating panel with a button per thing to try
// (src/triggers/debug-menu.ts). The map it copies is never changed. A spec with clips also gets a
// clip copy beside the test map, `<Name>-clips.SC2Map`, whose Clip Run plays them for a capture
// (src/triggers/clip-run.ts), and their list, `<Name>-clips.json`.

import { existsSync } from "node:fs";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

import { CLIP_RUN_BANK, CLIP_RUN_INIT, CLIP_RUN_LEAD_SECONDS, type ClipListing, clipListing, clipRunScript, ClipSchema } from "../triggers/clip-run.js";
import { withCustomScript, withCustomScriptInMapScript } from "../triggers/custom-script.js";
import { DEBUG_MENU_INIT, debugMenuScript, DebugMenuSchema, GalaxyIdentifierSchema } from "../triggers/debug-menu.js";
import { nativeCallWarnings } from "../triggers/native-calls.js";
import { galaxyIdentifier } from "../triggers/trigger-model.js";
import { writeMapScript } from "../triggers/write-map-script.js";
import { realPathOf } from "../util/inside.js";

/** The test's Custom Script element, in Triggers and MapScript.galaxy, and its init function. */
const SCRIPT_ID = "E7720001";
const SCRIPT_INIT = "DebugTest_Init";

export const TestMapSpecSchema = DebugMenuSchema.extend({
  base: z.string().min(1).optional().describe("The Map Package to copy, relative to the spec. Left out, `map` is used as it stands, for a test map another script has just built"),
  map: z.string().min(1).describe("The test map, relative to the spec: a .SC2Map inside an output/ folder. With base, anything there is replaced"),
  triggers: z.enum(["keep", "replace"]).default("keep").describe("keep: the map's own triggers run too. replace: only the test's script and the menu run"),
  script: z.string().min(1).optional().describe("A .galaxy file, relative to the spec, with the functions the buttons run"),
  init: GalaxyIdentifierSchema.optional().describe("A function of the script with no parameters, called as the map initializes, such as one that adds its own Map Initialization trigger"),
  clips: z
    .array(ClipSchema)
    .min(1)
    .optional()
    .describe("Things to set off and film, in order, played by the clip copy's Clip Run for a capture: never in the test map the author plays"),
});
export type TestMapSpec = z.infer<typeof TestMapSpecSchema>;

export type TestMapPlan = {
  readonly spec: TestMapSpec;
  readonly specPath: string;
  readonly base?: string;
  readonly map: string;
  readonly script?: string;
};

export type TestMapResult = {
  readonly map: string;
  readonly buttons: number;
  /** How many clips the clip copy plays; 0 when the spec has none. */
  readonly clips: number;
  /** The clip copy and its clip list, when the spec has clips. */
  readonly clipMap?: string;
  readonly clipList?: string;
  readonly warnings: readonly string[];
};

/**
 * The clip list written beside a test map with clips (`<Name>-clips.json`), for the capture that
 * films its Clip Run and the Clip Review that shows the clips: the clip copy's file name, beside it,
 * the bank its Clip Run saves, how long it waits before the first clip, and each clip in mark order.
 */
export type ClipList = { readonly title: string; readonly map: string; readonly bank: string; readonly leadSeconds: number; readonly clips: readonly ClipListing[] };

/** A test map's clip copy and clip list: `<Name>-clips.SC2Map` and `<Name>-clips.json`, beside it. */
export function clipFiles(map: string): { readonly map: string; readonly list: string } {
  const stem = path.join(path.dirname(map), `${path.basename(map, ".SC2Map")}-clips`);
  return { map: `${stem}.SC2Map`, list: `${stem}.json` };
}

const isPackage = (folder: string): boolean => existsSync(path.join(folder, "ComponentList.SC2Components"));

/** The spec file read and checked, with its paths resolved; throws with every problem the spec has. */
export async function readTestMapSpec(file: string): Promise<TestMapPlan> {
  const specPath = path.resolve(file);
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(specPath, "utf8"));
  } catch (error) {
    throw new Error(`Can't read the test map spec ${specPath}: ${(error as Error).message}`);
  }
  const parsed = TestMapSpecSchema.safeParse(raw);
  if (!parsed.success) throw new Error(`${specPath}:\n${parsed.error.issues.map((issue) => `  ${issue.path.join(".") || "the spec"}: ${issue.message}`).join("\n")}`);
  const spec = parsed.data;
  const at = (relative: string) => path.resolve(path.dirname(specPath), relative);
  const plan: TestMapPlan = { spec, specPath, map: at(spec.map), ...(spec.base !== undefined ? { base: at(spec.base) } : {}), ...(spec.script !== undefined ? { script: at(spec.script) } : {}) };

  // By real path, so a link named output can't lead the write to a Mission's own package.
  const map = await realPathOf(plan.map);
  if (path.extname(map) !== ".SC2Map" || !map.split(path.sep).slice(0, -1).includes("output")) throw new Error(`map ${plan.map} must be a .SC2Map inside an output/ folder: a test map never goes over a Mission's own package`);
  // Every build replaces or removes the map's clip copy, so neither may be another map's.
  if (path.basename(map, ".SC2Map").endsWith("-clips")) throw new Error(`map ${plan.map} ends in -clips, which is a test map's clip copy: name it something else`);
  if (plan.base !== undefined) {
    const base = await realPathOf(plan.base);
    if (base === clipFiles(map).map) throw new Error(`base ${plan.base} is the clip copy of map, which the build replaces: copy the base from elsewhere`);
    if (!isPackage(base)) throw new Error(`No Map Package at base ${plan.base}`);
    const apart = (from: string, to: string) => path.relative(from, to).startsWith("..");
    if (!apart(base, map) || !apart(map, base)) throw new Error("base and map must be two separate packages");
  } else if (!isPackage(map)) throw new Error(`No Map Package at map ${plan.map}: give base to copy one there`);
  if (plan.script !== undefined && !existsSync(plan.script)) throw new Error(`No script at ${plan.script}`);
  if (spec.init !== undefined && plan.script === undefined) throw new Error("init names a function of script, which the spec doesn't have");
  if (spec.triggers === "replace") {
    const named = spec.buttons.filter((button) => button.trigger !== undefined).map((button) => button.label);
    if (named.length > 0) throw new Error(`${named.join(", ")}: a button can't run one of the map's triggers when triggers is "replace"`);
  }
  return plan;
}

/** A script with no triggers that loads the libraries `mapScript` does, so test code can call the map's mods. */
function emptied(mapScript: string | undefined, mapName: string): string {
  const empty = writeMapScript({ mapName, triggers: { variables: [], triggers: [] } }).replace(/\r\n/g, "\n");
  const toInitLibs = /^[\s\S]*?\nvoid InitLibs \(\) \{[\s\S]*?\n\}\n/;
  const head = toInitLibs.exec(mapScript?.replace(/\r\n/g, "\n") ?? "");
  const own = toInitLibs.exec(empty);
  return head && own ? head[0] + empty.slice(own[0].length) : empty;
}

/** Builds the test map a plan describes. Nothing is written until the whole script is made. */
export async function buildTestMap(plan: TestMapPlan): Promise<TestMapResult> {
  const { spec, map } = plan;
  const source = plan.base ?? map;
  const sourceScript = path.join(source, "MapScript.galaxy");
  const before = existsSync(sourceScript) ? await readFile(sourceScript, "utf8") : undefined;
  const replace = spec.triggers === "replace";
  const mapScript = replace ? emptied(before, path.basename(map, ".SC2Map")) : before;
  if (mapScript === undefined) throw new Error(`${source} has no MapScript.galaxy: compile it, or save it in the Editor, first`);

  const missing: string[] = [];
  const triggerVariable = (name: string): string => {
    const variable = `gt_${galaxyIdentifier(name)}`;
    if (!new RegExp(`^trigger ${variable};`, "m").test(mapScript)) missing.push(name);
    return variable;
  };
  const menu = debugMenuScript(spec, triggerVariable);
  if (missing.length > 0) throw new Error(`The map has no trigger named ${missing.join(", ")}`);
  const test = plan.script !== undefined ? (await readFile(plan.script, "utf8")).replace(/\r\n/g, "\n").trimEnd() : "";
  if (spec.init !== undefined && !new RegExp(`^void ${spec.init} ?\\(\\s*\\)`, "m").test(test)) throw new Error(`${plan.script} has no function void ${spec.init} ()`);
  const clips = spec.clips ?? [];
  const clipRun = clips.length > 0 ? clipRunScript(clips, spec.buttons) : undefined;
  const scriptWith = (run: string | undefined): string => {
    const init = [`void ${SCRIPT_INIT} () {`, ...(spec.init !== undefined ? [`    ${spec.init}();`] : []), `    ${DEBUG_MENU_INIT}();`, ...(run !== undefined ? [`    ${CLIP_RUN_INIT}();`] : []), "}"].join("\n");
    return [...(test ? [test] : []), menu, ...(run !== undefined ? [run] : []), init].join("\n\n");
  };
  const script = scriptWith(undefined);
  const sourceTriggers = path.join(source, "Triggers");
  const triggersBefore = !replace && existsSync(sourceTriggers) ? await readFile(sourceTriggers, "utf8") : undefined;
  const files = (code: string) => ({ triggers: withCustomScript(triggersBefore, SCRIPT_ID, code, SCRIPT_INIT), mapScript: withCustomScriptInMapScript(mapScript, SCRIPT_ID, code, SCRIPT_INIT) });
  const written = files(script);
  const clipScript = clipRun !== undefined ? scriptWith(clipRun) : undefined;
  const clipWritten = clipScript !== undefined ? files(clipScript) : undefined;

  if (plan.base !== undefined) {
    await rm(map, { recursive: true, force: true });
    await mkdir(path.dirname(map), { recursive: true });
    await cp(plan.base, map, { recursive: true });
  }
  await writeFile(path.join(map, "Triggers"), written.triggers);
  await writeFile(path.join(map, "MapScript.galaxy"), written.mapScript);
  // Trigger libraries imported into the map override the game's own and can fail to compile.
  if (replace) await rm(path.join(map, "Base.SC2Data", "TriggerLibs"), { recursive: true, force: true });

  // The clip copy is the test map with the Clip Run added, so the two never differ in anything else.
  // Without clips, one an earlier build left is removed, so no capture films a stale run.
  const clipped = clipFiles(map);
  await rm(clipped.map, { recursive: true, force: true });
  await rm(clipped.list, { force: true });
  if (clipWritten !== undefined) {
    await cp(map, clipped.map, { recursive: true });
    await writeFile(path.join(clipped.map, "Triggers"), clipWritten.triggers);
    await writeFile(path.join(clipped.map, "MapScript.galaxy"), clipWritten.mapScript);
    const list: ClipList = { title: spec.title, map: path.basename(clipped.map), bank: CLIP_RUN_BANK, leadSeconds: CLIP_RUN_LEAD_SECONDS, clips: clipListing(clips) };
    await writeFile(clipped.list, `${JSON.stringify(list, null, 2)}\n`);
  }
  // Only the test's own code: the map's was checked by its own compile.
  const warnings = nativeCallWarnings(clipScript ?? script, undefined, "the test's script").filter((warning) => !definedIn(mapScript, warning));
  return { map, buttons: spec.buttons.length, clips: clips.length, ...(clipWritten !== undefined ? { clipMap: clipped.map, clipList: clipped.list } : {}), warnings };
}

/** The line a build's report gives its clip copy; none without one. */
export function describeClipMap({ clipMap, clipList, clips }: TestMapResult): string[] {
  return clipMap !== undefined ? [`Wrote ${clipMap}, whose Clip Run plays ${clips} clip${clips === 1 ? "" : "s"} for a capture, and its clip list ${clipList}`] : [];
}

/** Whether a warning is about a function the map's own script defines. */
function definedIn(mapScript: string, warning: string): boolean {
  const name = /: (\w+)(?: \(\d+ calls\))? is defined neither/.exec(warning)?.[1];
  return name !== undefined && new RegExp(`^\\w[\\w\\[\\]]* ${name} ?\\(`, "m").test(mapScript);
}
