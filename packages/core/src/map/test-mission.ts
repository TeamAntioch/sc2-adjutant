// Testing a Mission in the game (test_mission) and reading back its combat tests (combat_results)
// (#242, ADR-0032), as structured results the MCP tools only format. A test run checks everything it can before it
// compiles, so a refusal writes nothing; compiles the Mission in place; with combats, makes the
// test copy (ADR-0029) under the same package lock as the compile, so no other compile lands
// between; then hands the package, or the copy, to the Editor's Test Document.

import path from "node:path";

import { bankReport } from "../capture/bank-report.js";
import { missionBankFixture } from "../capture/bank-fixtures.js";
import { type CombatTest, hasKeptTerrain, type MissionBlueprint } from "../domain/mission-blueprint.js";
import { reportRunLogs, type RunLogReport } from "../host/game-run-report.js";
import { type Host } from "../host/host.js";
import { buildLayoutModel } from "../layout/layout-model.js";
import { routeTestResults, type RouteTestResult } from "../layout/route-checks.js";
import { parseMissionBlueprint, readRawBlueprint, type Workspace } from "../plugins/workspace.js";
import { type CombatManifest, type CombatResult, combatBounds, combatCopyPath, judgeCombats, makeCombatTestCopy, placeCombats, readCombatBank, readCombatManifest } from "./combat-tests.js";
import { compileMission, type CompiledMission } from "./compile-mission.js";
import { type EditorDecisions } from "./editor-changes.js";
import { EditorOpenError, refuseEditorOpen } from "./editor-refresh.js";
import { missionMapPackage } from "./mission-package.js";
import { withPackageLock } from "./package-lock.js";
import { type PlacedCombat } from "../triggers/combat-test-triggers.js";
import { type Handoff, secondsLeft, testInGame } from "./test-in-game.js";

export type TestMissionOptions = {
  /** The machine, whose Host Adapter checks the Editor, runs Test Document and names the Banks and GameLogs folders. */
  readonly host: Host;
  /** Fight the Blueprint's combat tests (tests.combats) in a test copy instead of playing the Mission. */
  readonly combats?: boolean;
  /** What the author decided for Compiled Content the Editor changed (editor-changes.ts). */
  readonly decisions?: EditorDecisions;
};

/** A test run that played nothing: before the compile, nothing was written either. */
export type TestMissionRefusal = {
  readonly mapPath: string;
  /** Why, as the author reads it. */
  readonly refused: string;
  /** The Editor has the package, or the combat copy, open: the author closes it without saving and asks again. */
  readonly editorOpen?: true;
};

export type TestedMission = Pick<CompiledMission, "blueprint" | "warnings" | "placeholders"> & {
  /** The Mission's Map Package, compiled in place. */
  readonly mapPath: string;
  /** The banks the previous test game changed that the author hasn't answered yet, as report lines; empty when none wait. */
  readonly earlierBanks: readonly string[];
  /** The Blueprint's declared route tests, walked on the generated terrain; empty when it declares none or `routeTestsSkipped`. */
  readonly routeTests: readonly RouteTestResult[];
  /** The Blueprint declares route tests, but the Mission has Kept terrain, which they don't read yet. */
  readonly routeTestsSkipped: boolean;
  /**
   * With combats: the test copy Test Document ran, the warnings from making it, and the bank fixture
   * the Blueprint names, which the copy doesn't play on (its triggers read no bank).
   */
  readonly combat?: { readonly manifest: CombatManifest; readonly warnings: readonly string[]; readonly unusedBankFixture?: string };
  /** What the Host Adapter did to start the game, and what is left for the author. */
  readonly handoff: Handoff;
  /** The GameLogs of the last Test Document run that had quit before this one: this run's are written when its game quits. */
  readonly previousRunLogs?: RunLogReport;
};

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** Places the Blueprint's combats in the package's playable area; throws naming every place that can't be used. */
async function placeOrThrow(blueprint: MissionBlueprint, mapPath: string): Promise<{ readonly combats: readonly CombatTest[]; readonly placed: PlacedCombat[] }> {
  const combats = blueprint.tests?.combats ?? [];
  const { placed, problems } = placeCombats(blueprint, combats, await combatBounds(blueprint, mapPath));
  if (problems.length > 0) throw new Error(`a combat test can't be placed:\n${problems.map((problem) => `  ${problem}`).join("\n")}`);
  return { combats, placed };
}

