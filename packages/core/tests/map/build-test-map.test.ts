// Test maps with a Debug Menu: the spec's checks, the menu's Galaxy and layout, and the copy. How
// the panel looks and its tooltips need the game.
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { buildTestMap, readTestMapSpec } from "../../src/map/build-test-map.js";
import { gameTriggerLibraries } from "../../src/mods/library-galaxy.js";
import { ClipSchema, filmedClips } from "../../src/triggers/clip-run.js";
import { debugMenuScript, DebugMenuSchema, menuColumns, orderedButtons, titleLines } from "../../src/triggers/debug-menu.js";
import { nativeCallFindings } from "../../src/triggers/native-calls.js";
import { writeMapScript } from "../../src/triggers/write-map-script.js";

const folders: string[] = [];
afterEach(async () => {
  await Promise.all(folders.splice(0).map((folder) => rm(folder, { recursive: true, force: true })));
});

const button = (label: string, more: Record<string, unknown> = {}) => ({ label, description: `What ${label} does`, run: `Test_${label}()`, ...more });
const SCRIPT = "void Test_Spawn () {\n    Wait(0.5, c_timeGame);\n}\n\nvoid Test_Init () {\n}\n";

/** A folder with a base map whose script has one trigger and loads a mod's library, and a spec over it. */
async function setup(fields: Record<string, unknown> = {}): Promise<{ root: string; spec: string; base: string; map: string }> {
  const root = await mkdtemp(path.join(tmpdir(), "build-test-map-"));
  folders.push(root);
  const base = path.join(root, "Base.SC2Map");
  await mkdir(path.join(base, "Base.SC2Data", "TriggerLibs"), { recursive: true });
  await writeFile(path.join(base, "ComponentList.SC2Components"), "");
  const script = writeMapScript({ mapName: "Base", triggers: { variables: [], triggers: [{ id: "00000001", name: "Send Wave", events: [], actions: [] }] } }).replace(/\r\n/g, "\n");
  await writeFile(path.join(base, "MapScript.galaxy"), script.replace('include "TriggerLibs/NativeLib"', 'include "TriggerLibs/NativeLib"\ninclude "LibTest"').replace("    libNtve_InitLib();", "    libNtve_InitLib();\n    libTest_InitLib();").replace(/\n/g, "\r\n"));
  await writeFile(path.join(base, "Triggers"), '<?xml version="1.0" encoding="utf-8"?>\n<TriggerData>\n    <Root>\n        <Item Type="Trigger" Id="00000001"/>\n    </Root>\n    <Element Type="Trigger" Id="00000001">\n    </Element>\n</TriggerData>\n');
  await writeFile(path.join(root, "test.galaxy"), SCRIPT);
  const spec = path.join(root, "spec.json");
  await writeFile(spec, JSON.stringify({ title: "Waves", base: "Base.SC2Map", map: "output/Test.SC2Map", script: "test.galaxy", init: "Test_Init", buttons: [button("Spawn")], ...fields }));
  return { root, spec, base, map: path.join(root, "output", "Test.SC2Map") };
}

const build = async (spec: string) => buildTestMap(await readTestMapSpec(spec));

