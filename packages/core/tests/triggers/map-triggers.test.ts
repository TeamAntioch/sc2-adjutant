// The map triggers model (src/triggers/map-triggers.ts, ADR-0032): a package's Triggers and
// MapScript opened once into elements, each with its owner, edited, then saved once.
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { compileMission } from "../../src/map/compile-mission.js";
import { convertMissionTriggers } from "../../src/map/convert-mission-triggers.js";
import { MapTriggers } from "../../src/triggers/map-triggers.js";
import { NTVE_FUNCTIONS as F } from "../../src/triggers/trigger-catalog.js";
import { writeTriggersXml } from "../../src/triggers/triggers-xml.js";
import { writeMapScript } from "../../src/triggers/write-map-script.js";
import { triggerNameStrings } from "../../src/triggers/write-trigger-strings.js";
import { harbourWith, readPackage, savedAt } from "../map/harbour-cuts.js";

afterEach(() => {
  vi.restoreAllMocks();
});

/** A Map Package's script as writeMapScript writes an empty one, the libraries' init and a trigger. */
const SCRIPT = [
  "include \"TriggerLibs/NativeLib\"",
  "",
  "void InitLibs () {",
  "    libNtve_InitLib();",
  "}",
  "",
  "trigger gt_MissionStart;",
  "",
  "//--------------------------------------------------------------------------------------------------",
  "// Map Initialization",
  "//--------------------------------------------------------------------------------------------------",
  "void InitMap () {",
  "    InitLibs();",
  "}",
  "",
].join("\r\n");

describe("a copy of a map's triggers", () => {
  it("adds a custom script to Triggers and MapScript, replacing an earlier one of the same id", () => {
    const opened = MapTriggers.of({ script: SCRIPT });

    const once = opened.withCustomScript({ id: "Tour", script: "void Tour_Init () {\n}", init: "Tour_Init" });
    const twice = once.withCustomScript({ id: "Tour", script: "void Tour_Init () {\n    Wait(1.0, c_timeReal);\n}", init: "Tour_Init" });

    expect(twice.triggers!.match(/<Element Type="CustomScript" Id="Tour">/g)).toHaveLength(1);
    expect(twice.triggers).toContain("                Wait(1.0, c_timeReal);");
    expect(twice.script!.match(/\/\/ Custom Script Tour\r\n/g)).toHaveLength(1);
    expect(twice.script).toContain("    InitLibs();\r\n    Tour_Init(); // Tour\r\n");
    // A value edit: the model it came from is unchanged.
    expect(opened.triggers).toBeUndefined();
  });

  it("knows the triggers its script declares, by the Editor's name", () => {
    const opened = MapTriggers.of({ script: SCRIPT });

    expect(opened.declaresTrigger("Mission Start")).toBe(true);
    expect(opened.declaresTrigger("Zeratul Dies")).toBe(false);
  });

  it("clears the map's triggers, keeping the libraries its script loads when asked", () => {
    const withMod = SCRIPT.replace("    libNtve_InitLib();", "    libNtve_InitLib();\r\n    libABCD1234_InitLib();");
    const opened = MapTriggers.of({ triggers: "<TriggerData/>", script: withMod });

    const kept = opened.cleared("Test", { keepLibraries: true });
    const bare = opened.cleared("Test");

    expect(kept.triggers).toBeUndefined();
    expect(kept.declaresTrigger("Mission Start")).toBe(false);
    expect(kept.script).toContain("libABCD1234_InitLib();");
    expect(bare.script).not.toContain("libABCD1234_InitLib();");
    expect(bare.script).toContain("void InitMap ()");
  });

  it("is the concepts' triggers alone, Triggers and MapScript written whole with their names", () => {
    const doc = { variables: [], triggers: [{ id: "0000BBBB", name: "Count Up", events: [{ id: "0000BBBC", def: F.mapInit, params: {} }], actions: [] }] };

    const model = MapTriggers.ofConcepts(doc, "Combat");

    expect(model.triggers).toBe(writeTriggersXml(doc));
    expect(model.script).toBe(writeMapScript({ mapName: "Combat", triggers: doc }));
    expect(model.conceptNames()).toEqual(triggerNameStrings(doc));
  });
});

