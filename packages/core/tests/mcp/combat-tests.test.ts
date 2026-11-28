// Combat tests through the MCP server (#166, ADR-0029): test_mission with combats writes a test
// copy of the compiled package and plays it, and combat_results reads its bank back.
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";

import { mapPlayers, readCombatManifest } from "../../src/capture/combat-tests.js";
import { oneAtATime, tasksFor } from "../../src/mcp/tools/mission-files.js";
import { realPathOf } from "../../src/util/inside.js";
import { loadHost } from "../../src/host/host.js";
import { loadMachineConfig } from "../../src/host/machine-config.js";
import { createServer } from "../../src/mcp/server.js";
import { COMBAT_BANK } from "../../src/triggers/combat-test-triggers.js";

const fixture = (name: string) => fileURLToPath(new URL(`../fixtures/${name}/`, import.meta.url));

const clients: Client[] = [];
const folders: string[] = [];
afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()));
  await Promise.all(folders.splice(0).map((folder) => rm(folder, { recursive: true, force: true })));
});

async function tempFolder(): Promise<string> {
  const folder = await mkdtemp(path.join(tmpdir(), "sc2-adjutant-combats-"));
  folders.push(folder);
  return folder;
}

const text = (reply: Awaited<ReturnType<Client["callTool"]>>) => (reply.content as { type: string; text?: string }[]).map((part) => part.text ?? "").join("\n");

/** The `field` Workspace, its Lava Field Mission given a player 2 unit and these combats. */
async function field(combats: unknown[] | undefined, extra: Record<string, unknown> = {}): Promise<string> {
  const root = await tempFolder();
  await cp(fixture("workspaces/field"), root, { recursive: true });
  const file = path.join(root, "missions", "lava-field", "blueprint.json");
  const blueprint = JSON.parse(await readFile(file, "utf8"));
  blueprint.anchors = [{ id: "guard", name: "Guard", zoneId: "cave", kind: "unit", unitType: "Zealot", player: 2, position: { x: 50, y: 50, z: 0 } }];
  if (combats) blueprint.tests = { combats };
  await writeFile(file, JSON.stringify({ ...blueprint, ...extra }));
  return root;
}

/** A client on a machine whose Host Adapter names the Banks folder (beside the cache) and does nothing else. */
async function connect(root: string, hostAdapter = fixture("hosts/banks")): Promise<{ client: Client; banks: string }> {
  const folder = await tempFolder();
  const file = path.join(folder, "machine.json");
  await writeFile(file, JSON.stringify({ hostAdapter, cacheDir: path.join(folder, "cache") }));
  const host = await loadHost(await loadMachineConfig({ file, env: {} }));
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await createServer({ workspaceRoot: root, host }).connect(serverTransport);
  const client = new Client({ name: "test", version: "0.0.0" });
  await client.connect(clientTransport);
  clients.push(client);
  return { client, banks: path.join(folder, "Banks") };
}

const COMBATS = [
  { id: "line", a: { player: 1, at: "field", units: [{ type: "Marine", count: 6 }] }, b: { player: 2, at: "cave", units: [{ type: "Zealot", count: 2 }] }, expect: "a", repeats: 2 },
];

