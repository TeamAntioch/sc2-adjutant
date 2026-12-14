// A Map Package's map-local catalogs, strings and hotkeys, built by entry from named contributors
// (ADR-0032): core's cosmetic data, each Mechanic, the Blueprint's doodads, its texture sets, its
// Declared Content and the Screenplay's conversation. Each catalog entry is keyed by its file, class
// and id (`CTerrain:BelShirEx2`) and each string by its file and key; one contributor writes each,
// so two writing one are refused, naming both. No contributor takes precedence.

import { blueprintCatalog } from "../catalog/catalog-layer.js";
import { getTilesetTextures, missionTextures } from "../catalog/tileset-textures.js";
import { GAME_DATA_DIR } from "../domain/declared-content.js";
import type { GroundBlueprint } from "../domain/ground-blueprint.js";
import type { MissionBlueprint } from "../domain/mission-blueprint.js";
import { buildMechanicGameData, type MechanicGameDataMade } from "../triggers/build-mission-triggers.js";
import { catalogEntries } from "./catalog-entries.js";
import { lightRegionOverride } from "./light-regions.js";
import type { OwnershipPlan } from "./ownership-plan.js";
import { compositeActorLines, compositeActors } from "./write-composite-actors.js";
import { lightDataXml, mapLights } from "./write-lights.js";
import { skyTerrainFields } from "./write-sky.js";
import { waterDataXml } from "./write-water.js";

export const GAME_STRINGS = "enUS.SC2Data/LocalizedData/GameStrings.txt";
export const GAME_HOTKEYS = "enUS.SC2Data/LocalizedData/GameHotkeys.txt";

/** One catalog entry, as its contributor wrote it, with its contributor. */
type Entry = { readonly key: string; readonly text: string; readonly by: string };

/** A strings file's value for one key, with its contributor. */
type StringValue = { readonly value: string; readonly by: string };

/** How the builder's catalog files are written: whole, or merged by entry beside the package's Kept ones. */
export type CatalogsMode = "whole" | "by-entry";

export class MapCatalogs {
  /** Each catalog file's entries, in the order they were added, by its path in the package as first spelled. */
  private readonly catalogs = new Map<string, Entry[]>();
  /** Each strings file's keys, in the order they were added, with who set each. */
  private readonly stringFiles = new Map<string, Map<string, StringValue>>();

  /** The file as it was first spelled: the game reads its files in any case. */
  private spelled(file: string, files: Iterable<string>): string {
    return [...files].find((other) => other.toLowerCase() === file.toLowerCase()) ?? file;
  }

  /**
   * Adds `by`'s entries to the catalog file `file` (its path in the package): `xml`, a catalog's
   * lines or the entries' text, each top-level element an entry. One another contributor wrote is refused.
   */
  addEntries(file: string, xml: string | readonly string[], by: string): void {
    const text = typeof xml === "string" ? xml : xml.join("\r\n");
    this.addCatalog(file, `<Catalog>\r\n${text}\r\n</Catalog>`, by);
  }

  /** Adds the entries of `document`, a whole catalog file `by` wrote, to the catalog file `file`, as addEntries does. */
  addCatalog(file: string, document: string, by: string): void {
    const at = this.spelled(file, this.catalogs.keys());
    const entries = this.catalogs.get(at) ?? [];
    this.catalogs.set(at, entries);
    for (const entry of catalogEntries(document)) {
      const other = entries.find(({ key }) => key === entry.key);
      if (other?.by === by) throw new Error(`${entry.key} in ${at} is written twice by ${by}: an entry has one writer, once`);
      if (other) throw new Error(`${entry.key} in ${at} is written by ${other.by} and by ${by}: an entry has one writer, so give one of them another id`);
      entries.push({ key: entry.key, text: entry.text, by });
    }
  }

  /** Adds `by`'s strings to the strings file `file` (GameStrings.txt, GameHotkeys.txt) by key: a key another contributor set is refused. */
  addStrings(file: string, strings: Readonly<Record<string, string>>, by: string): void {
    const at = this.spelled(file, this.stringFiles.keys());
    const keys = this.stringFiles.get(at) ?? new Map<string, StringValue>();
    this.stringFiles.set(at, keys);
    for (const [key, value] of Object.entries(strings)) {
      const other = keys.get(key);
      if (other) throw new Error(`${key} in ${at} is set by ${other.by} and by ${by}: a key has one writer, so give one of them another key`);
      keys.set(key, { value, by });
    }
  }

  /**
   * Adds every entry and string `other` holds, each by its own contributor, as addEntries and
   * addStrings add them: a section's contributions handed over to the map's catalogs (ADR-0032).
   * A file `other` has with no entries is added empty too.
   */
  add(other: MapCatalogs): void {
    for (const [file, entries] of other.catalogs) {
      const at = this.spelled(file, this.catalogs.keys());
      if (!this.catalogs.has(at)) this.catalogs.set(at, []);
      for (const { text, by } of entries) this.addEntries(at, text, by);
    }
    for (const [file, keys] of other.stringFiles) {
      const at = this.spelled(file, this.stringFiles.keys());
      if (!this.stringFiles.has(at)) this.stringFiles.set(at, new Map());
      for (const [key, { value, by }] of keys) this.addStrings(at, { [key]: value }, by);
    }
  }

