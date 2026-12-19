// Package Part sections (src/map/package-sections.ts, ADR-0032): each section returns operations,
// and the orchestrator checks one writer per file and per strings key, over every section's
// operations, before any is applied.
import { describe, expect, it } from "vitest";

import { combineSections, type PackageOperation } from "../../src/map/package-sections.js";
import { writeStringsFile } from "../../src/triggers/write-trigger-strings.js";

const GAME_STRINGS = "enUS.SC2Data/LocalizedData/GameStrings.txt";

const write = (file: string, content: string, more: Partial<Extract<PackageOperation, { kind: "write" }>> = {}): PackageOperation => ({ kind: "write", file, content, ...more });

describe("the one-writer check over every section's operations", () => {
  it("refuses two sections writing one file, in any case, naming both", () => {
    expect(() =>
      combineSections([
        { name: "triggers", result: { operations: [write("MapScript.galaxy", "void main() {}")] } },
        { name: "declaredContent", result: { operations: [write("mapscript.galaxy", "", { by: "files.0" })] } },
      ]),
    ).toThrow("files.0 writes mapscript.galaxy, which the Mission's compile writes (as MapScript.galaxy): a file has one writer");
    expect(() =>
      combineSections([
        { name: "terrain", result: { operations: [write("t3Water", "a")] } },
        { name: "pathing", result: { operations: [{ kind: "write-cells", file: "t3Water", content: "b", entries: [] }] } },
      ]),
    ).toThrow("The Mission's compile writes t3Water in both its terrain and pathing sections: a file has one writer");
  });

  it("merges two sections' strings in one file by key, as the first spells it, and refuses a key written differently", () => {
    const { operations } = combineSections([
      { name: "missionData", result: { operations: [write(GAME_STRINGS, writeStringsFile({ "DocInfo/Name": "Ember Reach" }), { as: "strings" })] } },
      { name: "declaredContent", result: { operations: [write(GAME_STRINGS.toLowerCase(), writeStringsFile({ "DocInfo/Name": "Ember Reach", "Unit/Name/Gull": "Gull" }), { as: "strings", by: `strings["x"]` })] } },
    ]);
    expect(operations).toEqual([write(GAME_STRINGS, writeStringsFile({ "DocInfo/Name": "Ember Reach", "Unit/Name/Gull": "Gull" }), { as: "strings" })]);

    expect(() =>
      combineSections([
        { name: "missionData", result: { operations: [write(GAME_STRINGS, writeStringsFile({ "DocInfo/Name": "Ember Reach" }), { as: "strings" })] } },
        { name: "declaredContent", result: { operations: [write(GAME_STRINGS, writeStringsFile({ "DocInfo/Name": "Gull Bay" }), { as: "strings", by: "files.0", keyBy: new Map([["DocInfo/Name", `strings["${GAME_STRINGS}"]`]]) })] } },
      ]),
    ).toThrow(`DocInfo/Name in ${GAME_STRINGS} is written twice, differently: by the Mission's compile and by strings["${GAME_STRINGS}"]; leave it to one of them`);
  });

  it("refuses strings in a file another section writes whole", () => {
    expect(() =>
      combineSections([
        { name: "triggers", result: { operations: [write("Triggers", "<TriggerData/>")] } },
        { name: "declaredContent", result: { operations: [write("Triggers", "A=B\r\n", { as: "strings", by: `strings["Triggers"]` })] } },
      ]),
    ).toThrow(`strings["Triggers"] give strings in Triggers, which the Mission's compile writes whole: leave it to one of them`);
  });

  it("refuses a write to a file the package keeps, which no section produces", () => {
    expect(() =>
      combineSections([{ name: "terrain", result: { operations: [{ kind: "keep", files: ["t3HeightMap"] }, write("t3HeightMap", "x")] } }]),
    ).toThrow("The terrain section writes t3HeightMap, which the package keeps: a section writes nothing the ownership plan keeps");
  });

  it("gives the Equivalence Check every section's converted parts, a strings key as the merged file spells it", () => {
    const { converts } = combineSections([
      { name: "missionData", result: { operations: [write(GAME_STRINGS, writeStringsFile({ "DocInfo/Name": "Ember Reach" }), { as: "strings" })] } },
      { name: "triggers", result: { operations: [], converts: ["trigger:0A1B2C3D"] } },
      { name: "declaredContent", result: { operations: [write(GAME_STRINGS.toLowerCase(), writeStringsFile({ "Unit/Name/Gull": "Gull" }), { as: "strings" })], converts: [`string:${GAME_STRINGS.toLowerCase()}:Unit/Name/Gull`] } },
    ]);
    expect([...converts].sort()).toEqual([`string:${GAME_STRINGS}:Unit/Name/Gull`, `string:${GAME_STRINGS.toLowerCase()}:Unit/Name/Gull`, "trigger:0A1B2C3D"]);
  });
});
