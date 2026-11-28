// Combat tests (#166, ADR-0029): placing the sides, the test copy of the Map Package, and judging
// the results the copy saves to a bank. The fights themselves need the game.
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { diffBanks, fixtureBanks } from "../../src/capture/bank-snapshots.js";
import { type CombatManifest, formatCombatResults, judgeCombats, makeCombatTestCopy, mapPlayers, outcomeOf, placeCombats, readCombatBank, readCombatManifest } from "../../src/capture/combat-tests.js";
import { readMapInfoLayout } from "../../src/map/read-map-info-layout.js";
import { CombatTestSchema, MissionBlueprintSchema } from "../../src/domain/mission-blueprint.js";
import { writeMapInfo } from "../../src/terrain/write-map-info.js";
import { COMBAT_BANK } from "../../src/triggers/combat-test-triggers.js";

const folders: string[] = [];
afterEach(async () => {
  await Promise.all(folders.splice(0).map((folder) => rm(folder, { recursive: true, force: true })));
});
const tempFolder = async (): Promise<string> => {
  const folder = await mkdtemp(path.join(tmpdir(), "combat-tests-"));
  folders.push(folder);
  return folder;
};

const square = (x: number, y: number, size: number) => [
  { x, y },
  { x: x + size, y },
  { x: x + size, y: y + size },
  { x, y: y + size },
];

const combat = (fields: Record<string, unknown> = {}) =>
  CombatTestSchema.parse({
    id: "marines-zealots",
    a: { player: 1, at: "yard", units: [{ type: "Marine", count: 8 }] },
    b: { player: 2, at: "gate", units: [{ type: "Zealot", count: 4 }] },
    expect: "a",
    repeats: 3,
    ...fields,
  });

const blueprint = (combats: unknown[]) => MissionBlueprintSchema.parse(blueprintInput(combats));
function blueprintInput(combats: unknown[]) {
  return {
    id: "combat_fixture",
    campaignId: "fixtures",
    title: "Combat Fixture",
    setting: "TODO(author)",
    mapSize: { width: 64, height: 64 },
    tilesetId: "KorhalCityEx2",
    zones: [
      { id: "yard", name: "Yard", elevation: 1, landform: "flat", role: "base", polygon: square(8, 8, 16), connections: [{ toZoneId: "road", type: "open" }] },
      { id: "road", name: "Road", elevation: 1, landform: "flat", role: "path", polygon: square(24, 8, 16), connections: [{ toZoneId: "yard", type: "open" }] },
    ],
    anchors: [
      { id: "gate", name: "Gate", zoneId: "road", kind: "point", position: { x: 36, y: 16, z: 0 } },
    ],
    beats: [{ id: "opening", title: "TODO(author)", summary: "TODO(author)", zoneIds: ["yard", "road"], anchorIds: [] }],
    screenplay: { title: "TODO(author)" },
    tests: { combats },
  } as { anchors: unknown[]; [key: string]: unknown };
}

/** The whole map as the playable area. */
const WHOLE: [number, number, number, number] = [0, 0, 64, 64];

describe("the Blueprint's combat tests", () => {
  it("fills in one repeat and a 60-second limit, and refuses one player on both sides or more passes than repeats", () => {
    const parsed = combat({ repeats: undefined });
    expect([parsed.repeats, parsed.seconds, parsed.atLeast]).toEqual([1, 60, undefined]);
    expect(() => combat({ b: { player: 1, at: "gate", units: [{ type: "Zealot" }] } })).toThrow("Both sides are player 1");
    expect(() => combat({ atLeast: 4 })).toThrow("atLeast 4 is more than the 3 repeats");
  });

  it("refuses two combats with one id", () => {
    expect(() => blueprint([combat(), combat()])).toThrow("Two combat tests are marines-zealots");
  });

  it("refuses a unit type the Catalog doesn't have, which would spawn nothing", () => {
    expect(() => blueprint([combat({ b: { player: 2, at: "gate", units: [{ type: "Zerglings", count: 2 }] } })])).toThrow("Zerglings isn't a unit the Catalog has");
  });

  it("refuses a place that is no Zone or Anchor, or both", () => {
    expect(() => blueprint([combat({ a: { player: 1, at: "moon", units: [{ type: "Marine" }] } })])).toThrow("moon is neither a Zone nor an Anchor of this Blueprint");
    const both = { ...blueprintInput([combat({ a: { player: 1, at: "road", units: [{ type: "Marine" }] } })]) };
    both.anchors = [...both.anchors, { id: "road", name: "Road Point", zoneId: "road", kind: "point", position: { x: 30, y: 16, z: 0 } }];
    expect(() => MissionBlueprintSchema.parse(both)).toThrow("road is both a Zone and an Anchor");
  });
});