/** The step for the author once the game runs a combat copy. */
const WATCH_COMBATS = "Watch the fights if you like: they run by themselves, one after another, and combat_results reads each back as it ends. Quit the game once they're done.";

/**
 * Compiles the Mission at `blueprintPath` in place, runs its route tests on the generated terrain,
 * and plays it, or with `combats` a test copy fighting its combat tests, through Test Document,
 * snapshotting the Banks folder first. Refuses, compiling nothing, while the Editor has the
 * package (or the copy) open, when combats can't be fought or read back, and when the Mission's
 * bank fixture can't be used.
 */
export async function testMission(workspace: Workspace, blueprintPath: string, options: TestMissionOptions): Promise<TestedMission | TestMissionRefusal> {
  const { host, combats: fightCombats = false } = options;
  const mapPath = await missionMapPackage(blueprintPath);
  const missionDir = path.dirname(blueprintPath);
  const refuse = (refused: string): TestMissionRefusal => ({ mapPath, refused });
  const editorOpen = (error: EditorOpenError): TestMissionRefusal => ({ mapPath, refused: error.message, editorOpen: true });
  try {
    // Checked before the compile, which would rewrite the map under the Editor.
    await refuseEditorOpen(host, mapPath);
    const raw = await readRawBlueprint(blueprintPath);
    if (fightCombats) {
      const declared = (raw.tests as { combats?: unknown[] } | undefined)?.combats ?? [];
      if (declared.length === 0) return refuse("The Blueprint declares no combat tests (tests.combats). Not compiled; nothing was played");
      if (!host.has("game.banksDir")) {
        return refuse("Combat tests save their results to a bank in the game's Banks folder, which this machine's Host Adapter can't name (game.banksDir), so they couldn't be read back. Not compiled; nothing was played");
      }
      // The copy is rewritten too, which the Editor may have open from the last combat run.
      await refuseEditorOpen(host, combatCopyPath(missionDir, mapPath));
      // The sides' unit types and places, checked before anything is compiled: the Blueprint's
      // own checks name an unknown type or place, and the places must be in the playable area.
      try {
        await placeOrThrow(await parseMissionBlueprint(workspace, blueprintPath), mapPath);
      } catch (error) {
        return refuse(`Not compiled; nothing was played: ${messageOf(error)}`);
      }
    }
    const declaredFixture = raw.bankFixture as string | undefined;
    // The Mission's bank fixture, read before anything is compiled or the banks are touched. A
    // combat run plays on none: its triggers read no bank.
    let fixture;
    try {
      fixture = fightCombats ? undefined : await missionBankFixture(workspace.root, blueprintPath, declaredFixture);
      if (fixture && !(host.has("editor.testDocument") && host.has("editor.captureTour") && host.has("game.banksDir"))) {
        throw new Error(`The Mission names the bank fixture ${fixture.name}, which needs this machine's Host Adapter to run Test Document through the Editor Broker and name the game's Banks folder (editor.testDocument, editor.captureTour, game.banksDir). Not compiled; nothing was played`);
      }
    } catch (error) {
      return refuse(messageOf(error));
    }
    // What the last test game did to the Banks folder, before this one's snapshot makes it the baseline.
    const earlierBanks = (await bankReport(host)).lines;
    const started = Date.now();
    // With combats, the game runs a test copy whose triggers are the combats' (ADR-0029), made
    // from the package under the same lock as the compile, so no other compile lands between.
    // compileMission takes the lock again (it is re-entrant) and checks the Editor again inside it.
    const tested = await withPackageLock(mapPath, async () => {
      const compiled = await compileMission(workspace, blueprintPath, mapPath, { host, ...(options.decisions ? { decisions: options.decisions } : {}) });
      if (!fightCombats) return { ...compiled, combat: undefined };
      try {
        const { combats, placed } = await placeOrThrow(compiled.blueprint, mapPath);
        return { ...compiled, combat: await makeCombatTestCopy(mapPath, missionDir, combats, placed) };
      } catch (error) {
        return { ...compiled, combat: { error: messageOf(error) } };
      }
    });
    const { blueprint, warnings, placeholders, combat } = tested;
    if (combat && "error" in combat) return refuse(`Compiled ${blueprint.title} to ${mapPath}, but nothing was played: ${combat.error}`);
    // What is left of the request's time after the compile and its voice lines, for the Editor and the game.
    const seconds = secondsLeft(started);
    const handoff = combat ? await testInGame(host, combat.manifest.copy, seconds, undefined, WATCH_COMBATS) : await testInGame(host, mapPath, seconds, fixture);
    // This run's game writes its logs when the author quits it, so what can be read now is the last Test Document run that quit.
    const previousRunLogs = !host.has("game.logsFolder")
      ? undefined
      : await reportRunLogs({ host, workspaceRoot: workspace.root, missionDir, selection: { before: new Date(started), parameters: ["EditorTest.SC2Map"], latest: true } }).catch(
          (error: unknown): RunLogReport => ({ folder: "", sessions: [], stale: [], note: `couldn't read the game's logs: ${messageOf(error)}` }),
        );
    const declaredRoutes = blueprint.tests?.routes.length ?? 0;
    const routeTestsSkipped = declaredRoutes > 0 && hasKeptTerrain(blueprint);
    return {
      mapPath,
      blueprint,
      warnings,
      ...(placeholders ? { placeholders } : {}),
      earlierBanks,
      routeTests: declaredRoutes > 0 && !routeTestsSkipped ? routeTestResults(buildLayoutModel(blueprint)) : [],
      routeTestsSkipped,
      ...(combat ? { combat: { manifest: combat.manifest, warnings: combat.warnings, ...(declaredFixture !== undefined ? { unusedBankFixture: declaredFixture } : {}) } } : {}),
      handoff,
      ...(previousRunLogs ? { previousRunLogs } : {}),
    };
  } catch (error) {
    if (error instanceof EditorOpenError) return editorOpen(error);
    throw error;
  }
}

