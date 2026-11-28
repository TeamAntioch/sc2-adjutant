// The game's enums in its data schema (docs/reference/catalog-schema.md, issue #167): a field whose
// values are names of one of the game's enums is checked against that enum's names, and a name
// outside it is refused where the enum is certain and warned of where it isn't, with the nearest
// names the enum has.
import { afterEach, describe, expect, it } from "vitest";

import { catalogSchema, schemaProblems, schemaWarnings } from "../../src/mods/catalog-schema.js";
import { CatalogSchemaError, compileMod } from "../../src/mods/compile-mod.js";
import type { GenericEntry } from "../../src/mods/generic-entries.js";
import { cleanupMods, declare, hashTree, setup } from "./mod-fixture.js";

afterEach(cleanupMods);

const entries = (...list: unknown[]) => `${JSON.stringify(list, null, 2)}\n`;
const unit = (fields: GenericEntry["fields"]): GenericEntry => ({ catalog: "Unit", class: "CUnit", id: "Gull", fields });
const weapon = (fields: GenericEntry["fields"]): GenericEntry => ({ catalog: "Weapon", class: "CWeaponLegacy", id: "Beak", fields });

describe("the schema's enums", () => {
  it("records each enum a field's kind names, with its names", () => {
    const schema = catalogSchema();
    expect(schema.enums.EUnitFlag).toContain("Unselectable");
    expect(schema.enums.ETargetFilter).toEqual(expect.arrayContaining(["Ground", "Visible", "Self", "Missile"]));
    expect(schema.catalogs.Unit!.fields.FlagArray!.attributes!.index).toBe("enum:EUnitFlag");
    expect(schema.catalogs.Weapon!.fields.TargetFilters!.attributes!.value).toBe("enum:ETargetFilter");
    const kinds: string[] = [];
    const walk = (shape: { attributes?: Record<string, string>; fields?: Record<string, unknown>; text?: string }) => {
      kinds.push(...Object.values(shape.attributes ?? {}), ...(shape.text ? [shape.text] : []));
      for (const nested of Object.values(shape.fields ?? {})) walk(nested as typeof shape);
    };
    for (const catalog of Object.values(schema.catalogs)) for (const shape of Object.values(catalog.fields)) walk(shape);
    const named = kinds.flatMap((kind) => (kind.startsWith("enum:") ? [kind.slice(5)] : kind.startsWith("names:") ? kind.slice(6).split("+") : []));
    expect(named.length).toBeGreaterThan(0);
    expect(named.filter((name) => !schema.enums[name])).toEqual([]);
  });
});

describe("a name of a certain enum", () => {
  it("passes the enum's own names, a list of them, a number and a token", () => {
    expect(schemaProblems(unit({ FlagArray: [{ index: "Unselectable", value: 1 }, { index: "##flag##", value: 1 }, { index: 9, value: 1 }] }))).toEqual([]);
    for (const filters of ["Ground,Visible;Self,Missile", "-;Heroic"]) {
      expect(schemaProblems(weapon({ TargetFilters: filters }))).toEqual([]);
      expect(schemaWarnings(weapon({ TargetFilters: filters }))).toEqual([]);
    }
  });

  it("refuses a name the enum hasn't, naming the nearest it has", () => {
    expect(schemaProblems(unit({ FlagArray: [{ index: "Unselectible", value: 1 }] }))).toEqual([expect.stringMatching(/^CUnit:Gull: FlagArray\[0\]\.index holds "Unselectible", which isn't a name of EUnitFlag \(nearest: Unselectable, /)]);
    expect(schemaProblems(weapon({ TargetFilters: "Ground,Visble;Self" }))).toEqual([expect.stringMatching(/^CWeaponLegacy:Beak: TargetFilters holds "Visble", which isn't a name of ETargetFilter \(nearest: Visible, /)]);
  });

  it("warns of a name that differs from the enum's only in case, and doesn't refuse it", () => {
    const entry = unit({ FlagArray: [{ index: "unselectable", value: 1 }] });
    expect(schemaProblems(entry)).toEqual([]);
    expect(schemaWarnings(entry)).toEqual(['CUnit:Gull: FlagArray[0].index holds "unselectable", which EUnitFlag spells Unselectable: write it as the game\'s data does']);
  });
});

describe("a name of an enum that isn't certain", () => {
  it("warns of a name none of the enums the field could be has, naming the nearest, and doesn't refuse it", () => {
    const entry = unit({ PlaneArray: [{ index: "Grund", value: 1 }] });
    expect(schemaProblems(entry)).toEqual([]);
    expect(schemaWarnings(entry)).toEqual([expect.stringMatching(/^CUnit:Gull: PlaneArray\[0\]\.index holds "Grund", which isn't a name of EHeightMap, EPlane or ETargetFilter \(nearest: Ground, .*\): the game's data writes their names here; if it isn't a typo, the schema's lists may lack it$/)]);
    expect(schemaWarnings(unit({ PlaneArray: [{ index: "Ground", value: 1 }] }))).toEqual([]);
  });
});

describe("compileMod's enum check", () => {
  it("fails a Mod Blueprint's Generic Entry with a misspelt enum name, writing nothing, and warns of an uncertain one", async () => {
    const mod = await setup();
    await declare(
      mod,
      { entries: [{ source: "entries/harbour.json" }] },
      { "entries/harbour.json": entries(unit({ FlagArray: [{ index: "Unselectible", value: 1 }] }), weapon({ TargetFilters: "Ground;Self" })) },
    );
    const before = await hashTree(mod.modDir);

    const error = await compileMod(mod.blueprintPath).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(CatalogSchemaError);
    expect((error as CatalogSchemaError).problems).toEqual([expect.stringMatching(/^entries\/harbour\.json: CUnit:Gull: FlagArray\[0\]\.index holds "Unselectible", which isn't a name of EUnitFlag/)]);
    expect(await hashTree(mod.modDir)).toEqual(before);

    await declare(mod, { entries: [{ source: "entries/harbour.json" }] }, { "entries/harbour.json": entries(unit({ PlaneArray: [{ index: "Grund", value: 1 }] })) });
    const { warnings } = await compileMod(mod.blueprintPath);
    expect(warnings).toContainEqual(expect.stringMatching(/^entries\/harbour\.json: CUnit:Gull: PlaneArray\[0\]\.index holds "Grund"/));
  });
});