describe("placing a combat's sides", () => {
  it("puts a Zone's side at its point nearest its middle, an Anchor's at its position and [x, y] where it says", () => {
    const tests = [combat(), combat({ id: "by-cell", a: { player: 1, at: [10, 12], units: [{ type: "Marine" }] } })];
    const { placed, problems } = placeCombats(blueprint(tests), tests, WHOLE);
    expect(problems).toEqual([]);
    // The centre of the Yard's cell nearest its centroid, as a Wave's spawn is placed (zonePoint).
    expect(placed[0]!.a.at).toEqual({ x: 16.5, y: 15.5 });
    expect(placed[0]!.b.at).toEqual({ x: 36, y: 16 });
    expect(placed[1]!.a.at).toEqual({ x: 10, y: 12 });
  });

  it("names each side it can't place, and leaves its combat out", () => {
    const tests = [
      combat({ id: "nowhere", a: { player: 1, at: "moon", units: [{ type: "Marine" }] } }),
      combat({ id: "off-map", b: { player: 2, at: [80, 4], units: [{ type: "Zealot" }] } }),
      combat({ id: "outside", b: { player: 2, at: [60, 4], units: [{ type: "Zealot" }] } }),
      combat({ id: "same", a: { player: 1, at: "gate", units: [{ type: "Marine" }] } }),
    ];
    // Unchecked by the schema here: placeCombats is handed the combats.
    const { placed, problems } = placeCombats(blueprint([]), tests, [4, 4, 56, 60]);
    expect(placed).toEqual([]);
    expect(problems).toEqual([
      "nowhere: side a's place, moon, is neither a Zone nor an Anchor of this Blueprint",
      "off-map: side b's place (80, 4) is outside the playable area [4, 4, 56, 60]",
      "outside: side b's place (60, 4) is outside the playable area [4, 4, 56, 60]",
      "same: both sides are at (36, 16); put them apart, so each has somewhere to attack-move to",
    ]);
  });
});

/** A compiled Map Package with players 1 (user) and 2 (computer). */
async function mapPackage(): Promise<{ missionDir: string; source: string }> {
  const missionDir = path.join(await tempFolder(), "missions", "combat_fixture");
  const source = path.join(missionDir, "Combat-Fixture.SC2Map");
  await mkdir(path.join(source, "Base.SC2Data", "TriggerLibs"), { recursive: true });
  await mkdir(path.join(source, "enUS.SC2Data", "LocalizedData"), { recursive: true });
  const players = [
    { id: 0, controller: "Neutral" as const },
    { id: 1, controller: "User" as const, team: -1 },
    { id: 2, controller: "Computer" as const, colorIndex: 1 },
    { id: 15, controller: "Hostile" as const },
  ];
  await writeFile(path.join(source, "MapInfo"), writeMapInfo({ width: 64, height: 64, tilesetId: "KorhalCityEx2", fogType: "Dark", playableBounds: [0, 0, 64, 64], players }));
  await writeFile(path.join(source, "Triggers"), "<TriggerData>the Mission's own triggers</TriggerData>");
  await writeFile(path.join(source, "MapScript.galaxy"), "// the Mission's own script");
  await writeFile(path.join(source, "enUS.SC2Data", "LocalizedData", "TriggerStrings.txt"), "Trigger/Name/00000001=the Mission's own\r\n");
  await writeFile(path.join(source, "Base.SC2Data", "TriggerLibs", "Lib.galaxy"), "// an imported library");
  await writeFile(path.join(source, "Objects"), "<PlacedObjects/>");
  return { missionDir, source };
}