describe("the Debug Menu's Galaxy", () => {
  it("gives every button its label, its description as a tooltip, and a trigger of its own", () => {
    const menu = DebugMenuSchema.parse({ title: "Waves", buttons: [{ label: 'Say "hi"', description: "A \\ and a quote", run: "int n = 3;\nTest_Spawn(n)" }, { label: "Wave", description: "Runs the map's trigger", trigger: "Send Wave" }] });
    const script = debugMenuScript(menu, () => "gt_SendWave");
    expect(script).toContain('dbgm_button[0] = DebugMenu_Button(dbgm_panel, "Say \\"hi\\"", "A \\\\ and a quote"');
    expect(script).toContain("bool DebugMenu_Run0 (bool testConds, bool runActions) {\n    int n = 3;\n    Test_Spawn(n);\n    return true;\n}");
    expect(script).toContain("    TriggerExecute(gt_SendWave, true, false);");
    expect(script).toContain("DebugMenu_Text(control, c_triggerControlPropertyTooltip, description);");
    expect(script).not.toContain("EventChatMessage");
  });

  it("calls only natives the game has, with the arguments they take", () => {
    const script = debugMenuScript(DebugMenuSchema.parse({ title: "T", buttons: [button("A", { run: "Wait(1.0, c_timeGame)" })] }), (name) => name);
    expect(nativeCallFindings(script)).toEqual([]);
  });

  it("keeps a group's buttons together under its heading, in the order the groups appear", () => {
    const { buttons } = DebugMenuSchema.parse({ title: "T", buttons: [button("A", { group: "One" }), button("B", { group: "Two" }), button("C"), button("D", { group: "One" })] });
    expect(orderedButtons(buttons).map((each) => each.label)).toEqual(["C", "A", "D", "B"]);
    expect(menuColumns(buttons)).toEqual([[{ button: 0 }, { heading: "One" }, { button: 1 }, { button: 2 }, { heading: "Two" }, { button: 3 }]]);
  });

  it("starts a column when one is full, without leaving a heading at its foot, and refuses more than fit", () => {
    const many = (count: number) => Array.from({ length: count }, (_, index) => button(`B${index}`));
    const columns = menuColumns(DebugMenuSchema.parse({ title: "T", buttons: [...many(14), button("Last", { group: "G" })] }).buttons);
    expect(columns.map((column) => column.length)).toEqual([14, 2]);
    expect(() => menuColumns(DebugMenuSchema.parse({ title: "T", buttons: many(61) }).buttons)).toThrow("more buttons than the screen has room for");
  });

  it("shows a group as one row when it is a dropdown, its options in a list of their own", () => {
    const menu = DebugMenuSchema.parse({ title: "T", dropdowns: ["Two"], buttons: [["A", "One"], ["B", "Two"], ["C", "Two"], ["D"]].map(([label, group]) => button(label!, { group, run: "Wait(1.0, c_timeGame)" })) });
    expect(menuColumns(menu.buttons, menu.dropdowns)).toEqual([[{ button: 0 }, { heading: "One" }, { button: 1 }, { dropdown: "Two" }]]);
    const script = debugMenuScript(menu, (name) => name);
    expect(script).toContain('dbgm_head[0] = DebugMenu_Button(dbgm_panel, "+ Two", "Opens or closes a list: B, C."');
    expect(script).toContain('dbgm_button[3] = DebugMenu_Button(dbgm_list[0], "C", "What C does"');
    // Picking closes the list and runs the option, every time it is pressed.
    expect(script).toContain("if (control == dbgm_button[i]) { DebugMenu_OpenList(-1); TriggerExecute(dbgm_run[i], true, false); return true; }");
    expect(nativeCallFindings(script)).toEqual([]);
  });

  it("opens a dropdown's list beside the panel, no lower than the menu bar", () => {
    const options = Array.from({ length: 15 }, (_, index) => button(`B${index}`, { group: "G" }));
    const list = (above: number) => {
      const buttons = [...Array.from({ length: above }, (_, index) => button(`A${index}`)), ...options];
      return /dbgm_list\[0\] = DialogCreate\((\d+), (\d+), c_anchorTopRight, (\d+), (\d+), false\)/.exec(debugMenuScript(DebugMenuSchema.parse({ title: "T", dropdowns: ["G"], buttons }), (name) => name))!.slice(1).map(Number);
    };
    expect(list(0)).toEqual([280, 720, 320, 140]);
    expect(list(14)).toEqual([280, 720, 320, 150]);
  });

  it("leaves room for a title that wraps, on a panel too narrow for it", () => {
    // Seen in the game on one column: the first wrapped onto the heading under it.
    expect(titleLines("Dropdown edges", 1)).toBe(2);
    expect(titleLines("Dropdowns", 1)).toBe(1);
    expect(titleLines("Dropdown edges", 2)).toBe(1);
    const rows = (title: string, count: number) => debugMenuScript(DebugMenuSchema.parse({ title, buttons: Array.from({ length: count }, (_, index) => button(`B${index}`)) }), (name) => name);
    expect(rows("Dropdowns", 1)).toContain('"What B0 does", 220, 30, 70);');
    expect(rows("Dropdown edges", 1)).toContain('"What B0 does", 220, 30, 104);');
    expect(rows("Dropdowns", 15)).toContain("DialogCreate(290, 830,");
    // With the title's second line, a full column is one row too many: two columns, where the title fits on one line.
    expect(rows("Dropdown edges", 15)).toContain("DialogCreate(520, 786,");
    expect(() => rows("W".repeat(32), 60)).not.toThrow();
  });

  it("makes the same Galaxy as before for a menu without dropdowns", () => {
    const script = debugMenuScript(DebugMenuSchema.parse({ title: "T", buttons: [button("A", { group: "G" })] }), (name) => name);
    expect(script).not.toMatch(/dbgm_list|dbgm_head|OpenList/);
  });

  it.each([
    ["a group no button has", ["Nope"], 1, "No button's group is Nope"],
    ["a group with more options than fit", ["G"], 16, "has 16 options and room for 15"],
  ])("refuses a dropdown of %s", (_, dropdowns, count, message) => {
    const menu = DebugMenuSchema.parse({ title: "T", dropdowns, buttons: Array.from({ length: count }, (_, index) => button(`B${index}`, { group: "G" })) });
    expect(() => debugMenuScript(menu, (name) => name)).toThrow(message);
  });

  it.each([
    ["no description", { label: "A", run: "X()" }],
    ["neither run nor trigger", { label: "A", description: "a" }],
    ["both run and trigger", { label: "A", description: "a", run: "X()", trigger: "Y" }],
    ["markup", { label: "A", description: "<c>", run: "X()" }],
    ["an unknown field", { label: "A", description: "a", run: "X()", hotkey: "Q" }],
  ])("refuses a button with %s", (_, bad) => {
    expect(DebugMenuSchema.safeParse({ title: "T", buttons: [bad] }).success).toBe(false);
  });
});

