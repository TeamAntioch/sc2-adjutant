// How the schema's builder reads the game's enums and tells a field's from the names written in it
// (src/mods/catalog-enums.ts, docs/reference/catalog-schema.md). The headers and strings are synthetic.
import { describe, expect, it } from "vitest";

import { addEditorEnums, addHeaderEnums, enumKind, enumNames, type GameEnums } from "../../src/mods/catalog-enums.js";

const HEADER = [
  "//GENERATED CODE====",
  "//  Effect.galaxy generated from Effect.xml using GalaxyHeader.xtc",
  "",
  "//  EClassIdCBoat",
  'const string c_classIdCBoatName = "CBoat";',
  "",
  "//  EBoatFlag",
  "const int c_boatFlagAfloat = 0;",
  'const string c_boatFlagAfloatName = "Afloat";',
  'const string c_boatFlagMooredName = "Moored";',
  'const string c_boatFlagSunkName = "Sunk";',
  "",
  "//  EBoatEmpty",
  "const int c_boatEmptyOne = 0;",
].join("\r\n");

const enumsOf = (...list: [string, boolean, string[]][]): GameEnums => new Map(list.map(([name, header, names]) => [name, { names: new Set(names), header }]));
const plain = (enums: GameEnums) => Object.fromEntries([...enums].map(([name, { names, header }]) => [name, { header, names: [...names] }]));

describe("addHeaderEnums", () => {
  it("reads each enum section's names, and not the banner, the classes or a section with no names", () => {
    const enums: GameEnums = new Map();
    addHeaderEnums(HEADER, enums);
    expect(plain(enums)).toEqual({ EBoatFlag: { header: true, names: ["Afloat", "Moored", "Sunk"] } });
  });
});

describe("addEditorEnums", () => {
  it("gives each name to the longest enum it starts with, adds to a header's list, and returns the enums whose names' prefix it can't tell", () => {
    const enums: GameEnums = new Map();
    addHeaderEnums(HEADER, enums);
    const unnamed = addEditorEnums(
      [
        "EDSTR_ENUMNAME_EBoatFlag=Boat Flag",
        "EDSTR_ENUMNAME_EBoat=Boat",
        "EDSTR_ENUMNAME_EBoatMagazineFlag=Magazine Flag",
        "EDSTR_ENUMVAL_e_boatFlagUnknown=Unknown",
        "EDSTR_ENUMVAL_e_boatRowing=Rowing",
        "EDSTR_ENUMVAL_e_shipMagFlagFull=Full",
      ].join("\r\n"),
      enums,
    );
    expect(plain(enums)).toEqual({ EBoatFlag: { header: true, names: ["Afloat", "Moored", "Sunk", "Unknown"] }, EBoat: { header: false, names: ["Rowing"] } });
    expect(unnamed).toEqual(["EBoatMagazineFlag"]);
  });
});

describe("enumNames", () => {
  it("splits a list at , and ;, trims spaces, and leaves out - and empty parts", () => {
    expect(enumNames(" Ground , Visible ;-; Self")).toEqual(["Ground", "Visible", "Self"]);
  });
});

describe("enumKind", () => {
  const enums = enumsOf(["EFlag", true, ["A", "B", "C", "D", "01", "02"]], ["EShown", false, ["P", "Q", "R"]], ["EOne", true, ["X", "Y", "Z"]], ["EOther", true, ["X", "Y", "Z", "W"]]);

  it("is sure of the one enum holding three names or more, when the headers list it", () => {
    expect(enumKind(["A", "B", "C"], enums)).toEqual({ kind: "enum:EFlag", enums: ["EFlag"] });
  });

  it("isn't sure by two names, by an enum only the Editor lists, or when two enums hold them", () => {
    expect(enumKind(["A", "B"], enums)?.kind).toBe("names:EFlag");
    expect(enumKind(["A", "B", "01"], enums)?.kind).toBe("names:EFlag");
    expect(enumKind(["P", "Q", "R"], enums)?.kind).toBe("names:EShown");
    expect(enumKind(["X", "Y", "Z"], enums)?.kind).toBe("names:EOne+EOther");
  });

  it("is none when a name is in no enum, one name is written, or only numbers are", () => {
    expect(enumKind(["A", "B", "C", "Harbour"], enums)).toBeUndefined();
    expect(enumKind(["A"], enums)).toBeUndefined();
    expect(enumKind(["01", "02"], enums)).toBeUndefined();
  });
});