describe("the combat test copy", () => {
  it("copies the package under output/combat-tests with the combats' triggers in place of the Mission's, leaving the Mission's package as it was", async () => {
    const { missionDir, source } = await mapPackage();
    const tests = [combat()];
    const { placed } = placeCombats(blueprint(tests), tests, WHOLE);
    const { manifest, warnings } = await makeCombatTestCopy(source, missionDir, tests, placed, 4242, new Date("2026-11-28T12:00:00Z"));
    const copy = path.join(missionDir, "output", "combat-tests", "Combat-Fixture.SC2Map");
    expect(warnings).toEqual([]);
    expect(manifest).toEqual({ token: 4242, createdAt: "2026-11-28T12:00:00.000Z", copy, combats: tests });
    expect(await readCombatManifest(missionDir)).toEqual(manifest);
    const script = await readFile(path.join(copy, "MapScript.galaxy"), "utf8");
    expect(script).toContain('BankValueSetFromInt(BankLastCreated(), "marines-zealots", "run", 4242);');
    expect(script).toContain("// Name:   Combat-Fixture");
    expect(await readFile(path.join(copy, "Triggers"), "utf8")).toContain('<Element Type="Trigger"');
    expect(await readFile(path.join(copy, "enUS.SC2Data", "LocalizedData", "TriggerStrings.txt"), "utf8")).toContain("=Combat Tests\r\n");
    expect(existsSync(path.join(copy, "Base.SC2Data", "TriggerLibs"))).toBe(false);
    expect(await readFile(path.join(copy, "Objects"), "utf8")).toBe("<PlacedObjects/>");
    expect(await readFile(path.join(source, "MapScript.galaxy"), "utf8")).toBe("// the Mission's own script");
    expect(await readFile(path.join(source, "Triggers"), "utf8")).toContain("the Mission's own triggers");
    expect(existsSync(path.join(source, "Base.SC2Data", "TriggerLibs", "Lib.galaxy"))).toBe(true);
    // Players 1 and 2 are the map's already: its MapInfo is copied as it is.
    expect((await readFile(path.join(copy, "MapInfo"))).equals(await readFile(path.join(source, "MapInfo")))).toBe(true);
  });

  it("gives the copy's MapInfo a computer player for a side's player the map lacks, keeping the rest", async () => {
    const { missionDir, source } = await mapPackage();
    const tests = [combat({ b: { player: 3, at: "gate", units: [{ type: "Zealot" }] } })];
    const { placed } = placeCombats(blueprint(tests), tests, WHOLE);
    const { manifest, warnings } = await makeCombatTestCopy(source, missionDir, tests, placed);
    expect(warnings).toEqual([]);
    const copied = readMapInfoLayout(await readFile(path.join(manifest.copy, "MapInfo")));
    expect(copied.players.map((player) => [player.slot, player.control])).toEqual([[0, 3], [1, 1], [2, 2], [3, 2], [15, 4]]);
    expect([copied.width, copied.height, copied.description, copied.fog, copied.bounds]).toEqual([64, 64, "KorhalCityEx2", "Dark", [0, 0, 64, 64]]);
    expect(mapPlayers(await readFile(path.join(source, "MapInfo")))).toEqual([1, 2]);
  });

  it("copies unchecked, with a warning, when the map's players can't be read", async () => {
    const { missionDir, source } = await mapPackage();
    await writeFile(path.join(source, "MapInfo"), "not a MapInfo");
    const tests = [combat({ b: { player: 3, at: "gate", units: [{ type: "Zealot" }] } })];
    const { placed } = placeCombats(blueprint(tests), tests, WHOLE);
    const { warnings } = await makeCombatTestCopy(source, missionDir, tests, placed);
    expect(warnings).toEqual([expect.stringContaining("so none was added for the combats")]);
  });
});

