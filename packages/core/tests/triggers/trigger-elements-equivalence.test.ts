// Every Triggers and MapScript.galaxy splice, item read and Galaxy block read the golden corpus
// makes (the reference Missions, and the hero-moment Missions behind tests/triggers/golden), each
// compiled whole and then again beside a Kept trigger the Editor added, and a compile of Harbour
// beside its Kept triggers (a hold, a Kept trigger converted, a Blueprint trigger of its own), gives
// byte for byte the same on the element models (trigger-elements.ts, map-script-elements.ts) as on
// the text engines they replace. It guards the move to elements (#277) and goes with the text
// engines.
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

import { compileMission } from "../../src/map/compile-mission.js";
import { convertMissionTriggers } from "../../src/map/convert-mission-triggers.js";
import { missionMapPackage } from "../../src/map/mission-package.js";
import { loadWorkspace, readMissionBlueprint } from "../../src/plugins/workspace.js";
import { readMissionScript, scriptLines } from "../../src/script/name-script.js";
import { TriggerElements } from "../../src/triggers/trigger-elements.js";
import { MapScriptElements } from "../../src/triggers/map-script-elements.js";
import { spliceTriggers, textBlockText, textKeptItems, textLibraryItems, textScriptBlocks, textSharedBlocks, textSpliceMapScript, textTriggerItems, textTriggerItemTexts } from "../../src/triggers/map-triggers.js";
import { harbourWith, savedAt } from "../map/harbour-cuts.js";
import { copyOf } from "../mcp/harness.js";

const workDir = await mkdtemp(path.join(tmpdir(), "sc2-adjutant-elements-"));
afterAll(() => rm(workDir, { recursive: true, force: true }));
afterEach(() => {
  vi.restoreAllMocks();
});

/** A trigger as the Editor saves one, with a call: added to a compiled package, it makes the next compile splice. */
const KEPT_ITEM = '        <Item Type="Trigger" Id="7E570001"/>\r\n';
const KEPT_ELEMENTS = [
  '    <Element Type="Trigger" Id="7E570001">',
  '        <Event Type="FunctionCall" Id="7E570002"/>',
  "    </Element>",
  '    <Element Type="FunctionCall" Id="7E570002">',
  '        <FunctionDef Type="FunctionDef" Library="Ntve" Id="00000001"/>',
  "    </Element>",
  "",
].join("\r\n");

/** The package at `map` with a Kept trigger the Editor added. */
async function addKeptTrigger(map: string): Promise<void> {
  const file = path.join(map, "Triggers");
  const triggers = await readFile(file, "utf8");
  await writeFile(file, triggers.replace(/^ {4}<\/Root>/m, `${KEPT_ITEM}    </Root>`).replace(/^<\/TriggerData>/m, `${KEPT_ELEMENTS}</TriggerData>`));
}

/** Compiles a reference Mission as the golden does, in place in a copy of its Workspace, then again beside a Kept trigger. */
async function reference(name: string): Promise<void> {
  const caseDir = await mkdtemp(path.join(workDir, "case-"));
  const root = path.join(caseDir, "reference");
  await cp(fileURLToPath(new URL("../fixtures/workspaces/reference/", import.meta.url)), root, { recursive: true });
  const blueprintPath = path.join(root, "missions", name, "blueprint.json");
  const { blueprint, workspace } = await readMissionBlueprint(blueprintPath);
  const mission = await readMissionScript(blueprint, blueprintPath, workspace);
  const audioDir = path.join(caseDir, "audio");
  await mkdir(audioDir);
  for (const line of scriptLines(mission!.script)) await writeFile(path.join(audioDir, `${line.soundId}.ogg`), `${line.soundId}\n`);
  await compileMission(workspace, blueprintPath, undefined, { audioDir, savedAt });
  await addKeptTrigger(await missionMapPackage(blueprintPath));
  await compileMission(workspace, blueprintPath, undefined, { audioDir, savedAt });
}

const SCENES = ["", "## Scene 2: THE FIELD", "", "**NOVA** `D-01-01-02-001-NOVA`: TODO(author)", "**NOVA** `D-01-01-02-002-NOVA`: TODO(author)", "", "## Scene 3: THE RIDGE", "", "**NOVA** `D-01-01-03-001-NOVA`: TODO(author)", "**NOVA** `D-01-01-03-002-NOVA`: TODO(author)", ""].join("\n");
const unit = (id: string, x: number, y: number) => ({ id, name: id, zoneId: "field", kind: "unit", unitType: "Marine", player: 1, position: { x, y, z: 0 }, rotation: 0 });
const camera = { id: "cam-wide", name: "cam-wide", zoneId: "field", kind: "camera", position: { x: 20, y: 20 }, cameraTarget: { x: 20, y: 20 }, cameraValues: [{ index: "Distance", value: 30 }] };