/** Why combatResults read nothing back: no combat test copy yet, no Banks folder the host can name, or a bank that couldn't be read. */
export type CombatResultsRefusal = { readonly refused: "no-copy" } | { readonly refused: "no-banks-dir"; readonly copy: string } | { readonly refused: "unreadable-bank"; readonly copy: string; readonly error: string };

export type CombatResults = {
  /** The test copy whose fights these are. */
  readonly copy: string;
  /** When the copy was made, as ISO time. */
  readonly createdAt: string;
  /** The results bank they were read from; undefined while the copy hasn't saved one. */
  readonly bank: string | undefined;
  /** Every combat passed or failed: nothing is left to fight that could change a verdict. */
  readonly complete: boolean;
  readonly combats: CombatResult[];
};

/**
 * The combat tests the Mission's last combat test copy fights, judged from the bank the copy saves
 * in the game's Banks folder after each fight, so it can be read while the game still runs. Results
 * an earlier copy saved are never counted: each copy's carry a token of its own.
 */
export async function combatResults(blueprintPath: string, host: Host): Promise<CombatResults | CombatResultsRefusal> {
  const manifest = await readCombatManifest(path.dirname(blueprintPath));
  if (!manifest) return { refused: "no-copy" };
  if (!host.has("game.banksDir")) return { refused: "no-banks-dir", copy: manifest.copy };
  let bank;
  try {
    bank = await readCombatBank(await host.run("game.banksDir", {}));
  } catch (error) {
    return { refused: "unreadable-bank", copy: manifest.copy, error: messageOf(error) };
  }
  const combats = judgeCombats(manifest, bank?.sections);
  const complete = combats.every((combat) => combat.status === "passed" || combat.status === "failed");
  return { copy: manifest.copy, createdAt: manifest.createdAt, bank: bank?.file, complete, combats };
}
