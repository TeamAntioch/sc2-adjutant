// The triggers of a combat test copy (#166, ADR-0029): GUI triggers, written through the same
// engine as a Mission's, that clear the map, then fight each declared combat in turn and save each
// fight's result to a bank the tool reads back. They go only into the test copy, never into the
// Mission's own package.

import type { Point } from "../terrain/polygon.js";
import { block, call, callValue, compare, pickedUnit, runTrigger, stableElementId, triggerVariable, USER_PLAYER, wait } from "./trigger-builders.js";
import { NTVE_FUNCTIONS as F, NTVE_PRESETS as P, SUB_FUNCTIONS } from "./trigger-catalog.js";
import type { Trigger, TriggerCall, TriggerDocument, TriggerParam, TriggerVariable } from "./trigger-model.js";

/** The bank the copy saves its results in, as player 1's: `<Banks folder>/SC2AdjutantCombats.SC2Bank`. */
export const COMBAT_BANK = "SC2AdjutantCombats";
/** How often a fight checks whether it is over, in game seconds. */
const CHECK_SECONDS = 0.25;
/** The pause after a fight's units are removed, before the next one, in game seconds. */
const BETWEEN_SECONDS = 2;

/** A side placed: its player, its point in cells and its units. */
export type PlacedCombatSide = {
  readonly player: number;
  readonly at: Point;
  readonly units: readonly { readonly type: string; readonly count: number }[];
};

/** A combat test with its sides placed, as the copy fights it. */
export type PlacedCombat = {
  readonly id: string;
  readonly repeats: number;
  readonly seconds: number;
  readonly a: PlacedCombatSide;
  readonly b: PlacedCombatSide;
};

/**
 * The bank's keys, in a section named after the combat's id: `run` (the copy's token, so a
 * reader can tell this copy's results from an earlier one's), `done` (the repeats finished) and, for
 * repeat n, `sa<n>` and `sb<n>` (each side's units alive just after it spawned), `a<n>` and `b<n>`
 * (each side's units alive when the fight ended) and `t<n>` (how long it lasted, in game seconds).
 * A side's units are every live unit its player owns, so what a fight makes (broodlings, locusts,
 * interceptors, an Archon) counts for its side.
 */
export const COMBAT_KEYS = {
  run: "run",
  done: "done",
  spawnedA: (n: number) => `sa${n}`,
  spawnedB: (n: number) => `sb${n}`,
  a: (n: number) => `a${n}`,
  b: (n: number) => `b${n}`,
  seconds: (n: number) => `t${n}`,
} as const;

const int = (value: number): TriggerParam["value"] => ({ kind: "int", value });
const fixed = (value: number): TriggerParam["value"] => ({ kind: "fixed", value });
const string = (value: string): TriggerParam["value"] => ({ kind: "string", value });
const preset = (value: (typeof P)[keyof typeof P]): TriggerParam["value"] => ({ kind: "preset", preset: value });
const of = (variable: TriggerVariable): TriggerParam["value"] => ({ kind: "variable", variable });
const point = (path: string, at: Point): TriggerParam["value"] => callValue(path, F.point, { x: fixed(at.x), y: fixed(at.y) });

/** The facing, in degrees, from one point towards another. */
const facing = (from: Point, to: Point): number => Math.round((Math.atan2(to.y - from.y, to.x - from.x) * 180) / Math.PI);

/**
 * The copy's triggers: "Combat Tests", on map init, and one "Combat Test <n>" per combat, which it
 * runs for each repeat. `token` is saved as each combat's `run`; it must fit a Galaxy int.
 */
