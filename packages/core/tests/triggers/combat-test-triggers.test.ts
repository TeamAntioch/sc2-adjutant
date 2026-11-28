// A combat test copy's triggers (#166, ADR-0029): GUI triggers from core's catalog, written as XML
// and Galaxy by the compile's own writers.
import { describe, expect, it } from "vitest";

import { COMBAT_BANK, combatTestTriggers, type PlacedCombat } from "../../src/triggers/combat-test-triggers.js";
import { writeMapScript } from "../../src/triggers/write-map-script.js";
import { writeTriggersXml } from "../../src/triggers/write-triggers-xml.js";

const combat = (id: string, repeats = 2): PlacedCombat => ({
  id,
  repeats,
  seconds: 45,
  a: { player: 1, at: { x: 40, y: 40 }, units: [{ type: "Marine", count: 8 }, { type: "Medivac", count: 1 }] },
  b: { player: 2, at: { x: 60, y: 40 }, units: [{ type: "Zealot", count: 4 }] },
});

describe("combat test triggers", () => {
  const doc = combatTestTriggers([combat("marines-zealots"), combat("second", 1)], 123456);
  const script = writeMapScript({ mapName: "Combat Test", triggers: doc });

  it("writes the whole script as the template engine does", () => {
    expect(script).toMatchSnapshot();
  });

  it("runs on map init, clears the map, and opens the results bank", () => {
    expect(script).toContain("TriggerAddEventMapInit(gt_CombatTests);");
    expect(script).toContain(`BankLoad("${COMBAT_BANK}", 1);`);
    expect(script).toContain("UnitRemove(");
  });

  it("spawns each side facing the other and orders each to attack-move to the other's place", () => {
    expect(script).toContain('UnitCreate(8, "Marine", 0, 1, Point(40.0, 40.0), 0.0);');
    expect(script).toContain('UnitCreate(4, "Zealot", 0, 2, Point(60.0, 40.0), 180.0);');
    expect(script).toContain('UnitGroupIssueOrder(gv_combatSideA, OrderTargetingPoint(AbilityCommand("attack", 0), Point(60.0, 40.0)), c_orderQueueReplace);');
  });

  it("fights until a side is gone or the time is up", () => {
    expect(script).toContain("while ((UnitGroupCount(gv_combatSideA, c_unitCountAlive) >= 1) && (UnitGroupCount(gv_combatSideB, c_unitCountAlive) >= 1) && (GameGetMissionTime() <= (gv_combatStarted + 45.0))) {");
  });

  it("saves each repeat's survivors and time, and how many are done, under the combat's section", () => {
    for (const key of ["run", "done", "a1", "b1", "t1", "a2", "b2", "t2"]) expect(script).toContain(`"marines-zealots", "${key}"`);
    expect(script).toContain('BankValueSetFromInt(BankLastCreated(), "marines-zealots", "run", 123456);');
    expect(script).not.toContain('"second", "a2"');
    expect(script.match(/BankSave\(BankLastCreated\(\)\);/g)).toHaveLength(2 + 3);
  });

  it("names a fight's trigger by its place, so two ids that read alike stay apart", () => {
    const names = combatTestTriggers([combat("a-b"), combat("a_b")], 1).triggers.map((trigger) => trigger.name);
    expect(names).toEqual(["Combat Tests", "Combat Test 1 a-b", "Combat Test 2 a_b"]);
  });

  it("writes Triggers XML for every element", () => {
    const xml = writeTriggersXml(doc);
    for (const trigger of doc.triggers) expect(xml).toContain(`<Element Type="Trigger" Id="${trigger.id}">`);
    for (const variable of doc.variables) expect(xml).toContain(`<Element Type="Variable" Id="${variable.id}">`);
  });

  it("refuses a token Galaxy's int can't hold, and no combats", () => {
    expect(() => combatTestTriggers([combat("x")], 2 ** 31)).toThrow("positive 32-bit integer");
    expect(() => combatTestTriggers([], 1)).toThrow("at least one combat");
  });
});