/** Compiles Radio Field as tests/triggers/hero-moment-lines.test.ts does for its goldens, then again beside a Kept trigger. */
async function heroMoment({ triggerScene = false, afterHandback = false, timer = false }): Promise<void> {
  const root = await copyOf("cinematic");
  await cp(fileURLToPath(new URL("../fixtures/workspaces/bell/mods/bell-story/", import.meta.url)), path.join(root, "mods/bell-story"), { recursive: true });
  const configPath = path.join(root, "sc2-adjutant.workspace.json");
  await writeFile(configPath, JSON.stringify({ ...JSON.parse(await readFile(configPath, "utf8")), campaignMod: "Bell-Story", mods: ["bell-story"] }));
  const modPath = path.join(root, "mods/bell-story/blueprint.json");
  await writeFile(modPath, JSON.stringify({ ...JSON.parse(await readFile(modPath, "utf8")), characters: [{ speaker: "NOVA", id: "Nova" }, { speaker: "ZERATUL", id: "Zeratul" }], ui: { heroMoment: {} } }));
  const mission = path.join(root, "missions/radio-field");
  await writeFile(path.join(mission, "radio-field.md"), (await readFile(path.join(mission, "radio-field.md"), "utf8")) + SCENES);
  const blueprintPath = path.join(mission, "blueprint.json");
  const blueprint = JSON.parse(await readFile(blueprintPath, "utf8"));
  blueprint.anchors = [camera, unit("nova", 10, 10), unit("zeratul", 12, 10)];
  blueprint.screenplay.script.speakerAnchors = { NOVA: "nova" };
  blueprint.screenplay.script.cues.push({ scene: 3, cue: { type: "anchorEntersZone", anchorId: "zeratul", zoneId: "field" } });
  if (triggerScene) {
    blueprint.screenplay.script.cues.push({ scene: 2, cue: { type: "anchorEntersZone", anchorId: "nova", zoneId: "field" } });
    blueprint.screenplay.script.triggerScenes = [{ id: "landing", scene: 2 }];
    await mkdir(path.join(mission, "trigger-scenes"), { recursive: true });
    await writeFile(path.join(mission, "trigger-scenes/landing.json"), JSON.stringify({ shots: [{ camera: "cam-wide", afterMs: 0 }], ...(afterHandback ? { handback: { linesFrom: "radio_field-2-2" } } : {}) }));
  }
  if (timer) blueprint.outcomes = { victory: [], defeat: [{ type: "timer", seconds: 300 }] };
  await writeFile(blueprintPath, JSON.stringify(blueprint));
  await compileMission(await loadWorkspace(root), blueprintPath, undefined);
  await addKeptTrigger(await missionMapPackage(blueprintPath));
  await compileMission(await loadWorkspace(root), blueprintPath, undefined);
}

/** Compiles Harbour beside its Kept triggers, as tests/triggers/map-triggers.test.ts does: a hold, a Kept trigger converted, a Blueprint trigger of its own, twice. */
async function harbour(): Promise<void> {
  const mission = await harbourWith("authored-trigger");
  const strings = await readFile(path.join(mission.mapDir, "enUS.SC2Data/LocalizedData/TriggerStrings.txt"), "utf8");
  const id = (name: string): string => new RegExp(`^Trigger/Name/([0-9A-F]{8})=${name}\\r$`, "m").exec(strings)![1]!;
  await convertMissionTriggers(mission.workspace, mission.blueprintPath, { triggers: ["7611B84F"] });
  const triggersDir = path.join(path.dirname(mission.blueprintPath), "triggers");
  await writeFile(path.join(triggersDir, "gather-fighters.json"), JSON.stringify({ kind: "trigger", id: "5A5A1001", name: "Gather Fighters", actions: [] }, null, 2));
  const blueprint = JSON.parse(await readFile(mission.blueprintPath, "utf8"));
  const kept = [
    { id: "mission-start", kind: "trigger", editorId: id("Mission Start"), name: "Mission Start", hold: { until: { type: "keptTriggerRuns", triggerId: "zeratul-dies" } } },
    { id: "zeratul-dies", kind: "trigger", editorId: id("Zeratul Dies"), name: "Zeratul Dies" },
  ];
  await writeFile(mission.blueprintPath, JSON.stringify({ ...blueprint, triggers: [...blueprint.triggers, "triggers/gather-fighters.json"], kept }, null, 2));
  await compileMission(mission.workspace, mission.blueprintPath, undefined, { savedAt });
  await compileMission(mission.workspace, mission.blueprintPath, undefined, { savedAt });
}

