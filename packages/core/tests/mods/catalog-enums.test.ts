// The game's enums in its data schema (docs/reference/catalog-schema.md, issue #167): a field whose
// values are names of one of the game's enums is checked against that enum's names, and a name
// outside it is refused where the enum is certain and warned of where it isn't, with the nearest
// names the enum has.
import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import { ModBlueprintSchema } from "../../src/domain/mod-blueprint.js";
import { catalogEntries } from "../../src/map/catalog-entries.js";
import { type CatalogSchema, catalogSchema, schemaCheck, schemaProblems, schemaWarnings } from "../../src/mods/catalog-schema.js";
import { CatalogSchemaError, compileMod } from "../../src/mods/compile-mod.js";
import { characterEntry } from "../../src/mods/characters.js";
import { convertEntries } from "../../src/mods/convert-entries.js";
import { type GenericEntry, genericEntry } from "../../src/mods/generic-entries.js";
import { catalog, cleanupMods, declare, hashTree, setup } from "./mod-fixture.js";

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
    for (const filters of ["Ground,Visible;Self,Missile", "-;Heroic", " Visible ; Dead , Hidden "]) {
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

describe("a doubtful name of a certain enum", () => {
  const actor = (fields: GenericEntry["fields"]): GenericEntry => ({ catalog: "Actor", class: "CActorUnit", id: "Gull", fields });

  it("warns of names with spaces between, when each is one of the enum's, and refuses them when one isn't", () => {
    expect(catalogSchema().catalogs.Actor!.fields.GlossaryAnim!.attributes!.value).toBe("enum:EAnimProp");
    expect(schemaCheck(actor({ GlossaryAnim: "Stand 00" }))).toEqual({ problems: [], warnings: [expect.stringMatching(/GlossaryAnim holds "Stand 00", names of EAnimProp with spaces between: elsewhere the game's data writes Stand,00$/)] });
    expect(schemaCheck(actor({ GlossaryAnim: "Stand,Work" }))).toEqual({ problems: [], warnings: [] });
    expect(schemaProblems(actor({ GlossaryAnim: "Stand Wrok" }))).toEqual([expect.stringContaining('"Stand Wrok", which isn\'t a name of EAnimProp')]);
  });

  it("warns of a name the Warcraft III co-op mods write in the enum's fields, though the enum lacks it", () => {
    expect(schemaCheck(weapon({ TargetFilters: "Ground,ward;Self" }))).toEqual({ problems: [], warnings: [expect.stringMatching(/TargetFilters holds "ward", which isn't a name of ETargetFilter \(nearest: .*\): only the Warcraft III co-op mods write it$/)] });
  });

  it("checks a field's text", () => {
    const schema: CatalogSchema = {
      build: "",
      catalogs: { Boat: { file: "BoatData.xml", classes: ["CBoat"], fields: { Mood: { text: "enum:EMood" } } } },
      classes: { CBoat: { catalog: "Boat", fields: ["Mood"] } },
      enums: { EMood: ["Calm", "Rough"] },
      coopNames: {},
    };
    const boat = (text: string): GenericEntry => ({ catalog: "Boat", class: "CBoat", id: "Barge", fields: { Mood: { $text: text } } });
    expect(schemaProblems(boat("Calm"), schema)).toEqual([]);
    expect(schemaProblems(boat("Clam"), schema)).toEqual([expect.stringContaining('Mood holds "Clam", which isn\'t a name of EMood (nearest: Calm')]);
  });
});

describe("the repo's own data", () => {
  const roots = ["../../examples/", "../fixtures/"].map((folder) => fileURLToPath(new URL(folder, import.meta.url)));
  const files = async (wanted: RegExp) => (await Promise.all(roots.map(async (root) => (await readdir(root, { recursive: true })).filter((file) => !file.includes("node_modules") && wanted.test(file)).map((file) => path.join(root, file))))).flat();

  it("has no entry or character the enum check refuses or warns of", async () => {
    const schema = catalogSchema();
    const checked: GenericEntry[] = [];
    for (const file of await files(/GameData[\\/].*\.xml$/)) {
      for (const entry of catalogEntries(await readFile(file, "utf8"))) {
        const generic = genericEntry(entry.text, schema.classes[entry.className]!.catalog);
        if (!("refused" in generic)) checked.push(generic);
      }
    }
    for (const file of await files(/mods[\\/][^\\/]+[\\/]blueprint\.json$/)) {
      const blueprint = ModBlueprintSchema.safeParse(JSON.parse(await readFile(file, "utf8")));
      if (blueprint.success) checked.push(...blueprint.data.characters.map(characterEntry));
    }
    expect(checked.length).toBeGreaterThan(0);
    expect(checked.map((entry) => schemaCheck(entry)).filter(({ problems, warnings }) => problems.length + warnings.length > 0)).toEqual([]);
  });
});

describe("convertEntries' enum check", () => {
  it("leaves a Kept entry with a name its enum hasn't Kept, saying why, and converts one it only doubts", async () => {
    const mod = await setup();
    const file = "Base.SC2Data/GameData/WeaponData.xml";
    await writeFile(path.join(mod.modPackage, ...file.split("/")), catalog(`<CWeaponLegacy id="Beak"><TargetFilters value="Visble;Self"/></CWeaponLegacy>`, `<CWeaponLegacy id="Claw"><TargetFilters value="visible;Self"/></CWeaponLegacy>`));
    const converted = await convertEntries(mod.blueprintPath, { file });
    expect(converted.converted).toEqual(["CWeaponLegacy:Claw"]);
    expect(converted.refused).toEqual([{ key: "CWeaponLegacy:Beak", reason: expect.stringContaining('TargetFilters holds "Visble", which isn\'t a name of ETargetFilter') }]);
  });
});

describe("a name of an enum that isn't certain", () => {
  it("warns of a name none of the enums the field could be has, naming the nearest, and doesn't refuse it", () => {
    const entry = unit({ PlaneArray: [{ index: "Grund", value: 1 }] });
    expect(schemaProblems(entry)).toEqual([]);
    expect(schemaWarnings(entry)).toEqual([expect.stringMatching(/^CUnit:Gull: PlaneArray\[0\]\.index holds "Grund", which isn't a name of EHeightMap, EPlane or ETargetFilter \(nearest: Ground, .*\): the game's data writes their names here; if it isn't a typo, the field may take a name the schema lacks$/)]);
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
