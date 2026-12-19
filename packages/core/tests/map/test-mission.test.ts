// testMission and combatResults without the MCP server (#242): the checks a test run makes before
// compiling, the combat copy made under the compile's lock (ADR-0029), and reading its bank back.
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import { loadHost, type Host } from "../../src/host/host.js";
import { loadMachineConfig } from "../../src/host/machine-config.js";
import { readCombatManifest } from "../../src/map/combat-tests.js";
import { lockFileFor, withPackageLock } from "../../src/map/package-lock.js";
import { combatResults, testMission } from "../../src/map/test-mission.js";
import { loadWorkspace } from "../../src/plugins/workspace.js";
import { COMBAT_BANK } from "../../src/triggers/combat-test-triggers.js";

const fixture = (name: string) => fileURLToPath(new URL(`../fixtures/${name}/`, import.meta.url));

const folders: string[] = [];
afterEach(async () => {
  await Promise.all(folders.splice(0).map((folder) => rm(folder, { recursive: true, force: true })));
});

async function tempFolder(): Promise<string> {
  const folder = await mkdtemp(path.join(tmpdir(), "sc2-adjutant-test-mission-"));
  folders.push(folder);
  return folder;
}

const COMBATS = [
  { id: "line", a: { player: 1, at: "field", units: [{ type: "Marine", count: 6 }] }, b: { player: 2, at: "cave", units: [{ type: "Zealot", count: 2 }] }, expect: "a", repeats: 2 },
];

/** The `field` Workspace, its Lava Field Mission given a player 2 unit and these combats. */
async function field(combats: unknown[] | undefined) {
  const root = await tempFolder();
  await cp(fixture("workspaces/field"), root, { recursive: true });
  const blueprintPath = path.join(root, "missions", "lava-field", "blueprint.json");
  const blueprint = JSON.parse(await readFile(blueprintPath, "utf8"));
  blueprint.anchors = [{ id: "guard", name: "Guard", zoneId: "cave", kind: "unit", unitType: "Zealot", player: 2, position: { x: 50, y: 50, z: 0 } }];
  if (combats) blueprint.tests = { combats };
  await writeFile(blueprintPath, JSON.stringify(blueprint));
  const missionDir = path.dirname(blueprintPath);
  return { workspace: await loadWorkspace(root), blueprintPath, missionDir, mapPath: path.join(missionDir, "Lava-Field.SC2Map") };
}

/** A machine whose Host Adapter names the Banks folder (beside the cache) and does nothing else. */
async function machine(hostAdapter = fixture("hosts/banks")): Promise<{ host: Host; banks: string }> {
  const folder = await tempFolder();
  const file = path.join(folder, "machine.json");
  await writeFile(file, JSON.stringify({ hostAdapter, cacheDir: path.join(folder, "cache") }));
  return { host: await loadHost(await loadMachineConfig({ file, env: {} })), banks: path.join(folder, "Banks") };
}

