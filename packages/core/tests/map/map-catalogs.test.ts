// The map catalogs builder (src/map/map-catalogs.ts, ADR-0032): map-local catalog entries, strings
// and hotkeys from named contributors, one writer per entry, written whole or by entry.
import { describe, expect, it } from "vitest";

import { MapCatalogs } from "../../src/map/map-catalogs.js";

const TERRAIN_DATA = "Base.SC2Data/GameData/TerrainData.xml";

describe("map catalogs", () => {
  it("refuses a texture set and the tileset override writing one CTerrain, naming both", () => {
    const catalogs = new MapCatalogs();
    catalogs.addEntries(TERRAIN_DATA, ['    <CTerrain id="BelShirEx2">', '        <Lighting value="BelShirSunset"/>', "    </CTerrain>"], "the tileset's CTerrain override");
    expect(() => catalogs.addEntries(TERRAIN_DATA, ['    <CTerrain id="BelShirEx2">', '        <BlendTextures index="0" value="MarSaraPanels"/>', "    </CTerrain>"], "texture set metal")).toThrow(
      "CTerrain:BelShirEx2 in Base.SC2Data/GameData/TerrainData.xml is written by the tileset's CTerrain override and by texture set metal: an entry has one writer",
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
      "Behavior/Name/Glow in enUS.SC2Data/LocalizedData/GameStrings.txt is set by Mechanic mechanics.0 and by Mechanic mechanics.1: a key has one writer",
    );
    expect(catalogs.strings(strings)).toEqual({ "DocInfo/Name": "Ember Reach", "Behavior/Name/Glow": "Glow" });
    expect(catalogs.strings("enUS.SC2Data/LocalizedData/GameHotkeys.txt")).toEqual({});
  });
});