const clip = (label: string, more: Record<string, unknown> = {}) => ({ label, description: `What ${label} shows`, run: "Test_Spawn()", seconds: 6, ...more });

describe("a Clip Run", () => {
  it("plays each clip in a clip copy beside the test map, the menu hidden, marking each and ending the tour", async () => {
    const { root, spec, map } = await setup({
      buttons: [button("Spawn"), button("Wave", { group: "G", run: "Test_Spawn()" })],
      clips: [
        clip("First", { setup: "int n = 2;\nWait(n, c_timeGame)", camera: { unit: "Marine", distance: 18 } }),
        { label: "Second", description: "Presses Wave", button: "Wave", seconds: 2.5, camera: { point: [40, 52.5] } },
      ],
    });
    expect(await build(spec)).toEqual({ map, buttons: 2, clips: 2, clipMap: path.join(root, "output", "Test-clips.SC2Map"), clipList: path.join(root, "output", "Test-clips.json"), warnings: [] });
    // The test map the author plays has no Clip Run.
    expect(await readFile(path.join(map, "MapScript.galaxy"), "utf8")).not.toContain("ClipRun");
    const script = (await readFile(path.join(root, "output", "Test-clips.SC2Map", "MapScript.galaxy"), "utf8")).replace(/\r\n/g, "\n");
    expect(script).toContain("    Test_Init();\n    DebugMenu_Init();\n    ClipRun_Init();");
    expect(script).toContain('clrn_bank = BankLoad("ClipRun", 1);');
    const run = script.slice(script.indexOf("bool ClipRun_Start"));
    const steps = [
      "DebugMenu_Open(false);",
      "DialogSetVisible(dbgm_tab, PlayerGroupAll(), false);",
      // No one is at the keyboard: the camera goes only where the clips say.
      "CameraLockInput(1, true);",
      "UISetCursorVisible(PlayerGroupAll(), false);",
      "ClipRun_Setup1();",
      'UnitGroup("Marine", c_playerAny, RegionEntireMap(), UnitFilter(0, 0, 0, 0), 1)',
      "CameraFollowUnitGroup(1, clrn_follow, true, false);",
      "CameraSetValue(1, c_cameraValueDistance, 18.00, 0.0, -1, 10.0);",
      'BankValueSetFromInt(clrn_bank, "tour", "cue", 1);',
      // stop as well, so the host's capture sees the tour going and takes a still of each clip's start.
      'BankValueSetFromInt(clrn_bank, "tour", "stop", 1);',
      "clrn_run = TriggerCreate(\"ClipRun_Run1\");",
      "TriggerExecute(clrn_run, true, false);",
      "Wait(6.00, c_timeReal);",
      // What the last clip set off is stopped before the next one's setup.
      "TriggerStop(clrn_run);",
      // A point camera first lets go of the unit the first clip's camera followed: following an
      // empty group doesn't release it.
      "CameraFollowUnitGroup(1, CameraFollowUnitGroupGet(1), false, false);",
      "CameraPan(1, Point(40.00, 52.50), 0.0, -1, 10.0, false);",
      'BankValueSetFromInt(clrn_bank, "tour", "cue", 2);',
      'BankValueSetFromInt(clrn_bank, "tour", "stop", 2);',
      // Wave is the second button in menu order.
      "clrn_run = dbgm_run[1];",
      "TriggerExecute(clrn_run, true, false);",
      "Wait(2.50, c_timeReal);",
      "TriggerStop(clrn_run);",
      'BankValueSetFromInt(clrn_bank, "tour", "stop", -1);',
    ];
    // Each step is looked for after the one before it: those missing or out of order are left.
    let from = 0;
    const missing = steps.filter((step) => {
      const found = run.indexOf(step, from);
      if (found >= 0) from = found + step.length;
      return found < 0;
    });
    expect(missing).toEqual([]);
    expect(script).toContain("void ClipRun_Setup1 () {\n    int n = 2;\n    Wait(n, c_timeGame);\n}");
    expect(script).toContain("bool ClipRun_Run1 (bool testConds, bool runActions) {\n    Test_Spawn();\n    return true;\n}");
    expect(JSON.parse(await readFile(path.join(root, "output", "Test-clips.json"), "utf8"))).toEqual({
      title: "Waves",
      map: "Test-clips.SC2Map",
      bank: "ClipRun",
      leadSeconds: 12,
      clips: [
        { mark: 1, label: "First", description: "What First shows", seconds: 6 },
        { mark: 2, label: "Second", description: "Presses Wave", seconds: 2.5 },
      ],
    });
  });
  it("plays only the clips to film, numbered from 1, and lists the ones skipped", async () => {
    const { root, spec, map } = await setup({ clips: [clip("First"), clip("Second"), clip("Third")] });
    const result = await buildTestMap(await readTestMapSpec(spec), { film: ["Third", "Second"] });
    expect(result).toMatchObject({ clips: 2, skipped: ["First"] });
    const list = JSON.parse(await readFile(path.join(root, "output", "Test-clips.json"), "utf8"));
    expect(list.clips.map(({ mark, label }: { mark: number; label: string }) => [mark, label])).toEqual([[1, "Second"], [2, "Third"]]);
    expect(list.skipped).toEqual(["First"]);
    expect(await readFile(path.join(root, "output", "Test-clips.SC2Map", "MapScript.galaxy"), "utf8")).not.toContain("ClipRun_Run3");
    expect(existsSync(map)).toBe(true);
  });

  it("refuses to film a label no clip has, writing nothing", async () => {
    const { spec, map } = await setup({ clips: [clip("First")] });
    await expect(buildTestMap(await readTestMapSpec(spec), { film: ["Frist"] })).rejects.toThrow("No clip is labelled Frist");
    expect(existsSync(map)).toBe(false);
  });

  it("gives a filmed clip the camera the skipped clips before it would have left", () => {
    const clips = [
      clip("A", { camera: { point: [1, 2], distance: 18, pitch: 50 } }),
      clip("B", { camera: { unit: "Marine", distance: 12 } }),
      clip("C"),
      clip("D"),
      clip("E", { camera: { yaw: 90 } }),
      clip("F", { camera: { point: [3, 4] } }),
    ].map((each) => ClipSchema.parse(each));
    const cameras = (film: string[]) => filmedClips(clips, film).filmed.map((each) => each.camera);
    // D has nothing skipped before it, so its camera stays as C leaves it.
    expect(cameras(["C", "D"])).toEqual([{ unit: "Marine", distance: 12, pitch: 50 }, undefined]);
    expect(cameras(["F"])).toEqual([{ point: [3, 4], distance: 12, pitch: 50, yaw: 90 }]);
    expect(cameras(["A", "B", "C", "D", "E", "F"])).toEqual(clips.map((each) => each.camera));
  });

  it("is removed when the spec no longer has clips, so no capture films a stale run", async () => {
    const { root, spec } = await setup({ clips: [clip("First")] });
    await build(spec);
    const fields = JSON.parse(await readFile(spec, "utf8"));
    delete fields.clips;
    await writeFile(spec, JSON.stringify(fields));
    expect((await build(spec)).clips).toBe(0);
    expect(existsSync(path.join(root, "output", "Test-clips.SC2Map"))).toBe(false);
    expect(existsSync(path.join(root, "output", "Test-clips.json"))).toBe(false);
  });

  it.each([
    ["a label over 24 characters", clip("A".repeat(25))],
    ["a description of two lines", clip("A", { description: "one\ntwo" })],
    ["markup", clip("A", { description: "<c>" })],
    ["neither run nor button", { label: "A", description: "a", seconds: 1 }],
    ["both run and button", clip("A", { button: "Spawn" })],
    ["no seconds", { label: "A", description: "a", run: "X()" }],
    ["seconds of 0", clip("A", { seconds: 0 })],
    ["a camera on a point and a unit", clip("A", { camera: { point: [1, 2], unit: "Marine" } })],
    ["an unknown field", clip("A", { hotkey: "Q" })],
  ])("refuses a clip with %s", async (_, bad) => {
    const { spec } = await setup({ clips: [bad] });
    await expect(readTestMapSpec(spec)).rejects.toThrow("clips.0");
  });

  it.each([
    ["a button the menu doesn't have", [button("Spawn")], "No Debug Menu button is labelled Nope"],
    ["a label two buttons share", [button("Nope"), button("Nope", { group: "G" })], "2 Debug Menu buttons are labelled Nope"],
  ])("refuses a clip naming %s, writing nothing", async (_, buttons, message) => {
    const { spec, map } = await setup({ buttons, clips: [{ label: "A", description: "a", button: "Nope", seconds: 1 }] });
    await expect(build(spec)).rejects.toThrow(message);
    expect(existsSync(map)).toBe(false);
  });
});