export function combatTestTriggers(combats: readonly PlacedCombat[], token: number): TriggerDocument {
  if (!Number.isInteger(token) || token < 1 || token > 0x7fffffff) throw new Error(`A combat run's token is a positive 32-bit integer, not ${token}`);
  if (combats.length === 0) throw new Error("A combat test copy needs at least one combat");
  const root = "combat-tests";
  const sideA = triggerVariable(`${root}/sideA`, "Combat Side A", "unitgroup", callValue(`${root}/sideA/initial/call`, F.unitGroupEmpty, {}));
  const sideB = triggerVariable(`${root}/sideB`, "Combat Side B", "unitgroup", callValue(`${root}/sideB/initial/call`, F.unitGroupEmpty, {}));
  const started = triggerVariable(`${root}/started`, "Combat Started", "fixed", fixed(0));
  const spawnedA = triggerVariable(`${root}/spawnedA`, "Combat Spawned A", "int", int(0));
  const spawnedB = triggerVariable(`${root}/spawnedB`, "Combat Spawned B", "int", int(0));
  const bank = (path: string): TriggerParam["value"] => callValue(path, F.bankLastCreated, {});
  /** Every live unit `player` owns, anywhere on the map. */
  const owned = (path: string, player: number): TriggerParam["value"] =>
    callValue(path, F.unitsInRegionMatching, {
      unitType: preset(P.anyUnitType),
      player: int(player),
      region: callValue(`${path}/region`, F.entireMap, {}),
      filter: { kind: "unitfilter", require: [], exclude: ["Dead"] },
      count: preset(P.anyAmount),
    });
  const alive = (path: string, player: number): TriggerParam["value"] => callValue(path, F.unitGroupCount, { group: owned(`${path}/group`, player), type: preset(P.unitCountAlive) });
  const now = (path: string): TriggerParam["value"] => callValue(path, F.missionTime, {});
  const storeInt = (path: string, section: string, key: string, value: TriggerParam["value"]): TriggerCall =>
    call(path, F.bankValueSetFromInt, { bank: bank(`${path}/bank`), section: string(section), key: string(key), value });
  const save = (path: string): TriggerCall => call(path, F.bankSave, { bank: bank(`${path}/bank`) });
  const removeAll = (path: string, group: TriggerParam["value"]): TriggerCall =>
    block(path, F.pickEachUnitInGroup, { group }, [{ type: SUB_FUNCTIONS.pickEachActions, calls: [call(`${path}/remove`, F.unitRemove, { unit: pickedUnit(`${path}/remove/unit`) })] }]);

  const fights: Trigger[] = combats.map((combat, index) => {
    const path = `${root}/${combat.id}`;
    const spawn = (side: "a" | "b", group: TriggerVariable): TriggerCall[] => {
      const [own, other] = side === "a" ? [combat.a, combat.b] : [combat.b, combat.a];
      return own.units.flatMap((unit, unitIndex) => {
        const at = `${path}/${side}/${unitIndex}`;
        return [
          call(`${at}/create`, F.unitCreate, {
            count: int(unit.count),
            flags: preset(P.unitCreateFlagsNone),
            player: int(own.player),
            facing: fixed(facing(own.at, other.at)),
            unitType: { kind: "gamelink", gameType: "Unit", value: unit.type },
            point: point(`${at}/create/point`, own.at),
          }),
          call(`${at}/group`, F.unitGroupAddUnitGroup, { target: of(group), source: callValue(`${at}/group/source`, F.lastCreatedUnits, {}) }),
        ];
      });
    };
    // Each side attack-moves to where the other appeared: it fights whatever it meets on the way.
    const attack = (side: "a" | "b", group: TriggerVariable, to: Point): TriggerCall =>
      call(`${path}/${side}/attack`, F.unitGroupIssueOrder, {
        group: of(group),
        order: callValue(`${path}/${side}/attack/order`, F.orderTargetingPoint, { point: point(`${path}/${side}/attack/order/point`, to), abilityCommand: { kind: "abilcmd", ability: "attack", target: "point" } }),
        queue: preset(P.orderQueueReplace),
      });
    return {
      id: stableElementId(path),
      name: `Combat Test ${index + 1} ${combat.id}`,
      events: [],
      actions: [
        call(`${path}/clearA`, F.unitGroupClear, { group: of(sideA) }),
        call(`${path}/clearB`, F.unitGroupClear, { group: of(sideB) }),
        ...spawn("a", sideA),
        ...spawn("b", sideB),
        // What spawned: a misspelt or unplaceable unit type spawns nothing, and the fight is judged invalid.
        call(`${path}/spawnedA`, F.setVariable, { variable: of(spawnedA), value: alive(`${path}/spawnedA/count`, combat.a.player) }),
        call(`${path}/spawnedB`, F.setVariable, { variable: of(spawnedB), value: alive(`${path}/spawnedB/count`, combat.b.player) }),
        attack("a", sideA, combat.b.at),
        attack("b", sideB, combat.a.at),
        call(`${path}/start`, F.setVariable, { variable: of(started), value: now(`${path}/start/now`) }),
        // Until a side has no unit alive, or the time is up.
        block(`${path}/fight`, F.whileLoop, {}, [
          {
            type: SUB_FUNCTIONS.whileConditions,
            calls: [
              compare(`${path}/fight/a`, alive(`${path}/fight/a/count`, combat.a.player), P.compareAtLeast, int(1)),
              compare(`${path}/fight/b`, alive(`${path}/fight/b/count`, combat.b.player), P.compareAtLeast, int(1)),
              compare(
                `${path}/fight/time`,
                now(`${path}/fight/time/now`),
                P.compareLessOrEqual,
                callValue(`${path}/fight/time/limit`, F.arithmeticReal, { left: of(started), operator: preset(P.plus), right: fixed(combat.seconds) }),
              ),
            ],
          },
          { type: SUB_FUNCTIONS.whileActions, calls: [wait(`${path}/fight/wait`, CHECK_SECONDS)] },
        ]),
      ],
    };
  });

  const main = `${root}/run`;
  const everything = callValue(`${main}/clear/group`, F.unitsInRegionMatching, {
    unitType: preset(P.anyUnitType),
    player: preset(P.anyPlayer),
    region: callValue(`${main}/clear/group/region`, F.entireMap, {}),
    filter: { kind: "unitfilter", require: [], exclude: [] },
    count: preset(P.anyAmount),
  });
  const runs: TriggerCall[] = combats.flatMap((combat, index) => {
    const path = `${main}/${combat.id}`;
    const fight = { id: fights[index]!.id, name: fights[index]!.name };
    const middle = { x: (combat.a.at.x + combat.b.at.x) / 2, y: (combat.a.at.y + combat.b.at.y) / 2 };
    const repeats = Array.from({ length: combat.repeats }, (_, n) => n + 1).flatMap((n): TriggerCall[] => {
      const at = `${path}/${n}`;
      return [
        runTrigger(`${at}/fight`, fight, { wait: true }),
        storeInt(`${at}/sa`, combat.id, COMBAT_KEYS.spawnedA(n), of(spawnedA)),
        storeInt(`${at}/sb`, combat.id, COMBAT_KEYS.spawnedB(n), of(spawnedB)),
        storeInt(`${at}/a`, combat.id, COMBAT_KEYS.a(n), alive(`${at}/a/value`, combat.a.player)),
        storeInt(`${at}/b`, combat.id, COMBAT_KEYS.b(n), alive(`${at}/b/value`, combat.b.player)),
        call(`${at}/t`, F.bankValueSetFromFixed, {
          bank: bank(`${at}/t/bank`),
          section: string(combat.id),
          key: string(COMBAT_KEYS.seconds(n)),
          value: callValue(`${at}/t/value`, F.arithmeticReal, { left: now(`${at}/t/value/now`), operator: preset(P.minus), right: of(started) }),
        }),
        storeInt(`${at}/done`, combat.id, COMBAT_KEYS.done, int(n)),
        // Saved after each fight, so a reader sees the results while the game runs.
        save(`${at}/save`),
        // Everything either player owns goes, what the fight made included.
        removeAll(`${at}/removeA`, owned(`${at}/removeA/group`, combat.a.player)),
        removeAll(`${at}/removeB`, owned(`${at}/removeB/group`, combat.b.player)),
        wait(`${at}/between`, BETWEEN_SECONDS),
      ];
    });
    return [
      call(`${path}/enemies`, F.setAlliance, { source: int(combat.a.player), target: int(combat.b.player), alliance: preset(P.allianceEnemy) }),
      call(`${path}/camera`, F.cameraPan, {
        player: int(USER_PLAYER),
        point: point(`${path}/camera/point`, middle),
        duration: fixed(0),
        velocity: preset(P.cameraVelocityDefault),
        deceleration: fixed(10),
        smart: preset(P.doNot),
      }),
      ...repeats,
    ];
  });
  const run: Trigger = {
    id: stableElementId(main),
    name: "Combat Tests",
    events: [call(`${main}/init`, F.mapInit, {})],
    actions: [
      // Nothing of the Mission's stays to join a fight: its units, the player's included, go.
      removeAll(`${main}/clear`, everything),
      call(`${main}/mask`, F.visEnable, { type: preset(P.visTypeMask), enable: preset(P.disable) }),
      call(`${main}/fog`, F.visEnable, { type: preset(P.visTypeFog), enable: preset(P.disable) }),
      call(`${main}/bank`, F.bankLoad, { name: string(COMBAT_BANK), player: int(USER_PLAYER) }),
      // Every combat marked this copy's and not yet fought, before the first fight, so a run of the
      // copy again never shows the last run's fights as this one's.
      ...combats.flatMap((combat) => [
        storeInt(`${main}/${combat.id}/run`, combat.id, COMBAT_KEYS.run, int(token)),
        storeInt(`${main}/${combat.id}/started`, combat.id, COMBAT_KEYS.done, int(0)),
      ]),
      save(`${main}/reset`),
      wait(`${main}/settle`, 1),
      ...runs,
    ],
  };
  return { variables: [sideA, sideB, started, spawnedA, spawnedB], triggers: [run, ...fights] };
}
