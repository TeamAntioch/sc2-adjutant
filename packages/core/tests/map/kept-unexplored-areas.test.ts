// A Kept map's Unexplored Areas through the compile (#312): unexploredAreas writes the fog string of
// the package's MapInfo alone, in place and in a copy; the record tells an Editor change from the
// Blueprint's; and a Blueprint that doesn't set it leaves the package's as it is.
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import { parseCompileRecord } from "../../src/domain/compile-record.js";
import { compileMission, type CompileMissionOptions } from "../../src/map/compile-mission.js";
import { EditorChangesError } from "../../src/map/editor-changes.js";
import { importMap } from "../../src/map/import-map.js";
import { mapInfoHashProblems } from "../../src/map/kept-checks.js";
import { fogChangedInEditor, planKeptFog, type UnexploredAreasEntry } from "../../src/map/kept-unexplored-areas.js";
import { mapInfoBounds, patchMapInfoBounds, patchMapInfoFog } from "../../src/map/patch-map-info.js";
import { readMapInfo } from "../../src/map/read-map-info.js";
import { loadWorkspace } from "../../src/plugins/workspace.js";
import { syncMission } from "../../src/sync/sync-mission.js";
import { withFog } from "../support/map-info-fog.js";

const CROSSING = fileURLToPath(new URL("../fixtures/workspaces/crossing/", import.meta.url));
const savedAt = new Date("2026-01-01T00:00:00Z");
const ENTRY = "unexplored-areas:MapInfo";

let root: string | undefined;
afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true });
  root = undefined;
});

/** A Workspace with an imported Mission, every part of its package Kept Content, its MapInfo's fog string `fog`. */
async function imported(fog = "Black") {
  root = await mkdtemp(path.join(tmpdir(), "sc2-adjutant-kept-fog-"));
  const workspaceRoot = path.join(root, "workspace");
  await cp(CROSSING, workspaceRoot, { recursive: true });
  const source = path.join(root, "elsewhere", "Harbour.SC2Map");
  await compileMission(await loadWorkspace(workspaceRoot), path.join(workspaceRoot, "missions", "ashen-crossing", "blueprint.json"), source, { savedAt });
  await writeFile(path.join(source, "MapInfo"), withFog(await readFile(path.join(source, "MapInfo")), fog));
  await rm(path.join(workspaceRoot, "missions", "ashen-crossing"), { recursive: true });
  const workspace = await loadWorkspace(workspaceRoot);
  const { blueprintPath, mapPackage } = await importMap(workspace, source, "harbour", { title: "The Harbour" });
  const mapInfo = path.join(mapPackage, "MapInfo");
  const blueprint = async () => JSON.parse(await readFile(blueprintPath, "utf8"));
  return {
    workspace,
    blueprintPath,
    mapPackage,
    mapInfo,
    blueprint,
    /** Sets fields of the Blueprint; undefined drops one. */
    set: async (fields: Record<string, unknown>) => writeFile(blueprintPath, JSON.stringify({ ...(await blueprint()), ...fields }, null, 2)),
    /** Map > Map Options > Unexplored Areas, set and saved in the Editor. */
    editor: async (value: string) => writeFile(mapInfo, withFog(await readFile(mapInfo), value)),
    fog: async (file = mapInfo) => readMapInfo(await readFile(file)).fogType,
    record: async () => parseCompileRecord(await readFile(path.join(path.dirname(blueprintPath), "compile-record.json"), "utf8")),
    sync: () => syncMission(workspace, blueprintPath, mapPackage),
    compile: async (options: CompileMissionOptions = {}, output?: string) => (await compileMission(workspace, blueprintPath, output, { savedAt, ...options })).warnings.filter((warning) => warning.includes("Unexplored Areas")),
  };
}

const stop = async (compile: Promise<unknown>): Promise<EditorChangesError> => {
  const error = await compile.catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(EditorChangesError);
  return error as EditorChangesError;
};