describe("a compile beside Kept triggers", () => {
  it("goes through the model: a hold on a Kept trigger, a Kept trigger converted and a Blueprint trigger of its own, each element owned, saved once", async () => {
    const mission = await harbourWith("authored-trigger");
    const before = await readPackage(mission.mapDir);
    const strings = before[2]!;
    const id = (name: string): string => new RegExp(`^Trigger/Name/([0-9A-F]{8})=${name}\\r$`, "m").exec(strings)![1]!;
    // "Hyperion Fighter Acquire Target" converted into the Blueprint, "Mission Start" held until "Zeratul Dies" runs, and a trigger of the Blueprint's own.
    await convertMissionTriggers(mission.workspace, mission.blueprintPath, { triggers: ["7611B84F"] });
    const triggersDir = path.join(path.dirname(mission.blueprintPath), "triggers");
    await writeFile(path.join(triggersDir, "gather-fighters.json"), JSON.stringify({ kind: "trigger", id: "5A5A1001", name: "Gather Fighters", actions: [] }, null, 2));
    const blueprint = JSON.parse(await readFile(mission.blueprintPath, "utf8"));
    await writeFile(
      mission.blueprintPath,
      JSON.stringify(
        {
          ...blueprint,
          triggers: [...blueprint.triggers, "triggers/gather-fighters.json"],
          kept: [
            { id: "mission-start", kind: "trigger", editorId: id("Mission Start"), name: "Mission Start", hold: { until: { type: "keptTriggerRuns", triggerId: "zeratul-dies" } } },
            { id: "zeratul-dies", kind: "trigger", editorId: id("Zeratul Dies"), name: "Zeratul Dies" },
          ],
        },
        null,
        2,
      ),
    );
    const saved: MapTriggers[] = [];
    const save = MapTriggers.prototype.saveMapScript;
    vi.spyOn(MapTriggers.prototype, "saveMapScript").mockImplementation(function (this: MapTriggers, ...args) {
      saved.push(this);
      return save.apply(this, args);
    });

    await compileMission(mission.workspace, mission.blueprintPath, undefined, { savedAt });

    // One model saved the compile's Triggers and MapScript, its elements each owned.
    expect(saved).toHaveLength(1);
    const owners = new Map(saved[0]!.elements().map((element) => [`${element.type}/${element.id}`, element.owner]));
    expect(owners.get(`Trigger/${id("Mission Start")}`)).toBe("held");
    expect(owners.get(`Trigger/${id("Zeratul Dies")}`)).toBe("kept");
    expect(owners.get("Trigger/7611B84F")).toBe("converted");
    expect(owners.get("Trigger/5A5A1001")).toBe("authored");
    expect([...owners.values()]).toContain("concept");

    const [triggers, script] = await readPackage(mission.mapDir);
    // The held trigger's start is switched off, as the Editor does; the cue runs it once Zeratul Dies has run.
    expect(script).not.toContain("    TriggerAddEventMapInit(gt_MissionStart);\r\n");
    expect(script).toContain("    TriggerWaitForTrigger(gt_ZeratulDies, true);\r\n    TriggerExecute(gt_MissionStart, true, false);\r\n");
    // The converted one is written as the Editor had it, where it had it; the Blueprint's own beside it.
    const element = (text: string, key: string): string => new RegExp(`^    <Element Type="Trigger" Id="${key}">[\\s\\S]*?^    </Element>`, "m").exec(text)![0];
    expect(element(triggers!, "7611B84F")).toBe(element(before[0]!, "7611B84F"));
    expect(triggers).toContain('<Element Type="Trigger" Id="5A5A1001">');
    expect(script).toContain("void gt_GatherFighters_Init () {");

    // Compiled again, the package is the same.
    const first = await readPackage(mission.mapDir);
    await compileMission(mission.workspace, mission.blueprintPath, undefined, { savedAt });
    expect(await readPackage(mission.mapDir)).toEqual(first);
  }, 60_000);
});

