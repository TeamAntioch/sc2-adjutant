// The doodadCatalogs section (ADR-0032): the Blueprint's own doodads (custom-doodads.ts), their
// files at their storage paths, a CModel and a CActorDoodad each (and a CTexture per swap) handed to
// the map's catalogs, and their names in ObjectStrings, merged by key beside the Kept ones.

import { customDoodadEntries, type DoodadFile } from "../../mods/custom-doodads.js";
import { entryXml } from "../../mods/generic-entries.js";
import type { SwapSlot } from "../../mods/texture-swaps.js";
import type { MissionBlueprint } from "../../domain/mission-blueprint.js";
import { GAME_DATA_DIR } from "../../domain/declared-content.js";
import { writeStringsFile } from "../../triggers/write-trigger-strings.js";
import { MapCatalogs } from "../map-catalogs.js";
import { doodadNameStrings } from "../mission-declared.js";
import type { PackageOperation, SectionResult } from "../package-sections.js";

export type DoodadCatalogsInput = {
  /** The Blueprint's id, which a refusal names. */
  readonly blueprintId: string;
  /** The doodads the package places: none in a terrain-only one. */
  readonly doodads: MissionBlueprint["doodads"];
  /** Their files (missionDoodadFiles), given whenever there are any. */
  readonly files?: readonly DoodadFile[];
  /** The slot of each doodad's swaps, by its id: given for every doodad that swaps textures. */
  readonly swaps?: ReadonlyMap<string, readonly SwapSlot[]>;
};

export function doodadCatalogsSection({ blueprintId, doodads, files, swaps }: DoodadCatalogsInput): SectionResult {
  if (doodads.length === 0) return { operations: [] };
  if (!files) throw new Error(`${blueprintId} declares doodads: pass their files (missionDoodadFiles) to writeMapPackage`);
  const operations: PackageOperation[] = files.map((file) => ({ kind: "write", file: file.path, content: file.data }));
  const catalogs = new MapCatalogs();
  const entries = doodads.map((doodad) => {
    const slots = swaps?.get(doodad.id);
    if (doodad.swaps.length > 0 && !slots) throw new Error(`${blueprintId}'s doodad ${doodad.id} swaps textures: pass its swaps' slots (missionDoodadFiles) to writeMapPackage`);
    const list = customDoodadEntries(doodad, slots);
    for (const entry of list) catalogs.addEntries(`${GAME_DATA_DIR}${entry.catalog}Data.xml`, [entryXml(entry)], `the Blueprint's doodad ${doodad.id}`);
    return { id: doodad.id, entries: list };
  });
  // Their names, by key into the strings files, each written over a Kept one under the Equivalence Check.
  const byFile = new Map<string, { readonly strings: Record<string, string>; readonly keyBy: Map<string, string> }>();
  for (const { by, strings } of doodadNameStrings(entries)) {
    for (const [file, keys] of Object.entries(strings)) {
      const named = byFile.get(file) ?? { strings: {} as Record<string, string>, keyBy: new Map<string, string>() };
      byFile.set(file, named);
      for (const [key, value] of Object.entries(keys)) {
        named.strings[key] = value;
        named.keyBy.set(key, by);
      }
    }
  }
  for (const [file, { strings, keyBy }] of byFile) operations.push({ kind: "write", file, content: writeStringsFile(strings), as: "strings", keyBy });
  return {
    operations,
    catalogs,
    converts: [...byFile].flatMap(([file, { strings }]) => Object.keys(strings).map((key) => `string:${file}:${key}`)),
    components: byFile.size > 0 ? [{ type: "text", path: "GameText", locale: "enUS" }] : [],
  };
}