/** A results bank as the game saves it: one section per combat. */
const bankXml = (sections: Record<string, Record<string, string>>) =>
  `<?xml version="1.0" encoding="utf-8"?>\r\n<Bank version="1">\r\n${Object.entries(sections)
    .map(([name, keys]) => `    <Section name="${name}">\r\n${Object.entries(keys).map(([key, value]) => `        <Key name="${key}">\r\n            <Value ${value}/>\r\n        </Key>\r\n`).join("")}    </Section>\r\n`)
    .join("")}</Bank>\r\n`;

/** A combat's section: each fight's survivors and length, with both sides spawned in full (8 and 4) unless `spawned` says otherwise. */
const fights = (token: number, results: readonly (readonly [number, number, number])[], done = results.length, spawned: readonly [number, number] = [8, 4]) => ({
  run: `int="${token}"`,
  done: `int="${done}"`,
  ...Object.fromEntries(
    results.flatMap(([a, b, t], index) => [
      [`sa${index + 1}`, `int="${spawned[0]}"`],
      [`sb${index + 1}`, `int="${spawned[1]}"`],
      [`a${index + 1}`, `int="${a}"`],
      [`b${index + 1}`, `int="${b}"`],
      [`t${index + 1}`, `fixed="${t}"`],
    ]),
  ),
});