describe("testMission", () => {
  it("refuses combats, compiling nothing, when the Blueprint declares none, the host can't name the Banks folder, or a side can't be placed", async () => {
    const { host } = await machine();
    const bare = (await machine(fixture("hosts/bare"))).host;
    const cases = [
      { combats: undefined, host, reason: "declares no combat tests" },
      { combats: COMBATS, host: bare, reason: "game.banksDir" },
      { combats: [{ ...COMBATS[0], b: { player: 2, at: "moon", units: [{ type: "Zealot" }] } }], host, reason: "moon is neither a Zone nor an Anchor of this Blueprint" },
      { combats: [{ ...COMBATS[0], b: { player: 2, at: [63, 63], units: [{ type: "Zealot" }] } }], host, reason: "line: side b's place (63, 63) is outside the playable area" },
    ];
    for (const { combats, host, reason } of cases) {
      const { workspace, blueprintPath, mapPath } = await field(combats);
      const result = await testMission(workspace, blueprintPath, { host, combats: true });
      expect(result).toMatchObject({ mapPath, refused: expect.stringContaining(reason) });
      expect(existsSync(mapPath)).toBe(false);
    }
  });

  it("makes the combat copy under the compile's lock on the package, so a compile queued behind it finds the copy made", async () => {
    const { workspace, blueprintPath, missionDir, mapPath } = await field(COMBATS);
    const { host } = await machine();
    const lock = await lockFileFor(mapPath);
    const testing = testMission(workspace, blueprintPath, { host, combats: true });
    while (!existsSync(lock)) await new Promise((resolve) => setTimeout(resolve, 5));
    const after = withPackageLock(mapPath, async () => existsSync(path.join(missionDir, "output", "combat-tests", "combat-tests.json")));
    const result = await testing;
    expect(await after).toBe(true);
    if ("refused" in result) throw new Error(result.refused);
    const copy = path.join(missionDir, "output", "combat-tests", "Lava-Field.SC2Map");
    expect(result.combat?.manifest).toMatchObject({ copy, combats: [{ id: "line" }] });
    // The host can't run Test Document, so the author is handed the copy to open.
    expect(result.handoff.steps[0]).toContain(path.join(copy, "ComponentList.SC2Components"));
    expect(await readFile(path.join(mapPath, "MapScript.galaxy"), "utf8")).not.toContain(COMBAT_BANK);
  });

  it("plays the Mission itself without combats, its own package handed over", async () => {
    const { workspace, blueprintPath, mapPath } = await field(undefined);
    const { host } = await machine();
    const result = await testMission(workspace, blueprintPath, { host });
    if ("refused" in result) throw new Error(result.refused);
    expect(result).toMatchObject({ mapPath, routeTests: [] });
    expect(result.combat).toBeUndefined();
    expect(result.handoff.steps[0]).toContain(path.join(mapPath, "ComponentList.SC2Components"));
    expect(existsSync(path.join(mapPath, "MapScript.galaxy"))).toBe(true);
  });
});

describe("combatResults", () => {
  it("refuses before a combat copy exists, then reads this copy's fights from its bank", async () => {
    const { workspace, blueprintPath, missionDir } = await field(COMBATS);
    const { host, banks } = await machine();
    expect(await combatResults(blueprintPath, host)).toEqual({ refused: "no-copy" });

    await testMission(workspace, blueprintPath, { host, combats: true });
    expect(await combatResults(blueprintPath, host)).toMatchObject({ complete: false, bank: undefined, combats: [{ id: "line", status: "not-run" }] });

    const { token, copy } = (await readCombatManifest(missionDir))!;
    await mkdir(banks, { recursive: true });
    const key = (name: string, value: string) => `<Key name="${name}"><Value ${value}/></Key>`;
    const file = path.join(banks, `${COMBAT_BANK}.SC2Bank`);
    await writeFile(
      file,
      `<Bank version="1"><Section name="line">${key("run", `int="${token}"`)}${key("done", 'int="2"')}${key("sa1", 'int="6"')}${key("sb1", 'int="2"')}${key("sa2", 'int="6"')}${key("sb2", 'int="2"')}${key("a1", 'int="4"')}${key("b1", 'int="0"')}${key("t1", 'fixed="9.5"')}${key("a2", 'int="3"')}${key("b2", 'int="0"')}${key("t2", 'fixed="10"')}</Section></Bank>`,
    );
    expect(await combatResults(blueprintPath, host)).toMatchObject({ copy, bank: file, complete: true, combats: [{ id: "line", status: "passed" }] });
  });

  it("refuses on a host that can't name the Banks folder", async () => {
    const { workspace, blueprintPath, missionDir } = await field(COMBATS);
    await testMission(workspace, blueprintPath, { host: (await machine()).host, combats: true });
    const { copy } = (await readCombatManifest(missionDir))!;
    expect(await combatResults(blueprintPath, (await machine(fixture("hosts/bare"))).host)).toEqual({ refused: "no-banks-dir", copy });
  });
});