  /** The strings file `file`'s keys and values, in the order they were added: none when no contributor sets any. */
  strings(file: string): Record<string, string> {
    const keys = this.stringFiles.get(this.spelled(file, this.stringFiles.keys()));
    return Object.fromEntries([...(keys ?? [])].map(([key, { value }]) => [key, value]));
  }

  /**
   * The catalog files, each with every entry its contributors gave (a file added with none is
   * written empty), as the ownership plan has them written (catalogsMode): `whole` when the compile
   * owns the Mission's data, in CRLF lines as the Editor writes them, or `by-entry`, merged into the
   * package's own beside its Kept entries (PackageOutput's "catalog"). A file in a folder of
   * GameData, which only the includes list loads, is merged by entry either way, as a mod's is.
   */
  files(mode: CatalogsMode): MapCatalogFile[] {
    return [...this.catalogs].map(([path, entries]) => {
      const whole = mode === "whole" && path.startsWith(GAME_DATA_DIR) && !path.slice(GAME_DATA_DIR.length).includes("/");
      const eol = whole ? "\r\n" : "\n";
      const lines = ['<?xml version="1.0" encoding="utf-8"?>', "<Catalog>", ...entries.map(({ text }) => text.replace(/\r?\n/g, eol)), "</Catalog>", ""];
      return { path, kind: whole ? "file" : "catalog", content: lines.join(eol) };
    });
  }
}

/** How the ownership plan has the map's catalogs written: whole when the compile owns the Mission's data, else by entry beside the Kept ones. */
export const catalogsMode = (plan: Pick<OwnershipPlan, "owner">): CatalogsMode => (plan.owner("missionData") === "compile" ? "whole" : "by-entry");

/** A catalog file the builder gives, for PackageOutput.write: its path in the package, content and kind. */
export type MapCatalogFile = { readonly path: string; readonly content: string; readonly kind: "file" | "catalog" };

/**
 * Core's cosmetic data: the Lights, the water, the Composites' actors and the tileset's CTerrain
 * override (its lighting, blend textures and sky). Static setup lives in catalogs rather than in
 * map-init triggers, so the Editor shows what the game shows. `cinematicLights` are the Light ids the
 * Mission's Cinematics switch to, so a Plugin's Light among them is written too.
 */
export function addCoreCosmetic(catalogs: MapCatalogs, blueprint: GroundBlueprint, cinematicLights: readonly string[] = []): void {
  const lights = lightDataXml(mapLights(blueprint, cinematicLights), lightRegionOverride(blueprint));
  if (lights) catalogs.addCatalog(`${GAME_DATA_DIR}LightData.xml`, lights, "the Mission's Lights");
  const water = waterDataXml(blueprint);
  if (water) catalogs.addCatalog(`${GAME_DATA_DIR}WaterData.xml`, water, "the Mission's water");
  const actors = compositeActors(blueprint);
  if (actors.length > 0) catalogs.addEntries(`${GAME_DATA_DIR}ActorData.xml`, compositeActorLines(actors), "the Blueprint's Composites");

  // A palette's textures may come from other tilesets: override the blend textures whenever they differ.
  const catalog = blueprintCatalog(blueprint);
  const tileset = blueprint.tilesetId ?? "KorhalCityEx2";
  const blend = blueprint.textures ?? (blueprint.texturePalette ? missionTextures(catalog, blueprint).filter(Boolean) : undefined);
  const stock = getTilesetTextures(catalog, tileset);
  const overridesTextures = blend !== undefined && blend.some((name, index) => name !== stock[index]);
  const sky = skyTerrainFields(blueprint);
  if (blueprint.lighting || overridesTextures || sky.length > 0) {
    // Partial override of the stock tileset, as Kept maps can do for KorhalCityEx2.
    catalogs.addEntries(
      `${GAME_DATA_DIR}TerrainData.xml`,
      [
        `    <CTerrain id="${tileset}">`,
        ...(blueprint.lighting ? [`        <Lighting value="${blueprint.lighting}"/>`] : []),
        ...(overridesTextures ? blend : []).map((texture, index) => `        <BlendTextures index="${index}" value="${texture}"/>`),
        ...sky,
        "    </CTerrain>",
      ],
      "the tileset's CTerrain override",
    );
  }
}

/** Each Plugin Mechanic's map-local data (buildMechanicGameData): its catalogs' entries, game strings and hotkeys, each Mechanic a contributor. */
export function addMechanicData(catalogs: MapCatalogs, made: MechanicGameDataMade): void {
  for (const { data, label } of made) {
    for (const [fileName, lines] of Object.entries(data.catalogs ?? {})) catalogs.addEntries(`${GAME_DATA_DIR}${fileName}`, lines, label);
    catalogs.addStrings(GAME_STRINGS, data.strings ?? {}, label);
    catalogs.addStrings(GAME_HOTKEYS, data.hotkeys ?? {}, label);
  }
}

/** Core's cosmetic data and the Mechanics' catalogs, as whole files by GameData file name: what a compile that owns the Mission's data writes of them. */
export function missionGameData(blueprint: MissionBlueprint, made: MechanicGameDataMade = buildMechanicGameData(blueprint), cinematicLights: readonly string[] = []): Record<string, string> {
  const catalogs = new MapCatalogs();
  addCoreCosmetic(catalogs, blueprint, cinematicLights);
  addMechanicData(catalogs, made);
  return Object.fromEntries(catalogs.files("whole").map(({ path, content }) => [path.slice(GAME_DATA_DIR.length), content]));
}
