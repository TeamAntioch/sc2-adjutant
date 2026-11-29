// Test maps with a Debug Menu: the spec's checks, the menu's Galaxy and layout, and the copy. How
// the panel looks and its tooltips need the game.
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { buildTestMap, readTestMapSpec } from "../../src/map/build-test-map.js";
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

describe("a test map", () => {
  it("is a copy with the menu beside the map's own triggers, the base left as it was", async () => {
    const { spec, base, map } = await setup({ buttons: [button("Spawn"), { label: "Wave", description: "Runs it", trigger: "Send Wave" }] });
    const before = await readFile(path.join(base, "MapScript.galaxy"), "utf8");
    expect(await build(spec)).toEqual({ map, buttons: 2, warnings: [] });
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

  it("warns of a call nothing defines", async () => {
    const { spec } = await setup({ buttons: [button("Missing")] });
    expect((await build(spec)).warnings).toEqual([expect.stringContaining("Test_Missing is defined neither")]);
  });

  it.each([
    ["a map outside an output/ folder", { map: "Test.SC2Map" }, "inside an output/ folder"],
    ["a base that isn't there", { base: "None.SC2Map" }, "No Map Package at base"],
    ["a map inside the base", { map: "Base.SC2Map/output/T.SC2Map" }, "two separate packages"],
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
