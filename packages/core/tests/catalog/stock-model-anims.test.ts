// Every game model's animations at once, for data/model-anims.json: found by each CModel's own file and RequiredAnims.
import { describe, expect, it } from "vitest";

import type { M3Sequence } from "../../src/catalog/m3-sequences.js";
import { bundledModelAnims, type ModelAnims, packModelAnims, unpackModelAnims } from "../../src/catalog/model-anims.js";
import { modelAnimsChanges, StorageAnims, stockModelAnims } from "../../src/catalog/stock-model-anims.js";

const clip = (name: string, durationMs = 1000): M3Sequence => ({ name, durationMs, moveSpeed: 0, looping: true });

describe("StorageAnims", () => {
  it("reads a path two mods hold from the later in load order, whichever is added first, and says they differ", () => {
    const storage = new StorageAnims();
    storage.add("campaigns/void.sc2campaign/base.sc2assets/assets/rock.m3", { anims: [clip("Stand", 2)] });
    storage.add("mods/core.sc2mod/base.sc2assets/assets/rock.m3", { anims: [clip("Stand", 1)] });
    expect(storage.get("Assets/Rock.m3")).toEqual({ anims: [clip("Stand", 2)] });
    expect([...storage.conflicts]).toEqual(["assets/rock.m3"]);
  });

  it("leaves out low-violence variants and mods Void Story doesn't load", () => {
    const storage = new StorageAnims();
    storage.add("mods/liberty.sc2mod/teen.sc2assets/assets/rock.m3", { anims: [] });
    storage.add("mods/war3.sc2mod/base.sc2assets/assets/rock.m3", { anims: [] });
    expect(storage.get("Assets/Rock.m3")).toBeUndefined();
  });
});

describe("stockModelAnims", () => {
  const catalog = `<Catalog>
    <CModel default="1" id="Unit"><Model value="Assets\\##id##.m3"/></CModel>
    <CModel id="Sergeant"><Model value="Assets\\Marine.m3"/><RequiredAnims value="Assets\\Talks.m3a"/></CModel>
    <CModel id="Bartender"><Model value="Assets\\Marine.m3"/><RequiredAnims value="Assets\\Bar.m3a"/><RequiredAnims value="Assets\\Lost.m3a"/></CModel>
    <CModel id="Crate" parent="Unit"><VariationCount value="2"/></CModel>
    <CModel id="Broken" parent="Unit"/>
    <CModel id="Gone" parent="Unit"/>
    <CModel id="Nameless"/>
    <CModel id="Unfilled"><Model value="Assets\\##Race##.m3"/></CModel>
</Catalog>`;
  const storage = new StorageAnims();
  const add = (file: string, read: Parameters<StorageAnims["add"]>[1]) => storage.add(`mods/liberty.sc2mod/base.sc2assets/assets/${file}`, read);
  add("marine.m3", { anims: [clip("Stand")] });
  add("talks.m3a", { anims: [clip("Talk")] });
  add("bar.m3a", { anims: [clip("Stand Bar")] });
  add("crate_00.m3", { anims: [clip("Stand", 3)] });
  add("broken.m3", { error: "not an MD34 .m3" });
  const { anims, missing, partial } = stockModelAnims([catalog], storage);

  it("gives models that share a file their own RequiredAnims alone", () => {
    expect(anims.Sergeant).toEqual({ file: "Assets/Marine.m3", anims: [clip("Stand"), clip("Talk")] });
    expect(anims.Bartender).toEqual({ file: "Assets/Marine.m3", anims: [clip("Stand"), clip("Stand Bar")] });
  });

  it("reads a model with variations from its first", () => {
    expect(anims.Crate).toEqual({ file: "Assets/Crate_00.m3", anims: [clip("Stand", 3)] });
  });

  it("lists each model it can't record with its reason, but no template, and each RequiredAnims file it lacks", () => {
    expect(missing).toEqual([
      { id: "Broken", reason: "Assets/Broken.m3 doesn't read: not an MD34 .m3" },
      { id: "Gone", reason: "the install has no Assets/Gone.m3" },
      { id: "Nameless", reason: "its ModelData names no file" },
      { id: "Unfilled", reason: "its path has a token nothing gives a value: Assets/##Race##.m3" },
    ]);
    expect(partial).toEqual([{ id: "Bartender", file: "Assets/Lost.m3a", reason: "isn't in the install" }]);
  });
});

describe("core's packed file", () => {
  const anims: ModelAnims = {
    Zealot: { file: "Assets/Zealot.m3", anims: [clip("Stand"), { name: "Charge", durationMs: 500, moveSpeed: 2.75, looping: false }] },
    Flare: { file: "Assets/Flare.m3", anims: [] },
    Ghost: { file: "Assets/Ghost.m3", anims: [clip("Stand")] },
    GhostStory: { file: "Assets/GhostStory.m3", anims: [clip("Stand")] },
  };

  it("unpacks to what was packed, a shared list written once", () => {
    const text = packModelAnims(anims);
    expect(unpackModelAnims(text)).toEqual(anims);
    expect(Object.keys(JSON.parse(text).lists)).toHaveLength(3);
  });

  it("changes only a new model's lines when one is added", () => {
    const before = new Set(packModelAnims(anims).split("\n").map((line) => line.replace(/,$/, "")));
    const after = packModelAnims({ ...anims, Archon: { file: "Assets/Archon.m3", anims: [clip("Merge")] } }).split("\n").map((line) => line.replace(/,$/, ""));
    expect(after.filter((line) => !before.has(line))).toHaveLength(2);
  });

  it("holds every kind of game model, each speaking one with its own RequiredAnims", async () => {
    const core = await bundledModelAnims();
    expect(Object.keys(core).length).toBeGreaterThan(13_000);
    const names = (model: string) => core[model]?.anims.map(({ name }) => name) ?? [];
    // Models that share SM_Marine01.m3: Tychus' glue screen has the conversation clips, the marine doesn't.
    expect(names("GlueTychus")).toContain("Talk B 01");
    expect(names("SMMarine01")).not.toContain("Talk B 01");
    // A path a template fills in, with its parent's RequiredAnims.
    expect(names("Hydralisk")).toContain("Flail");
    // A body and a face from two mods' entries.
    expect(names("SMHyperionArmorer").length).toBeGreaterThan(10);
  });
});

describe("modelAnimsChanges", () => {
  it("names what changed in each model recorded before, and nothing only added", () => {
    const before: ModelAnims = { Ghost: { file: "Assets/Ghost.m3", anims: [clip("Stand", 1), clip("Walk")] }, Gone: { file: "Assets/Gone.m3", anims: [] }, Same: { file: "Assets/Same.m3", anims: [clip("Stand")] } };
    const after: ModelAnims = { ...before, Ghost: { file: "Assets/Ghost_00.m3", anims: [clip("Stand", 2), clip("Talk")] }, New: { file: "Assets/New.m3", anims: [] } };
    delete (after as Record<string, unknown>).Gone;
    expect(modelAnimsChanges(before, after)).toEqual(["Ghost: file Assets/Ghost.m3 -> Assets/Ghost_00.m3; added Talk; removed Walk; different Stand", "Gone: no longer recorded"]);
  });
});
