// A combat test copy's triggers (#166, ADR-0029): GUI triggers from core's catalog, written as XML
// and Galaxy by the compile's own writers.
import { describe, expect, it } from "vitest";

import { COMBAT_BANK, combatTestTriggers, type PlacedCombat } from "../../src/triggers/combat-test-triggers.js";
import { writeMapScript } from "../../src/triggers/write-map-script.js";
import { writeTriggersXml } from "../../src/triggers/lower-trigger-document.js";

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

  // Every live unit a player owns: what a fight makes (broodlings, interceptors, an Archon) counts for its side.
  const owned = (player: number) => `UnitGroupCount(UnitGroup(null, ${player}, RegionEntireMap(), UnitFilter(0, 0, 0, (1 << (c_targetFilterDead - 32))), 0), c_unitCountAlive)`;

  it("fights until a side's player has no unit alive or the time is up", () => {
    expect(script).toContain(`while ((${owned(1)} >= 1) && (${owned(2)} >= 1) && (GameGetMissionTime() <= (gv_combatStarted + 45.0))) {`);
  });

  it("saves each repeat's spawned units, survivors and time, and how many are done, under the combat's section", () => {
    for (const key of ["run", "done", "sa1", "sb1", "a1", "b1", "t1", "sa2", "sb2", "a2", "b2", "t2"]) expect(script).toContain(`"marines-zealots", "${key}"`);
    expect(script).toContain(`gv_combatSpawnedA = ${owned(1)};`);
    expect(script).toContain(`BankValueSetFromInt(BankLastCreated(), "marines-zealots", "a1", ${owned(1)});`);
    expect(script).not.toContain('"second", "a2"');
    // Once before the first fight, then after each of the 3.
    expect(script.match(/BankSave\(BankLastCreated\(\)\);/g)).toHaveLength(1 + 3);
  });

  it("marks every combat this copy's and unfought, and saves the bank, before the first fight", () => {
    const first = script.indexOf("TriggerExecute(");
    const reset = [
      'BankValueSetFromInt(BankLastCreated(), "marines-zealots", "run", 123456);',
      'BankValueSetFromInt(BankLastCreated(), "marines-zealots", "done", 0);',
      'BankValueSetFromInt(BankLastCreated(), "second", "run", 123456);',
      'BankValueSetFromInt(BankLastCreated(), "second", "done", 0);',
      "BankSave(BankLastCreated());",
    ].join("\r\n    ");
    expect(script.indexOf(reset)).toBeGreaterThan(0);
    expect(script.indexOf(reset)).toBeLessThan(first);
    expect(script.match(/"run", 123456/g)).toHaveLength(2);
  });

  it("removes every unit either player owns between repeats", () => {
    expect(script).toContain("UnitGroup(null, 1, RegionEntireMap(), UnitFilter(0, 0, 0, (1 << (c_targetFilterDead - 32))), 0);\r\n");
    expect(script).not.toContain("_g = gv_combatSide");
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
