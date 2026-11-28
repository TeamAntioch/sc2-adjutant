// Combat tests (#166, ADR-0029): the Blueprint's `tests.combats`, fought in the game in a test copy
// of the Mission's Map Package whose triggers are replaced by the combats', and read back from the
// bank that copy saves. The Mission's own package never holds them.
//
// Layout, under `<Mission>/output/combat-tests/` (git-ignored): the copy, `<Name>.SC2Map`, and
// `combat-tests.json`, the manifest of what it fights and the token its results carry.

import { existsSync, statSync } from "node:fs";
import { cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import type { CombatTest, MissionBlueprint } from "../domain/mission-blueprint.js";
import { isPlaced } from "../domain/mission-blueprint.js";
import { buildLayoutModel, zonePoint } from "../layout/layout-model.js";
import { readMapInfoLayout } from "../map/read-map-info-layout.js";
import { COMBAT_BANK, COMBAT_KEYS, combatTestTriggers, type PlacedCombat } from "../triggers/combat-test-triggers.js";
import { writeMapScript } from "../triggers/write-map-script.js";
import { triggerNameStrings, writeStringsFile } from "../triggers/write-trigger-strings.js";
import { writeTriggersXml } from "../triggers/write-triggers-xml.js";
import { parseBank } from "./bank-snapshots.js";

/** The copy's folder in a Mission's folder, and its manifest's name there. */
export const COMBAT_TESTS_FOLDER = path.join("output", "combat-tests");
const MANIFEST = "combat-tests.json";

/** What a combat test copy fights: written beside it, read back with its results. */
export type CombatManifest = {
  /** Saved as each combat's `run` in the bank: results with another token are an earlier copy's. */
  readonly token: number;
  readonly createdAt: string;
  /** The copy's path, absolute. */
  readonly copy: string;
  /** The combats as the Blueprint declares them, defaults filled in. */
  readonly combats: readonly CombatTest[];
};

/** A side's place as a point: a Zone's point nearest its middle, an Anchor's position, or [x, y]. */
export function placeCombats(blueprint: MissionBlueprint, combats: readonly CombatTest[]): { readonly placed: PlacedCombat[]; readonly problems: string[] } {
  const problems: string[] = [];
  const { width, height } = blueprint.mapSize;
  let model: ReturnType<typeof buildLayoutModel> | undefined;
  const pointOf = (combat: CombatTest, side: "a" | "b") => {
    const at = combat[side].at;
    const where = `${combat.id}: side ${side}'s place`;
    let point: { x: number; y: number } | undefined;
    if (Array.isArray(at)) point = { x: at[0], y: at[1] };
    else {
      const anchor = blueprint.anchors.find((candidate) => candidate.id === at);
      if (anchor) {
        if (isPlaced(anchor)) point = { x: anchor.position.x, y: anchor.position.y };
        else problems.push(`${where}, Anchor ${at}, has no position`);
      } else if (blueprint.zones.some((zone) => zone.id === at)) {
        model ??= buildLayoutModel(blueprint);
        point = zonePoint(model, at);
        if (!point) problems.push(`${where}, Zone ${at}, has no ground of its own`);
      } else problems.push(`${where}, ${at}, is neither a Zone nor an Anchor of this Blueprint`);
    }
    if (point && (point.x < 0 || point.y < 0 || point.x > width || point.y > height)) {
      problems.push(`${where} (${point.x}, ${point.y}) is off the ${width}x${height} map`);
      return undefined;
    }
    return point;
  };
  const placed: PlacedCombat[] = [];
  for (const combat of combats) {
    const [a, b] = [pointOf(combat, "a"), pointOf(combat, "b")];
    if (!a || !b) continue;
    if (a.x === b.x && a.y === b.y) {
      problems.push(`${combat.id}: both sides are at (${a.x}, ${a.y}); put them apart, so each has somewhere to attack-move to`);
      continue;
    }
    placed.push({ id: combat.id, repeats: combat.repeats, seconds: combat.seconds, a: { ...combat.a, at: a }, b: { ...combat.b, at: b } });
  }
  return { placed, problems };
}

/** The players MapInfo gives a user or a computer: a combat's sides must be among them, or the game has no one to own their units. */
export function mapPlayers(mapInfo: Buffer): number[] {
  return readMapInfoLayout(mapInfo)
    .players.filter((player) => player.control === 1 || player.control === 2)
    .map((player) => player.slot);
}

/** Where a Mission's combat test copy of its Map Package `mapPath` goes. */
export const combatCopyPath = (missionDir: string, mapPath: string): string => path.join(missionDir, COMBAT_TESTS_FOLDER, path.basename(mapPath));

/** A fresh token for a copy's results: a positive Galaxy int. */
export const newCombatToken = (): number => 1 + Math.floor(Math.random() * 0x7ffffffe);

/**
 * Copies the Mission's compiled Map Package to `<missionDir>/output/combat-tests/`, replacing any
 * earlier copy, with its triggers replaced by the combats': Triggers, MapScript.galaxy (Test
 * Document runs it as it stands) and the trigger names in TriggerStrings.txt. Its imported trigger
 * libraries go, as a capture copy's do. Refused when a side's player isn't a user or computer player
 * of the map; a MapInfo whose players can't be read is copied unchecked, with a warning. Writes
 * the manifest beside the copy and returns it.
 */
export async function makeCombatTestCopy(
  source: string,
  missionDir: string,
  combats: readonly CombatTest[],
  placed: readonly PlacedCombat[],
  token = newCombatToken(),
  now = new Date(),
): Promise<{ readonly manifest: CombatManifest; readonly warnings: string[] }> {
  const warnings: string[] = [];
  let players: number[] | undefined;
  try {
    players = mapPlayers(await readFile(path.join(source, "MapInfo")));
  } catch (error) {
    warnings.push(`The map's players couldn't be read from its MapInfo (${(error as Error).message}), so the combats' players weren't checked: a side whose player the map lacks may spawn nothing`);
  }
  const missing = players ? [...new Set(placed.flatMap((combat) => [combat.a.player, combat.b.player]))].filter((player) => !players.includes(player)).sort((x, y) => x - y) : [];
  if (players && missing.length > 0) {
    throw new Error(
      `The map has no player ${missing.join(" or ")} to own a combat's units (its players are ${players.join(", ")}): use one of those, or give the player a unit in the Blueprint, which makes it a computer player`,
    );
  }
  const copy = combatCopyPath(missionDir, source);
  const folder = path.dirname(copy);
  await rm(copy, { recursive: true, force: true });
  await mkdir(folder, { recursive: true });
  await cp(source, copy, { recursive: true });
  const doc = combatTestTriggers(placed, token);
  await writeFile(path.join(copy, "Triggers"), writeTriggersXml(doc));
  await writeFile(path.join(copy, "MapScript.galaxy"), writeMapScript({ mapName: path.basename(copy, ".SC2Map"), triggers: doc }));
  const localized = path.join(copy, "enUS.SC2Data", "LocalizedData");
  await mkdir(localized, { recursive: true });
  await writeFile(path.join(localized, "TriggerStrings.txt"), writeStringsFile(triggerNameStrings(doc)));
  await rm(path.join(copy, "Base.SC2Data", "TriggerLibs"), { recursive: true, force: true });
  const manifest: CombatManifest = { token, createdAt: now.toISOString(), copy, combats: combats.filter((combat) => placed.some((each) => each.id === combat.id)) };
  await writeFile(path.join(folder, MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`);
  return { manifest, warnings };
}

/** The manifest of a Mission's last combat test copy, or undefined when it has none. */
export async function readCombatManifest(missionDir: string): Promise<CombatManifest | undefined> {
  const file = path.join(missionDir, COMBAT_TESTS_FOLDER, MANIFEST);
  if (!existsSync(file)) return undefined;
  return JSON.parse(await readFile(file, "utf8")) as CombatManifest;
}

/** The results bank's file name. */
export const COMBAT_BANK_FILE = `${COMBAT_BANK}.SC2Bank`;

/**
 * The results bank in the game's Banks folder, parsed: the newest file of its name anywhere under
 * the folder (on the Mac the game saves it straight in Banks/). Undefined when there is none.
 */
export async function readCombatBank(banksDir: string): Promise<{ readonly file: string; readonly sections: Map<string, Map<string, string>> } | undefined> {
  const found: string[] = [];
  const walk = async (dir: string): Promise<void> => {
    if (!existsSync(dir)) return;
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const child = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(child);
      else if (entry.isFile() && entry.name.toLowerCase() === COMBAT_BANK_FILE.toLowerCase()) found.push(child);
    }
  };
  await walk(banksDir);
  const file = found.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
  return file ? { file, sections: parseBank(await readFile(file, "utf8")) } : undefined;
}

export type CombatOutcome = "a" | "b" | "draw" | "timeout";

/** One fight as the bank has it. */
export type CombatFight = { readonly repeat: number; readonly outcome: CombatOutcome; readonly a: number; readonly b: number; readonly seconds: number };

export type CombatResult = {
  readonly id: string;
  /** `not-run`: the copy hasn't started fighting it (the bank has no entry of this copy's for it); `running`: some repeats are still to fight and could change the verdict. */
  readonly status: "passed" | "failed" | "running" | "not-run";
  readonly expect: CombatOutcome;
  readonly needed: number;
  readonly repeats: number;
  readonly fights: readonly CombatFight[];
  readonly message: string;
};

/** A number a bank `<Value>` holds, from its attributes as parseBank gives them (`int="3"`, `fixed="12.5"`). */
function bankNumber(value: string | undefined): number | undefined {
  const match = value === undefined ? null : /\b(?:int|fixed)="(-?\d+(?:\.\d+)?)"/.exec(value);
  return match ? Number(match[1]) : undefined;
}

/** How a fight ended, from the units each side had alive. */
export const outcomeOf = (a: number, b: number): CombatOutcome => (a > 0 && b === 0 ? "a" : b > 0 && a === 0 ? "b" : a === 0 && b === 0 ? "draw" : "timeout");

const OUTCOME_WORDS: Record<CombatOutcome, string> = { a: "side a won", b: "side b won", draw: "both sides died", timeout: "time ran out" };

/**
 * Each combat of the manifest judged from the bank's sections: its fights so far, and whether
 * enough of them ended as expected. Results carrying another token than the manifest's are an
 * earlier copy's, and don't count.
 */
export function judgeCombats(manifest: CombatManifest, sections: ReadonlyMap<string, ReadonlyMap<string, string>> | undefined): CombatResult[] {
  return manifest.combats.map((combat) => {
    const needed = combat.atLeast ?? combat.repeats;
    const base = { id: combat.id, expect: combat.expect, needed, repeats: combat.repeats };
    const why = combat.note ? ` (${combat.note})` : "";
    const keys = sections?.get(combat.id);
    if (!keys || bankNumber(keys.get(COMBAT_KEYS.run)) !== manifest.token) {
      return { ...base, status: "not-run", fights: [], message: `${combat.id}: not fought yet${keys ? " (the bank holds an earlier copy's results)" : ""}` };
    }
    const done = Math.min(bankNumber(keys.get(COMBAT_KEYS.done)) ?? 0, combat.repeats);
    const fights: CombatFight[] = [];
    for (let repeat = 1; repeat <= done; repeat++) {
      const [a, b, seconds] = [bankNumber(keys.get(COMBAT_KEYS.a(repeat))), bankNumber(keys.get(COMBAT_KEYS.b(repeat))), bankNumber(keys.get(COMBAT_KEYS.seconds(repeat)))];
      if (a === undefined || b === undefined || seconds === undefined) break;
      fights.push({ repeat, outcome: outcomeOf(a, b), a, b, seconds });
    }
    const matched = fights.filter((fight) => fight.outcome === combat.expect).length;
    const left = combat.repeats - fights.length;
    const status = matched >= needed ? "passed" : matched + left < needed ? "failed" : "running";
    const tally = (Object.keys(OUTCOME_WORDS) as CombatOutcome[])
      .map((outcome) => [outcome, fights.filter((fight) => fight.outcome === outcome).length] as const)
      .filter(([, count]) => count > 0)
      .map(([outcome, count]) => `${OUTCOME_WORDS[outcome]} ${count}`)
      .join(", ");
    const times = fights.length > 0 ? `, ${Math.min(...fights.map((fight) => fight.seconds)).toFixed(1)}-${Math.max(...fights.map((fight) => fight.seconds)).toFixed(1)} s` : "";
    const head = `${combat.id}: expected ${OUTCOME_WORDS[combat.expect]} in at least ${needed} of ${combat.repeats}; ${fights.length} fought${tally ? ` (${tally}${times})` : ""}`;
    const tail = status === "running" ? `, ${left} still to fight` : status === "failed" ? why : "";
    return { ...base, status, fights, message: `${head}${tail}` };
  });
}

/** The results as reply lines: a summary, then each combat. */
export function formatCombatResults(results: readonly CombatResult[]): string[] {
  const count = (status: CombatResult["status"]) => results.filter((result) => result.status === status).length;
  const label: Record<CombatResult["status"], string> = { passed: "pass", failed: "FAIL", running: "....", "not-run": "----" };
  const pending = count("running") + count("not-run");
  return [
    `Combat tests: ${count("passed")} of ${results.length} passed${count("failed") > 0 ? `, ${count("failed")} failed` : ""}${pending > 0 ? `, ${pending} not finished` : ""}`,
    ...results.map((result) => `  ${label[result.status]} ${result.message}`),
  ];
}