const corpus = [
  { name: "Ember Reach", compile: () => reference("ember-reach") },
  { name: "Ember Reach (hero run)", compile: () => reference("ember-reach-run") },
  { name: "Radio Field's hero moment lines", compile: () => heroMoment({}) },
  { name: "Radio Field's held lines", compile: () => heroMoment({ triggerScene: true }) },
  { name: "Radio Field's lines after a handback", compile: () => heroMoment({ triggerScene: true, afterHandback: true }) },
  { name: "Radio Field's clocks", compile: () => heroMoment({ timer: true }) },
  { name: "Harbour beside its Kept triggers", compile: harbour },
];

/** What a call gave: its value, or the refusal it threw. */
const outcome = (run: () => unknown): unknown => {
  try {
    const value = run();
    return value instanceof Map ? [...value] : value;
  } catch (error) {
    return { refused: (error as Error).message };
  }
};

describe("a map's Triggers and MapScript read into elements", () => {
  it.each(corpus)("are spliced and read for $name byte for byte as the text engines do it", async ({ compile }) => {
    const splices: { readonly now: unknown; readonly old: () => unknown }[] = [];
    const reads: { readonly now: unknown; readonly old: () => unknown }[] = [];
    const splice = TriggerElements.prototype.splice;
    vi.spyOn(TriggerElements.prototype, "splice").mockImplementation(function (this: TriggerElements, generated, previous, skip, scope, inPlace) {
      const existing = this.write();
      const fresh = generated?.write();
      splices.push({
        now: outcome(() => {
          const { elements, items } = splice.call(this, generated, previous, skip, scope, inPlace);
          return { content: elements.write(), items };
        }),
        old: () => outcome(() => spliceTriggers(existing, fresh, previous, skip, scope, inPlace)),
      });
      return splice.call(this, generated, previous, skip, scope, inPlace);
    });
    const reader = <Name extends "itemTexts" | "items" | "compiledItems" | "keptItems">(name: Name, old: (text: string, ...args: Parameters<TriggerElements[Name]>) => unknown): void => {
      const original = TriggerElements.prototype[name] as (...args: unknown[]) => unknown;
      vi.spyOn(TriggerElements.prototype, name).mockImplementation(function (this: TriggerElements, ...args: unknown[]) {
        const text = this.write();
        reads.push({ now: outcome(() => original.apply(this, args)), old: () => outcome(() => old(text, ...(args as Parameters<TriggerElements[Name]>))) });
        return original.apply(this, args) as never;
      });
    };
    reader("itemTexts", (text, scope) => textTriggerItemTexts(text, scope));
    reader("items", (text, scope) => textLibraryItems(text, scope));
    reader("compiledItems", (text, scope) => textTriggerItems(text, scope));
    reader("keptItems", (text, compiled, scope) => textKeptItems(text, compiled, scope));
    const scripts: { readonly now: unknown; readonly old: () => unknown }[] = [];
    const script = <Name extends "splice" | "shared" | "block" | "recordedBlocks">(name: Name, written: (value: ReturnType<MapScriptElements[Name]>) => unknown, old: (text: string, ...args: Parameters<MapScriptElements[Name]>) => unknown): void => {
      const original = MapScriptElements.prototype[name] as (...args: unknown[]) => ReturnType<MapScriptElements[Name]>;
      vi.spyOn(MapScriptElements.prototype, name).mockImplementation(function (this: MapScriptElements, ...args: unknown[]) {
        const text = this.write();
        scripts.push({ now: outcome(() => written(original.apply(this, args))), old: () => outcome(() => old(text, ...(args as Parameters<MapScriptElements[Name]>))) });
        return original.apply(this, args) as never;
      });
    };
    script("splice", ({ elements, blocks }) => ({ content: elements.write(), blocks }), (text, generated, previous, skip, order) => textSpliceMapScript(text, generated?.write(), previous, skip, order));
    script("shared", (shared) => shared, (text, generated) => textSharedBlocks(text, generated.write()));
    script("block", (block) => block, (text, id) => textBlockText(text, id));
    script("recordedBlocks", (blocks) => blocks, (text) => textScriptBlocks(text));

    await compile();

    expect(splices.length).toBeGreaterThan(0);
    expect(reads.length).toBeGreaterThan(0);
    expect(scripts.filter((each) => (each.now as { content?: string } | undefined)?.content !== undefined).length).toBeGreaterThan(0);
    for (const each of [...splices, ...reads, ...scripts]) expect(each.now).toEqual(each.old());
  }, 180_000);
});