describe("a test map", () => {
  it("is a copy with the menu beside the map's own triggers, the base left as it was", async () => {
    const { spec, base, map } = await setup({ buttons: [button("Spawn"), { label: "Wave", description: "Runs it", trigger: "Send Wave" }] });
    const before = await readFile(path.join(base, "MapScript.galaxy"), "utf8");
    expect(await build(spec)).toEqual({ map, buttons: 2, clips: 0, warnings: [] });
    const script = await readFile(path.join(map, "MapScript.galaxy"), "utf8");
    expect(script).toContain("    InitLibs();\r\n    DebugTest_Init(); // E7720001\r\n");
    expect(script).toContain("    Test_Init();\r\n    DebugMenu_Init();");
    expect(script).toContain("TriggerExecute(gt_SendWave, true, false);");
    expect(script).toContain("gt_SendWave_Init();");
    const triggers = await readFile(path.join(map, "Triggers"), "utf8");
    expect(triggers).toContain('<Item Type="Trigger" Id="00000001"/>');
    expect(triggers).toContain("<InitFunc>DebugTest_Init</InitFunc>");
    expect(await readFile(path.join(base, "MapScript.galaxy"), "utf8")).toBe(before);
  });

  it("replaces the map's triggers when asked, keeping the libraries it loads", async () => {
    const { spec, map } = await setup({ triggers: "replace" });
    await build(spec);
    const script = await readFile(path.join(map, "MapScript.galaxy"), "utf8");
    expect(script).toContain('include "LibTest"');
    expect(script).toContain("libTest_InitLib();");
    expect(script).not.toContain("gt_SendWave");
    expect(script.match(/void InitLibs/g)).toHaveLength(1);
    expect(script.match(/void InitMap/g)).toHaveLength(1);
    expect(await readFile(path.join(map, "Triggers"), "utf8")).not.toContain('Type="Trigger"');
    expect(existsSync(path.join(map, "Base.SC2Data", "TriggerLibs"))).toBe(false);
  });

  it("replaces the triggers of a base never compiled or saved in the Editor, which has no script", async () => {
    const { spec, base, map } = await setup({ triggers: "replace" });
    await rm(path.join(base, "MapScript.galaxy"));
    await build(spec);
    const script = await readFile(path.join(map, "MapScript.galaxy"), "utf8");
    expect(script.match(/void InitMap/g)).toHaveLength(1);
    expect(script).toContain("DebugTest_Init");
  });

  it("refuses to keep the triggers of a base with no script", async () => {
    const { spec, base } = await setup();
    await rm(path.join(base, "MapScript.galaxy"));
    await expect(build(spec)).rejects.toThrow("has no MapScript.galaxy");
  });

  it("goes into a map another script built when there is no base, the same each time", async () => {
    const { root, spec, map } = await setup();
    await build(spec);
    const first = await readFile(path.join(map, "MapScript.galaxy"), "utf8");
    const again = path.join(root, "again.json");
    const { base: _, ...fields } = JSON.parse(await readFile(spec, "utf8"));
    await writeFile(again, JSON.stringify(fields));
    await build(again);
    expect(await readFile(path.join(map, "MapScript.galaxy"), "utf8")).toBe(first);
  });

  describe("whose code the game wouldn't compile", () => {
    /** The base's mod LibTest, as a package holding `script`, and what a test of the base can call of it. */
    const reachOf = async (root: string, script: string) => {
      const mod = path.join(root, "Test.SC2Mod");
      await mkdir(path.join(mod, "Base.SC2Data"), { recursive: true });
      await writeFile(path.join(mod, "Base.SC2Data", "LibTest.galaxy"), script);
      return { libraries: gameTriggerLibraries(), mods: [mod] };
    };

    it.each([
      ["calls a function that doesn't exist", "ActorSend(ActorFromUnit(null), \"x\")", "ActorFromUnit doesn't exist"],
      ["gives a native the wrong number of arguments", "Wait(1.0)", "Wait is given 1 argument but takes 2"],
    ])("is refused when it %s, leaving the last build as it was", async (_, run, message) => {
      const { root, spec, map } = await setup({ clips: [clip("First")] });
      const reach = await reachOf(root, "void libTest_InitLib () {\n}\n");
      await buildTestMap(await readTestMapSpec(spec), { reach });
      const files = [path.join(map, "MapScript.galaxy"), path.join(root, "output", "Test-clips.SC2Map", "MapScript.galaxy")];
      const before = await Promise.all(files.map((file) => readFile(file, "utf8")));
      await writeFile(spec, JSON.stringify({ ...JSON.parse(await readFile(spec, "utf8")), clips: [clip("First", { run })] }));
      await expect(buildTestMap(await readTestMapSpec(spec), { reach })).rejects.toThrow(message);
      expect(await Promise.all(files.map((file) => readFile(file, "utf8")))).toEqual(before);
    });

    it("is refused when the map has a Debug Menu of its own, whose functions the test's defines again", async () => {
      const { root, spec, base, map } = await setup();
      const script = path.join(base, "MapScript.galaxy");
      // A declaration ahead of its definition isn't a second one.
      await writeFile(script, (await readFile(script, "utf8")).replace("void InitLibs", "void DebugMenu_Init ();\r\nvoid DebugMenu_Init () {\r\n}\r\n\r\nvoid gf_Declared ();\r\nvoid gf_Declared () {\r\n}\r\n\r\nvoid InitLibs"));
      const reach = await reachOf(root, "void libTest_InitLib () {\n}\n");
      const building = buildTestMap(await readTestMapSpec(spec), { reach });
      await expect(building).rejects.toThrow(/MapScript\.galaxy defines DebugMenu_Init 2 times \(lines \d+, \d+\): rename the map's or the test's/);
      await expect(building).rejects.not.toThrow("gf_Declared");
      expect(existsSync(map)).toBe(false);
    });

    it("may call what the map and its mods' scripts define", async () => {
      const { root, spec, base } = await setup({ buttons: [button("A", { run: "gf_OfTheMap()" }), button("B", { run: "ModHelper()" })] });
      const script = path.join(base, "MapScript.galaxy");
      await writeFile(script, (await readFile(script, "utf8")).replace("void InitLibs", "void gf_OfTheMap () {\r\n}\r\n\r\nvoid InitLibs"));
      const reach = await reachOf(root, "void ModHelper () {\n}\n");
      expect((await buildTestMap(await readTestMapSpec(spec), { reach })).warnings).toEqual([]);
    });

    it("is only warned of when a mod whose script can't be found could define the name", async () => {
      const { spec } = await setup({ buttons: [button("Missing")] });
      expect((await build(spec)).warnings).toEqual([expect.stringMatching(/Test_Missing was found nowhere.*Unless LibTest/)]);
    });
  });

  it.each([
    ["a map outside an output/ folder", { map: "Test.SC2Map" }, "inside an output/ folder"],
    ["a base that isn't there", { base: "None.SC2Map" }, "No Map Package at base"],
    ["a map inside the base", { map: "Base.SC2Map/output/T.SC2Map" }, "two separate packages"],
    ["a base that is the map's clip copy", { base: "output/Test-clips.SC2Map" }, "the clip copy"],
    ["a map named like a clip copy", { map: "output/Test-clips.SC2Map" }, "ends in -clips"],
    ["a map that isn't there with no base", { base: undefined }, "give base"],
    ["a trigger the map doesn't have", { buttons: [{ label: "A", description: "a", trigger: "Nope" }] }, "no trigger named Nope"],
    ["a trigger with the map's replaced", { triggers: "replace", buttons: [{ label: "A", description: "a", trigger: "Send Wave" }] }, 'when triggers is "replace"'],
    ["a dropdown no button is in", { dropdowns: ["Nope"] }, "No button's group is Nope"],
    ["an init the script doesn't have", { init: "Other" }, "no function void Other ()"],
  ])("refuses %s, writing nothing", async (_, fields, message) => {
    const { spec, map } = await setup(fields);
    await expect(build(spec)).rejects.toThrow(message);
    expect(existsSync(map)).toBe(false);
  });
});
