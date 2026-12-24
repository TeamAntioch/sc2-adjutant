// Every game model's animations at once, for data/model-anims.json: which file each CModel plays
// from, with its RequiredAnims merged in, given the animations of every model file in the install.
// scripts/build-model-anims.mjs extracts those files in bulk and writes what this gives.
//
// The Host Adapter's model.export isn't used: it finds a model's RequiredAnims by the .m3's path, so
// models that share a file get each other's, and one whose path a template fills in gets none.

import { modelPathCandidates } from "@team-antioch/sc2-asset-catalog/catalog/doodad-thumbnails.js";
import { mergeM3Sequences, type M3Sequence } from "./m3-sequences.js";
import { CAMPAIGN_CATALOGS, type ModelAnims } from "./model-anims.js";
import { modelFile, modelVariations, readModelEntries, requiredAnimFiles } from "./model-files.js";

/** What reading a model file gave: its own animations, or why it couldn't be read. */
export type FileAnims = { readonly anims: readonly M3Sequence[] } | { readonly error: string };

/** The model files of the install the game loads, by lower-case path from Assets/. */
export class StorageAnims {
  readonly #files = new Map<string, { readonly rank: number; readonly read: FileAnims }>();
  /** Paths two mods hold with different animations. */
  readonly conflicts = new Set<string>();

  /**
   * Adds a file by its storage path (`mods/liberty.sc2mod/base.sc2assets/assets/…`). Where two mods
   * hold one path, the later in load order wins, as in the game. A mod Void Story doesn't load, and
   * the low-violence and other variants of a file (teen.sc2assets), aren't kept.
   */
  add(storagePath: string, read: FileAnims): void {
    const [, mod, file] = /^(.+?)\/base\.sc2assets\/(.+)$/.exec(storagePath.replace(/\\/g, "/").toLowerCase()) ?? [];
    const rank = mod !== undefined ? CAMPAIGN_CATALOGS.indexOf(mod) : -1;
    if (file === undefined || rank < 0) return;
    const known = this.#files.get(file);
    if (known && JSON.stringify(known.read) !== JSON.stringify(read)) this.conflicts.add(file);
    if (!known || rank > known.rank) this.#files.set(file, { rank, read });
  }

  get(file: string): FileAnims | undefined {
    return this.#files.get(file.toLowerCase())?.read;
  }
}

export type StockModelAnims = {
  readonly anims: ModelAnims;
  /** Each model that couldn't be recorded, and why. */
  readonly missing: readonly { readonly id: string; readonly reason: string }[];
  /** Each model recorded without one of its RequiredAnims files, and why. */
  readonly partial: readonly { readonly id: string; readonly file: string; readonly reason: string }[];
};

/** The animations of every model in the ModelData `catalogs` (in load order) but the templates, which nothing can place. */
export function stockModelAnims(catalogs: readonly string[], storage: Pick<StorageAnims, "get">): StockModelAnims {
  const entries = readModelEntries(catalogs);
  const anims: Record<string, ModelAnims[string]> = {};
  const missing: { id: string; reason: string }[] = [];
  const partial: { id: string; file: string; reason: string }[] = [];
  for (const [id, entry] of entries) {
    if (entry.template) continue;
    const named = modelFile(entries, id);
    if (!named) {
      missing.push({ id, reason: "its ModelData names no file" });
      continue;
    }
    if (named.includes("##")) {
      missing.push({ id, reason: `its path has a token nothing gives a value: ${named}` });
      continue;
    }
    // A model with variations has numbered files, and its first stands for it, as model-anims reads one.
    const candidates = modelPathCandidates(named, 0, modelVariations(entries, id));
    const file = candidates.find((candidate) => storage.get(candidate) !== undefined);
    const own = file !== undefined ? storage.get(file) : undefined;
    if (file === undefined || own === undefined) {
      missing.push({ id, reason: `the install has no ${candidates[0]}` });
      continue;
    }
    if ("error" in own) {
      missing.push({ id, reason: `${file} doesn't read: ${own.error}` });
      continue;
    }
    const required = requiredAnimFiles(entries, id).flatMap(({ file: animFile, override }) => {
      const read = storage.get(animFile);
      if (read && "anims" in read) return [{ anims: read.anims, override }];
      partial.push({ id, file: animFile, reason: read ? `doesn't read: ${read.error}` : "isn't in the install" });
      return [];
    });
    anims[id] = { file, anims: mergeM3Sequences(own.anims, required) };
  }
  return { anims, missing, partial };
}

/** How `after` differs from `before`, a line for each model removed or changed; models only added aren't listed. */
export function modelAnimsChanges(before: ModelAnims, after: ModelAnims): string[] {
  return Object.keys(before).flatMap((id) => {
    const [was, is] = [before[id]!, after[id]];
    if (!is) return [`${id}: no longer recorded`];
    const names = new Map(was.anims.map((anim) => [anim.name, anim]));
    const now = new Map(is.anims.map((anim) => [anim.name, anim]));
    const list = (what: string, anims: readonly M3Sequence[]) => (anims.length ? [`${what} ${anims.map((anim) => anim.name).join(", ")}`] : []);
    const changes = [
      ...(was.file !== is.file ? [`file ${was.file} -> ${is.file}`] : []),
      ...list("added", is.anims.filter((anim) => !names.has(anim.name))),
      ...list("removed", was.anims.filter((anim) => !now.has(anim.name))),
      ...list("different", is.anims.filter((anim) => names.has(anim.name) && JSON.stringify(names.get(anim.name)) !== JSON.stringify(anim))),
    ];
    return changes.length ? [`${id}: ${changes.join("; ")}`] : [];
  });
}