describe("reading the results back", () => {
  const manifest = (combats: ReturnType<typeof combat>[]): CombatManifest => ({ token: 77, createdAt: "2026-11-28T12:00:00.000Z", copy: "/copy.SC2Map", combats });

  it("tells each fight's outcome from the units left alive", () => {
    expect([outcomeOf(3, 0), outcomeOf(0, 2), outcomeOf(0, 0), outcomeOf(1, 1)]).toEqual(["a", "b", "draw", "timeout"]);
  });

  it("passes a combat once enough repeats end as expected, fails one that can't any more, and waits on the rest", async () => {
    const banks = path.join(await tempFolder(), "Banks");
    await mkdir(banks, { recursive: true });
    await writeFile(
      path.join(banks, `${COMBAT_BANK}.SC2Bank`),
      bankXml({
        won: fights(77, [[5, 0, 12.5], [3, 0, 14.25], [6, 0, 11]]),
        lost: fights(77, [[0, 2, 20], [1, 1, 45.0]]),
        halfway: fights(77, [[4, 0, 9.5]]),
        stale: fights(12, [[4, 0, 9]]),
      }),
    );
    const combats = [
      combat({ id: "won" }),
      combat({ id: "lost", atLeast: 2, note: "TODO(author): why side a should win" }),
      combat({ id: "halfway", atLeast: 2 }),
      combat({ id: "stale" }),
      combat({ id: "unfought" }),
    ];
    const bank = await readCombatBank(banks);
    const results = judgeCombats(manifest(combats), bank?.sections);
    expect(results.map((result) => [result.id, result.status])).toEqual([
      ["won", "passed"],
      ["lost", "failed"],
      ["halfway", "running"],
      ["stale", "not-run"],
      ["unfought", "not-run"],
    ]);
    expect(results[0]!.fights).toEqual([
      { repeat: 1, outcome: "a", spawnedA: 8, spawnedB: 4, a: 5, b: 0, seconds: 12.5 },
      { repeat: 2, outcome: "a", spawnedA: 8, spawnedB: 4, a: 3, b: 0, seconds: 14.25 },
      { repeat: 3, outcome: "a", spawnedA: 8, spawnedB: 4, a: 6, b: 0, seconds: 11 },
    ]);
    expect(formatCombatResults(results)).toEqual([
      "Combat tests: 1 of 5 passed, 1 failed, 3 not finished",
      "  pass won: expected side a won in at least 3 of 3; 3 fought (side a won 3, 11.0-14.3 s)",
      "  FAIL lost: expected side a won in at least 2 of 3; 2 fought (side b won 1, time ran out 1, 20.0-45.0 s) (TODO(author): why side a should win)",
      "  .... halfway: expected side a won in at least 2 of 3; 1 fought (side a won 1, 9.5-9.5 s), 2 still to fight",
      "  ---- stale: not fought yet (the bank holds an earlier copy's results)",
      "  ---- unfought: not fought yet",
    ]);
  });

  it("judges a fight where a side spawned fewer units than it declares invalid, never a win", () => {
    // A unit type that can't be placed spawns nothing: side b is empty, and side a would "win" at once.
    const sections = new Map([["short", new Map(Object.entries(fights(77, [[8, 0, 0.25]], 1, [8, 0])))]]);
    const [result] = judgeCombats(manifest([combat({ id: "short", repeats: 1 })]), sections);
    expect(result!.fights[0]!.outcome).toBe("invalid");
    expect(result!.status).toBe("failed");
    expect(result!.message).toContain("side a spawned 8 of 8 units and side b 0 of 4");
  });

  it("reads a game of the same copy played again as unfought once it starts, not as the last game's fights", () => {
    // The last game fought both repeats; the new one has marked the combat unfought at map init.
    const last = new Map([["won", new Map(Object.entries(fights(77, [[5, 0, 12], [4, 0, 9]])))]]);
    const combats = [combat({ id: "won", repeats: 2 })];
    expect(judgeCombats(manifest(combats), last)[0]!.status).toBe("passed");
    const reset = new Map([["won", new Map(Object.entries({ ...fights(77, [[5, 0, 12], [4, 0, 9]]), done: 'int="0"' }))]]);
    const [result] = judgeCombats(manifest(combats), reset);
    expect([result!.status, result!.fights]).toEqual(["not-run", []]);
  });

  it("counts only the repeats the bank says are done, so an earlier run's later repeats don't count", () => {
    const sections = new Map([["won", new Map(Object.entries(fights(77, [[5, 0, 12], [0, 3, 8]], 1)))]]);
    const [result] = judgeCombats(manifest([combat({ id: "won", repeats: 2 })]), sections);
    expect(result!.fights).toHaveLength(1);
    expect(result!.status).toBe("running");
  });

  it("reads the newest results bank anywhere in the Banks folder, and none when there is none", async () => {
    const banks = path.join(await tempFolder(), "Banks");
    expect(await readCombatBank(banks)).toBeUndefined();
    await mkdir(path.join(banks, "account"), { recursive: true });
    const [older, newer] = [path.join(banks, `${COMBAT_BANK}.SC2Bank`), path.join(banks, "account", `${COMBAT_BANK}.SC2Bank`)];
    await writeFile(older, bankXml({ won: fights(1, []) }));
    await writeFile(newer, bankXml({ won: fights(2, []) }));
    await utimes(older, new Date("2026-01-01"), new Date("2026-01-01"));
    expect((await readCombatBank(banks))!.file).toBe(newer);
  });

  it("is left out of what a test game is reported to have changed, and out of bank fixtures", async () => {
    const folder = await tempFolder();
    const [snapshot, banks] = [path.join(folder, "snapshot"), path.join(folder, "Banks")];
    await mkdir(snapshot, { recursive: true });
    await mkdir(banks, { recursive: true });
    await writeFile(path.join(banks, `${COMBAT_BANK}.SC2Bank`), bankXml({ won: fights(1, []) }));
    await writeFile(path.join(banks, "Campaign.SC2Bank"), bankXml({ state: { level: 'int="2"' } }));
    expect((await diffBanks(snapshot, banks)).map((change) => change.bank)).toEqual(["Campaign.SC2Bank"]);
    expect(await fixtureBanks(banks)).toEqual(["Campaign.SC2Bank"]);
  });
});