describe("combat tests", () => {
  it("writes the combats into a test copy, never into the Mission's package, and hands its Test Document to the author", async () => {
    const root = await field(COMBATS);
    const { client } = await connect(root);
    const reply = await client.callTool({ name: "test_mission", arguments: { mission: "lava-field", combats: true } });
    expect(reply.isError).toBeFalsy();
    const missionDir = path.join(root, "missions", "lava-field");
    const copy = path.join(missionDir, "output", "combat-tests", "Lava-Field.SC2Map");
    expect(reply.structuredContent).toMatchObject({ mapPath: path.join(missionDir, "Lava-Field.SC2Map"), combatTests: { copy, combats: ["line"] } });
    const { steps } = reply.structuredContent as { steps: string[] };
    expect(steps[0]).toContain(path.join(copy, "ComponentList.SC2Components"));
    expect(steps.at(-1)).toContain("combat_results");
    expect(text(reply)).toContain("the Mission's own package doesn't hold them");
    expect(await readFile(path.join(copy, "MapScript.galaxy"), "utf8")).toContain('"line", "run"');
    const own = await readFile(path.join(missionDir, "Lava-Field.SC2Map", "MapScript.galaxy"), "utf8");
    expect(own).not.toContain(COMBAT_BANK);
    expect(own).not.toContain("CombatTest");
  });

  it("reads each fight back from the copy's bank, and only this copy's", async () => {
    const root = await field(COMBATS);
    const { client, banks } = await connect(root);
    const before = await client.callTool({ name: "combat_results", arguments: { mission: "lava-field" } });
    expect(before.isError).toBe(true);
    expect(text(before)).toContain("call test_mission with combats first");

    await client.callTool({ name: "test_mission", arguments: { mission: "lava-field", combats: true } });
    const none = await client.callTool({ name: "combat_results", arguments: { mission: "lava-field" } });
    expect(none.structuredContent).toMatchObject({ complete: false, combats: [{ id: "line", status: "not-run" }] });

    const { token } = (await readCombatManifest(path.join(root, "missions", "lava-field")))!;
    await mkdir(banks, { recursive: true });
    const key = (name: string, value: string) => `<Key name="${name}"><Value ${value}/></Key>`;
    await writeFile(
      path.join(banks, `${COMBAT_BANK}.SC2Bank`),
      `<Bank version="1"><Section name="line">${key("run", `int="${token}"`)}${key("done", 'int="2"')}${key("sa1", 'int="6"')}${key("sb1", 'int="2"')}${key("sa2", 'int="6"')}${key("sb2", 'int="2"')}${key("a1", 'int="4"')}${key("b1", 'int="0"')}${key("t1", 'fixed="9.5"')}${key("a2", 'int="3"')}${key("b2", 'int="0"')}${key("t2", 'fixed="10"')}</Section></Bank>`,
    );
    const reply = await client.callTool({ name: "combat_results", arguments: { mission: "lava-field" } });
    expect(reply.isError).toBeFalsy();
    expect(reply.structuredContent).toMatchObject({ complete: true, combats: [{ id: "line", status: "passed", fights: [{ outcome: "a" }, { outcome: "a" }] }] });
    expect(text(reply)).toContain("pass line: expected side a won in at least 2 of 2; 2 fought (side a won 2, 9.5-10.0 s)");

    // A new copy has a new token: the old results are an earlier copy's.
    await client.callTool({ name: "test_mission", arguments: { mission: "lava-field", combats: true } });
    const stale = await client.callTool({ name: "combat_results", arguments: { mission: "lava-field" } });
    expect(stale.structuredContent).toMatchObject({ combats: [{ status: "not-run" }] });
  });

  it("refuses, before compiling, a Blueprint with no combats or a host that can't name the Banks folder", async () => {
    const plain = await field(undefined);
    const { client } = await connect(plain);
    const reply = await client.callTool({ name: "test_mission", arguments: { mission: "lava-field", combats: true } });
    expect(reply.isError).toBe(true);
    expect(text(reply)).toContain("declares no combat tests");
    expect(existsSync(path.join(plain, "missions", "lava-field", "Lava-Field.SC2Map"))).toBe(false);

    const root = await field(COMBATS);
    const bare = await connect(root, fixture("hosts/bare"));
    const refused = await bare.client.callTool({ name: "test_mission", arguments: { mission: "lava-field", combats: true } });
    expect(refused.isError).toBe(true);
    expect(text(refused)).toContain("game.banksDir");
    expect(existsSync(path.join(root, "missions", "lava-field", "Lava-Field.SC2Map"))).toBe(false);
  });

  it("refuses, before compiling, a unit type the Catalog lacks, a place that is neither a Zone nor an Anchor, and a cell outside the playable area", async () => {
    for (const [combats, reason] of [
      [[{ ...COMBATS[0], b: { player: 2, at: "cave", units: [{ type: "Zerglings", count: 2 }] } }], "Zerglings isn't a unit the Catalog has"],
      [[{ ...COMBATS[0], b: { player: 2, at: "moon", units: [{ type: "Zealot" }] } }], "moon is neither a Zone nor an Anchor of this Blueprint"],
      [[{ ...COMBATS[0], b: { player: 2, at: [63, 63], units: [{ type: "Zealot" }] } }], "line: side b's place (63, 63) is outside the playable area"],
    ] as const) {
      const root = await field([...combats]);
      const { client } = await connect(root);
      const reply = await client.callTool({ name: "test_mission", arguments: { mission: "lava-field", combats: true } });
      expect(reply.isError).toBe(true);
      expect(text(reply)).toContain("Not compiled; nothing was played");
      expect(text(reply)).toContain(reason);
      expect(existsSync(path.join(root, "missions", "lava-field", "Lava-Field.SC2Map"))).toBe(false);
    }
  });

  it("gives the copy a computer player for a side's player the Mission has no unit for, leaving the Mission's MapInfo as it was", async () => {
    const root = await field([{ ...COMBATS[0], b: { player: 3, at: "cave", units: [{ type: "Zealot" }] } }]);
    const { client } = await connect(root);
    const reply = await client.callTool({ name: "test_mission", arguments: { mission: "lava-field", combats: true } });
    expect(reply.isError).toBeFalsy();
    const missionDir = path.join(root, "missions", "lava-field");
    expect(mapPlayers(await readFile(path.join(missionDir, "output", "combat-tests", "Lava-Field.SC2Map", "MapInfo")))).toEqual([1, 2, 3]);
    expect(mapPlayers(await readFile(path.join(missionDir, "Lava-Field.SC2Map", "MapInfo")))).toEqual([1, 2]);
  });

  it("plays a combat run on the author's own banks when the Mission names a bank fixture, without reading the fixture", async () => {
    // A fixture naming no folder would refuse a run of the Mission before compiling.
    const root = await field(COMBATS, { bankFixture: "../../bank-fixtures/after-two" });
    const { client } = await connect(root);
    const reply = await client.callTool({ name: "test_mission", arguments: { mission: "lava-field", combats: true } });
    expect(reply.isError).toBeFalsy();
    expect(text(reply)).toContain("The copy plays on the author's own banks, not the bank fixture ../../bank-fixtures/after-two: its triggers read no bank.");
    const mission = await client.callTool({ name: "test_mission", arguments: { mission: "lava-field" } });
    expect(mission.isError).toBe(true);
    expect(text(mission)).toContain("names a folder that doesn't exist");
  });

  it("makes the copy under the compile's lock on the package, so a compile queued behind it waits for the copy", async () => {
    const root = await field(COMBATS);
    const { client } = await connect(root);
    const missionDir = path.join(root, "missions", "lava-field");
    const key = await realPathOf(path.join(missionDir, "Lava-Field.SC2Map"));
    // Hold the package's lock, so test_mission queues behind it.
    let release!: () => void;
    const held = oneAtATime(key, () => new Promise<void>((resolve) => (release = resolve)));
    const reply = client.callTool({ name: "test_mission", arguments: { mission: "lava-field", combats: true } });
    while (tasksFor(key) < 2) await new Promise((resolve) => setTimeout(resolve, 20));
    // Queued behind test_mission's compile: it must find the copy already made.
    const after = oneAtATime(key, async () => existsSync(path.join(missionDir, "output", "combat-tests", "combat-tests.json")));
    release();
    await held;
    expect((await reply).isError).toBeFalsy();
    expect(await after).toBe(true);
  });

});
