// The map triggers model (src/triggers/map-triggers.ts, ADR-0032): a package's Triggers and
// MapScript opened once into elements, each with its owner, edited, then saved once.
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { compileMission } from "../../src/map/compile-mission.js";
import { convertMissionTriggers } from "../../src/map/convert-mission-triggers.js";
import { MapTriggers } from "../../src/triggers/map-triggers.js";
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
    expect(MapTriggers.triggerVariable("Zeratul Dies")).toBe("gt_ZeratulDies");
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
