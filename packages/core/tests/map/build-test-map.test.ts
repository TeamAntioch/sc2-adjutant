// Test maps with a Debug Menu: the spec's checks, the menu's Galaxy and layout, and the copy. How
// the panel looks and its tooltips need the game.
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { buildTestMap, readTestMapSpec } from "../../src/map/build-test-map.js";
import { debugMenuScript, DebugMenuSchema, menuColumns, orderedButtons } from "../../src/triggers/debug-menu.js";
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
    ["an init the script doesn't have", { init: "Other" }, "no function void Other ()"],
  ])("refuses %s, writing nothing", async (_, fields, message) => {
    const { spec, map } = await setup(fields);
    await expect(build(spec)).rejects.toThrow(message);
    expect(existsSync(map)).toBe(false);
  });
});
