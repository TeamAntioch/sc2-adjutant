// The map catalogs builder (src/map/map-catalogs.ts, ADR-0032): map-local catalog entries, strings
// and hotkeys from named contributors, one writer per entry, written whole or by entry.
import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

import { MissionBlueprintSchema } from "../../src/domain/mission-blueprint.js";
import { addCoreCosmetic, MapCatalogs } from "../../src/map/map-catalogs.js";

const raw = JSON.parse(await readFile(new URL("../fixtures/terrain-test/blueprint.json", import.meta.url), "utf8")) as Record<string, unknown>;

const TERRAIN_DATA = "Base.SC2Data/GameData/TerrainData.xml";

describe("map catalogs", () => {
  it("refuses a texture set and the tileset override writing one CTerrain, naming both", () => {
    // terrain-test is BelShirEx2: its lighting makes core override the tileset's CTerrain.
    const blueprint = MissionBlueprintSchema.parse({ ...raw, lighting: "BelShirSunset" });
    const catalogs = new MapCatalogs();
    addCoreCosmetic(catalogs, blueprint);
    // A texture set's override, as textureSetTerrainEntries writes one, for a set named after the same tileset.
    const textureSet = ['    <CTerrain id="BelShirEx2">', '        <BlendTextures index="0" value="MarSaraPanels"/>', "    </CTerrain>"];
    expect(() => catalogs.addEntries(TERRAIN_DATA, textureSet, "the Blueprint's texture sets")).toThrow(
      "CTerrain:BelShirEx2 in Base.SC2Data/GameData/TerrainData.xml is written by the tileset's CTerrain override and by the Blueprint's texture sets: an entry has one writer",
    );
  });

  it("names one contributor once when it writes an entry twice", () => {
    const catalogs = new MapCatalogs();
    expect(() => catalogs.addEntries("Base.SC2Data/GameData/SoundData.xml", ['    <CSound id="Bark01"/>', '    <CSound id="Bark01" Line="1"/>'], "the converted conversation")).toThrow(
      "CSound:Bark01 in Base.SC2Data/GameData/SoundData.xml is written twice by the converted conversation: an entry has one writer, once",
    );
  });

  it("writes a file whole, its contributors' entries in the order given, in CRLF lines as the Editor writes them", () => {
    const catalogs = new MapCatalogs();
    catalogs.addEntries("Base.SC2Data/GameData/ActorData.xml", ['    <CActorDoodad id="Arch">', '        <Model value="Arch"/>', "    </CActorDoodad>"], "core");
    catalogs.addEntries("Base.SC2Data/GameData/actordata.xml", '  <CActorModel id="Glow"/>\n', "Mechanic mechanics.0");
    expect(catalogs.files("whole")).toEqual([
      {
        path: "Base.SC2Data/GameData/ActorData.xml",
        kind: "file",
        content: ['<?xml version="1.0" encoding="utf-8"?>', "<Catalog>", '    <CActorDoodad id="Arch">', '        <Model value="Arch"/>', "    </CActorDoodad>", '  <CActorModel id="Glow"/>', "</Catalog>", ""].join("\r\n"),
      },
    ]);
  });

  it("writes each file by entry beside the package's own, and a file in a folder of GameData by entry always", () => {
    const catalogs = new MapCatalogs();
    catalogs.addEntries("Base.SC2Data/GameData/ModelData.xml", ['<CModel id="Arch">', '    <Model value="Arch.m3"/>', "</CModel>"], "the Blueprint's doodad Arch");
    catalogs.addEntries("Base.SC2Data/GameData/Units/Gull.xml", ['<CUnit id="Gull"/>'], "gameData.0");
    catalogs.addEntries(TERRAIN_DATA, [], "the texture sets");
    const catalog = (...lines: string[]) => ['<?xml version="1.0" encoding="utf-8"?>', "<Catalog>", ...lines, "</Catalog>", ""].join("\n");
    expect(catalogs.files("by-entry")).toEqual([
      { path: "Base.SC2Data/GameData/ModelData.xml", kind: "catalog", content: catalog('<CModel id="Arch">', '    <Model value="Arch.m3"/>', "</CModel>") },
      { path: "Base.SC2Data/GameData/Units/Gull.xml", kind: "catalog", content: catalog('<CUnit id="Gull"/>') },
      { path: TERRAIN_DATA, kind: "catalog", content: catalog() },
    ]);
    expect(catalogs.files("whole").map(({ path, kind }) => `${path} ${kind}`)).toEqual([
      "Base.SC2Data/GameData/ModelData.xml file",
      "Base.SC2Data/GameData/Units/Gull.xml catalog",
      `${TERRAIN_DATA} file`,
    ]);
  });

  it("refuses two contributors setting one string, naming both, and gives each strings file's keys in the order given", () => {
    const catalogs = new MapCatalogs();
    const strings = "enUS.SC2Data/LocalizedData/GameStrings.txt";
    catalogs.addStrings(strings, { "DocInfo/Name": "Ember Reach" }, "core");
    catalogs.addStrings(strings, { "Behavior/Name/Glow": "Glow" }, "Mechanic mechanics.0");
    expect(() => catalogs.addStrings(strings, { "Behavior/Name/Glow": "Glow" }, "Mechanic mechanics.1")).toThrow(
      "Behavior/Name/Glow in enUS.SC2Data/LocalizedData/GameStrings.txt is set by Mechanic mechanics.0 and by Mechanic mechanics.1: a key has one writer, so give one of them another key",
    );
    expect(catalogs.strings(strings)).toEqual({ "DocInfo/Name": "Ember Reach", "Behavior/Name/Glow": "Glow" });
    expect(catalogs.strings("enUS.SC2Data/LocalizedData/GameHotkeys.txt")).toEqual({});
  });

  it("takes over another builder's entries and strings, an empty file too, its contributors still named", () => {
    const section = new MapCatalogs();
    section.addEntries(TERRAIN_DATA, [], "the Blueprint's texture sets");
    section.addEntries("Base.SC2Data/GameData/ActorData.xml", ['<CActorDoodad id="Arch"/>'], "the Blueprint's doodad Arch");
    section.addStrings("enUS.SC2Data/LocalizedData/GameStrings.txt", { "DocInfo/Name": "Ember Reach" }, "the Mission's name and triggers");
    const catalogs = new MapCatalogs();
    catalogs.addEntries("Base.SC2Data/GameData/actordata.xml", ['<CActorModel id="Glow"/>'], "the Blueprint's Composites");

    catalogs.add(section);

    expect(catalogs.files("by-entry").map(({ path, content }) => [path, content.split("\n").length])).toEqual([
      ["Base.SC2Data/GameData/actordata.xml", 6],
      [TERRAIN_DATA, 4],
    ]);
    expect(catalogs.strings("enUS.SC2Data/LocalizedData/GameStrings.txt")).toEqual({ "DocInfo/Name": "Ember Reach" });
    expect(() => catalogs.add(section)).toThrow("CActorDoodad:Arch in Base.SC2Data/GameData/actordata.xml is written by the Blueprint's doodad Arch and by the Blueprint's doodad Arch");
  });
});