describe("a Kept element edited in place", () => {
  const BASIC = path.join(import.meta.dirname, "..", "fixtures", "editor-triggers", "basic");
  const basic = async (): Promise<MapTriggers> =>
    MapTriggers.of({ triggers: await readFile(path.join(BASIC, "Triggers"), "utf8"), script: await readFile(path.join(BASIC, "MapScript.galaxy"), "utf8"), strings: await readFile(path.join(BASIC, "TriggerStrings.txt"), "utf8") });
  /** The text of the element of `type` and `id` in `triggers`, to its closing line. */
  const element = (triggers: string, type: string, id: string): string => new RegExp(`^ *<Element Type="${type}" Id="${id}">[\\s\\S]*?</Element>\\r\\n`, "m").exec(triggers)?.[0] ?? "";

  it("reads a trigger's body: the calls and parameters it holds, in the order it reaches them", async () => {
    const model = await basic();
    expect(model.keptBody("Trigger", "40E4B031").inside.map((each) => `${each.type}/${each.id}`)).toEqual([
      "FunctionCall/AA2F608B",
      "FunctionCall/F2B482DD",
      "Param/A17EA09E",
      "Param/B80C142C",
      "Param/B24240A4",
      "FunctionCall/D94030F2",
      "Param/D4945B67",
      "Param/A56453FF",
      "Param/1FC157E1",
      "Param/1062A74A",
    ]);
  });

  it("sets a parameter's preset in the form it has, every other line as it was", async () => {
    const model = await basic();
    const param = model.file().elements.get("Param/A17EA09E")!;
    expect(model.paramForm(param)).toEqual({ form: "preset" });

    const set = model.withParam(param, { preset: { library: "Ntve", id: "00000001" } });

    expect(element(set.triggers!, "Param", "A17EA09E")).toBe('    <Element Type="Param" Id="A17EA09E">\r\n        <ParameterDef Type="ParamDef" Library="Ntve" Id="C3CF50B0"/>\r\n        <Preset Type="PresetValue" Library="Ntve" Id="00000001"/>\r\n    </Element>\r\n');
    expect(set.triggers!.replace(element(set.triggers!, "Param", "A17EA09E"), "")).toBe(model.triggers!.replace(element(model.triggers!, "Param", "A17EA09E"), ""));
  });

  it("removes a call with the parameters it holds, and its line in the trigger", async () => {
    const model = await basic();
    const { root, inside } = model.keptBody("Trigger", "40E4B031");
    const line = model.callLine([root, ...inside], "F2B482DD", ["FunctionCall"])!;

    const { model: removed, elements } = model.withoutCall(line);

    expect(elements.map((each) => each.id)).toEqual(["F2B482DD", "A17EA09E", "B80C142C", "B24240A4"]);
    for (const id of ["F2B482DD", "A17EA09E", "B80C142C", "B24240A4"]) expect(removed.triggers).not.toContain(`Id="${id}"`);
    expect(removed.triggers).toContain('<Action Type="FunctionCall" Id="D94030F2"/>');
  });

  it("copies a call after itself, each copied element under its new Id, a parameter set in the copy", async () => {
    const model = await basic();
    const { root, inside } = model.keptBody("Trigger", "40E4B031");
    const line = model.callLine([root, ...inside], "F2B482DD", ["FunctionCall"])!;
    const ids = new Map([
      ["FunctionCall/F2B482DD", "C0000001"],
      ["Param/A17EA09E", "C0000002"],
      ["Param/B80C142C", "C0000003"],
      ["Param/B24240A4", "C0000004"],
    ]);

    const copied = model.withCallCopied(line, line, ids, new Map([["A17EA09E", { preset: { library: "Ntve", id: "00000001" } }]]));

    expect(copied.triggers).toContain('<Action Type="FunctionCall" Id="F2B482DD"/>\r\n        <Action Type="FunctionCall" Id="C0000001"/>\r\n');
    expect(element(copied.triggers!, "FunctionCall", "C0000001")).toContain('<Parameter Type="Param" Id="C0000002"/>');
    expect(element(copied.triggers!, "Param", "C0000002")).toContain('<Preset Type="PresetValue" Library="Ntve" Id="00000001"/>');
    expect(element(copied.triggers!, "Param", "A17EA09E")).toContain('<Preset Type="PresetValue" Library="Ntve" Id="AEB4446D"/>');
  });

  it("replaces a Kept element's Galaxy section, in the script's line endings", async () => {
    const model = await basic();
    const section = model.keptSection("gt_MeleeInitialization")!;
    expect(section).toContain("// Trigger: Melee Initialization\r\n");

    const replaced = model.withKeptSection("gt_MeleeInitialization", section.replace("TriggerDebugOutput(1,", "TriggerDebugOutput(2,").replace(/\r\n/g, "\n"));

    expect(replaced.keptSection("gt_MeleeInitialization")).toBe(section.replace("TriggerDebugOutput(1,", "TriggerDebugOutput(2,"));
    expect(replaced.script).toBe(model.script!.replace("TriggerDebugOutput(1,", "TriggerDebugOutput(2,"));
  });
});