describe("a Kept map's Unexplored Areas", { timeout: 120_000 }, () => {
  it("is the package's own while the Blueprint sets none, whatever the Editor makes it", async () => {
    const { mapInfo, compile, editor, record, sync } = await imported();
    await editor("Dark");
    const before = await readFile(mapInfo);
    expect(await compile()).toEqual([]);
    expect((await readFile(mapInfo)).equals(before)).toBe(true);
    expect((await record()).entries).not.toContainEqual(expect.objectContaining({ kind: "unexplored-areas" }));
    await expect(sync()).rejects.toThrow(/has no Zones/);
  });

  it("is set from the Blueprint, the fog string alone, said the first time, and put back once the Blueprint drops it", async () => {
    const { mapInfo, mapPackage, compile, record, set } = await imported();
    const before = await readFile(mapInfo);

    await set({ unexploredAreas: "black-reduced-radius" });
    expect(await compile()).toEqual([
      `Set the package's Unexplored Areas to Black Mask (Reduced Radius), the Blueprint's unexploredAreas, in place of its own, Black Mask. If you chose that one in the Editor, set unexploredAreas to "black", or remove unexploredAreas and compile again to put it back`,
    ]);
    const written = await readFile(mapInfo);
    expect(written.equals(withFog(before, "BlackNoUnhide"))).toBe(true);
    expect(await mapInfoHashProblems(mapPackage)).toEqual([]);
    expect((await record()).entries).toContainEqual({ kind: "unexplored-areas", fog: "BlackNoUnhide", original: "Black" });
    expect((await record()).entries.some((entry) => entry.kind === "file" && entry.path === "MapInfo")).toBe(false);

    // Compiled again, or changed in the Blueprint alone, there's nothing to say.
    expect(await compile()).toEqual([]);
    await set({ unexploredAreas: "grey" });
    expect(await compile()).toEqual([]);
    expect((await record()).entries).toContainEqual({ kind: "unexplored-areas", fog: "Dark", original: "Black" });

    await set({ unexploredAreas: undefined });
    await compile();
    expect((await readFile(mapInfo)).equals(before)).toBe(true);
    expect((await record()).entries.some((entry) => entry.kind === "unexplored-areas")).toBe(false);
  });

  it("is set in a compiled copy, the Mission's own package left alone", async () => {
    const { blueprintPath, mapInfo, compile, fog, set } = await imported();
    const before = await readFile(mapInfo);
    await set({ unexploredAreas: "black-reduced-radius" });
    const copy = path.join(path.dirname(blueprintPath), "output", "round-1", "Harbour-mask.SC2Map");
    expect(await compile({ copy: true }, copy)).toHaveLength(1);
    expect(await fog(path.join(copy, "MapInfo"))).toBe("BlackNoUnhide");
    expect((await readFile(mapInfo)).equals(before)).toBe(true);
  });

  it("is set along with the playable area", async () => {
    const { mapInfo, mapPackage, compile, fog, set } = await imported();
    const before = await readFile(mapInfo);
    await set({ unexploredAreas: "grey", bounds: { playable: [12, 10, 116, 104] } });
    await compile();
    expect(await fog()).toBe("Dark");
    expect(mapInfoBounds(await readFile(mapInfo))).toEqual([12, 10, 116, 104]);
    expect(await mapInfoHashProblems(mapPackage)).toEqual([]);
    await set({ unexploredAreas: undefined, bounds: undefined });
    await compile();
    expect((await readFile(mapInfo)).equals(before)).toBe(true);
  });

  it("stops the compile, in place and in a copy, when the Editor has changed it since, and sync brings it back", async () => {
    const { blueprint, blueprintPath, compile, editor, fog, record, set, sync } = await imported();
    await set({ unexploredAreas: "grey" });
    await compile();
    await editor("BlackNoUnhide");

    const stopped = await stop(compile());
    expect(stopped.message).toContain(`Run sync first`);
    expect(stopped.message).toContain(`${ENTRY} (Unexplored Areas, now Black Mask (Reduced Radius); the Blueprint's unexploredAreas is Grey Mask)`);
    await stop(compile({ copy: true }, path.join(path.dirname(blueprintPath), "output", "Harbour.SC2Map")));
    expect(await fog()).toBe("BlackNoUnhide");

    expect((await sync()).changes).toEqual([{ label: "Unexplored Areas changed", ids: ["Grey Mask → Black Mask (Reduced Radius) (black-reduced-radius)"] }]);
    expect(await compile()).toEqual([]);
    expect(await fog()).toBe("BlackNoUnhide");
    // The Editor's is the package's own now: dropping the field leaves it.
    expect((await record()).entries).toContainEqual({ kind: "unexplored-areas", fog: "BlackNoUnhide", original: "BlackNoUnhide" });

    // Black Mask is written out: beside Kept terrain an unset field is the package's own, not Black Mask.
    await editor("Black");
    await sync();
    expect((await blueprint()).unexploredAreas).toBe("black");
    await set({ unexploredAreas: undefined });
    await compile();
    expect(await fog()).toBe("Black");
  });

  it("discards the Editor's for the Blueprint's", async () => {
    const { compile, editor, fog, record, set } = await imported();
    await set({ unexploredAreas: "grey" });
    await compile();
    await editor("BlackNoUnhide");
    await compile({ decisions: { discard: [ENTRY] } });
    expect(await fog()).toBe("Dark");
    expect((await record()).entries).toContainEqual({ kind: "unexplored-areas", fog: "Dark", original: "Black" });
  });

  it("keeps the Editor's from every later compile, saying so, until it is discarded, synced or no longer asked for", async () => {
    const { blueprint, compile, editor, fog, record, set, sync } = await imported();
    await set({ unexploredAreas: "grey" });
    await compile();
    await editor("BlackNoUnhide");
    const kept = [expect.stringContaining(`compile with --discard ${ENTRY}`)];
    expect(await compile({ decisions: { keep: [ENTRY] } })).toEqual(kept);
    expect(await compile()).toEqual(kept);
    expect(await fog()).toBe("BlackNoUnhide");
    expect(await record()).toMatchObject({ kept: [{ kind: "unexplored-areas" }] });
    expect((await record()).entries.some((entry) => entry.kind === "unexplored-areas")).toBe(false);

    await compile({ decisions: { discard: [ENTRY] } });
    expect(await fog()).toBe("Dark");
    expect((await record()).kept).toBeUndefined();

    await editor("BlackNoUnhide");
    await compile({ decisions: { keep: [ENTRY] } });
    await sync();
    expect((await blueprint()).unexploredAreas).toBe("black-reduced-radius");
    expect(await compile()).toEqual([]);
    expect((await record()).kept).toBeUndefined();

    await editor("Dark");
    await compile({ decisions: { keep: [ENTRY] } });
    await set({ unexploredAreas: undefined });
    expect(await compile()).toEqual([]);
    expect(await fog()).toBe("Dark");
    expect((await record()).kept).toBeUndefined();
  });

  it("stops on a change made in the Editor between the import and the first compile", async () => {
    const { compile, editor, fog } = await imported("Dark");
    await editor("Black");
    expect((await stop(compile())).changes.map((change) => change.name)).toEqual([ENTRY]);
    expect(await fog()).toBe("Black");
  });

  it("isn't taken back by sync before a compile has written the Blueprint's", async () => {
    const { blueprint, compile, set, sync } = await imported();
    await set({ unexploredAreas: "grey" });
    const early = await sync();
    expect(early.changes).toEqual([]);
    expect(early.notes).toContainEqual({ label: "Map Options not synced", items: [expect.stringContaining(`no compile has written the Blueprint's Grey Mask yet`)] });
    await compile();
    await set({ unexploredAreas: "black-reduced-radius" });
    await expect(sync()).rejects.toThrow(/has no Zones/);
    expect((await blueprint()).unexploredAreas).toBe("black-reduced-radius");
  });

  it("is the Blueprint's to change again once sync has brought the Editor's back", async () => {
    const { compile, editor, fog, set, sync } = await imported();
    await set({ unexploredAreas: "grey" });
    await compile();
    for (const keep of [false, true]) {
      await editor("BlackNoUnhide");
      if (keep) await compile({ decisions: { keep: [ENTRY] } });
      await sync();
      await set({ unexploredAreas: "grey" });
      await expect(sync()).rejects.toThrow(/has no Zones/);
      expect(await compile()).toEqual([]);
      expect(await fog()).toBe("Dark");
    }
  });

  it("comes back from a compiled copy only when the Editor changed it there", async () => {
    const { workspace, blueprint, blueprintPath, compile, record, set } = await imported();
    await set({ unexploredAreas: "grey" });
    const copy = path.join(path.dirname(blueprintPath), "output", "Harbour-mask.SC2Map");
    await compile({ copy: true }, copy);
    await set({ unexploredAreas: "black" });
    await expect(syncMission(workspace, blueprintPath, copy)).rejects.toThrow(/has no Zones/);
    expect((await blueprint()).unexploredAreas).toBe("black");

    const before = await record();
    await writeFile(path.join(copy, "MapInfo"), withFog(await readFile(path.join(copy, "MapInfo")), "BlackNoUnhide"));
    await syncMission(workspace, blueprintPath, copy);
    expect((await blueprint()).unexploredAreas).toBe("black-reduced-radius");
    expect(await record()).toEqual(before);
  });

  it("stays as it is, said in a warning, in a MapInfo the compile can't read or whose layout isn't confirmed", async () => {
    const { mapInfo, compile, fog, record, set } = await imported("Dark");
    await compile();
    const whole = await readFile(mapInfo);
    await set({ unexploredAreas: "black" });
    const old = Buffer.from(whole);
    old.writeUInt32LE(38, 4);
    await writeFile(mapInfo, old);
    expect(await compile()).toEqual([expect.stringMatching(/^Couldn't set the package's Unexplored Areas to Black Mask \(MapInfo is version 38.*so it stays Grey Mask: set it in the Editor/)]);
    await writeFile(mapInfo, whole.subarray(0, 40));
    expect(await compile()).toEqual([expect.stringMatching(/^Couldn't read the package's Unexplored Areas .*so the Blueprint's unexploredAreas isn't written/)]);
    // The record still lists it, so the next compile that can write it does.
    expect((await record()).entries).toContainEqual({ kind: "unexplored-areas", fog: "Dark", original: "Dark" });
    await writeFile(mapInfo, whole);
    expect(await compile()).toEqual([]);
    expect(await fog()).toBe("Black");
  });
});

describe("planning a Kept map's Unexplored Areas", () => {
  const entry = (fog: string, original: string): UnexploredAreasEntry => ({ kind: "unexplored-areas", fog, original });

  it("takes neither value of a compile cut short for an Editor change", () => {
    const previous = [entry("Dark", "Black"), entry("BlackNoUnhide", "Black")];
    for (const current of ["Dark", "BlackNoUnhide", "Black"]) expect(fogChangedInEditor(previous, current)).toBe(false);
    expect(fogChangedInEditor(previous, "Murky")).toBe(true);
    expect(planKeptFog({ current: "Dark", previous, wanted: "BlackNoUnhide", kept: false, decision: undefined })).toEqual({ write: "BlackNoUnhide", entry: entry("BlackNoUnhide", "Black") });
  });

  it("leaves an Editor change alone once the Blueprint no longer asks", () => {
    expect(planKeptFog({ current: "BlackNoUnhide", previous: [entry("Dark", "Black")], wanted: undefined, kept: false, decision: undefined })).toEqual({});
  });

  it("offers no Blueprint value for a fog string the Editor doesn't have", () => {
    expect(planKeptFog({ current: "Murky", previous: [], wanted: "Dark", kept: false, decision: undefined }).warning).toMatch(/its own, "Murky"\. If you chose that one in the Editor, remove unexploredAreas/);
  });
});

describe("patching MapInfo's fog string", () => {
  it("changes nothing else, whichever of it and the bounds is patched first", async () => {
    const { mapInfo } = await imported();
    const before = await readFile(mapInfo);
    const bounds = [12, 10, 116, 104] as const;
    expect(patchMapInfoFog(before, "BlackNoUnhide").equals(withFog(before, "BlackNoUnhide"))).toBe(true);
    expect(patchMapInfoFog(patchMapInfoFog(before, "BlackNoUnhide"), "Black").equals(before)).toBe(true);
    expect(patchMapInfoFog(patchMapInfoBounds(before, bounds), "Dark").equals(patchMapInfoBounds(patchMapInfoFog(before, "Dark"), bounds))).toBe(true);
  }, 60_000);
});
