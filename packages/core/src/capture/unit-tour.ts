// The unit tour: films the game's units and their Skins in the game itself, for a units gallery.
// It is the effect tour's sibling (effect-tour.ts) and shares its watch, recorder and encoder. A
// batch map's script makes each unit in turn on a pad of its own, turns it for its stills, then has
// it stand, walk, attack and die by real orders, and Cues each phase in bank "UnitTour".
//
// Every picture comes out of the recording, by Cue, not from the watch's screenshots: while one is
// being taken the watch reads no bank, so in the first test (2026-12-23) a screenshot landed up to
// two seconds late, on the next phase. So the tour has one Stop, to say it has started.

import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { formatRunLogReport } from "../host/game-run-report.js";
import type { Host } from "../host/host.js";
import { galaxyString } from "./capture-copy.js";
import { VIDEO_STOPS_FILE } from "./capture-tour.js";
import { parseVideoStops, runCaptureTour, type VideoTimeline } from "./capture-tour-run.js";
import { cutEach, encodeClip, posterFrame, type Span } from "./video-cut.js";

/** The bank the unit tour saves, with int keys `stop` and `cue`. */
export const UNIT_TOUR_BANK = "UnitTour";
export const UNIT_TOUR_SCRIPT_ID = "F7700003";
export const UNIT_TOUR_INIT = "UnitTour_Init";

/** One look to film: a unit id (a Form's own, such as SiegeTankSieged), in a Skin or its default look. */
export type TourUnit = {
  readonly unit: string;
  /** The CSkin applied to its player while it is made; its default look when unset. */
  readonly skin?: string;
  /** Doesn't walk: its Work animation is filmed instead. */
  readonly structure?: boolean;
  /** Needs a power field to work and attack, as a Photon Cannon does. */
  readonly powered?: boolean;
  /** Its model's size in cells, scaled as the game draws it: how far across, and its bottom and top above its origin. The camera is set by it; without it, by the unit's radius. */
  readonly size?: readonly [across: number, bottom: number, top: number];
  /** A behavior it is filmed with, for a look the game puts on by one: an infested building's growth is `InfestedVisual`. */
  readonly behavior?: string;
  /** A unit its player must have for it to live, made out of sight: a primal pack leader dies without its lair. */
  readonly needs?: string;
  /** Seconds it stands before its first still, for a Form that takes a while to reach its pose (a lowered Supply Depot starts raised); SETTLE by default. */
  readonly settle?: number;
  /** Seconds its death is filmed, for one slower than PHASE.death; MAX_DEATH at most. */
  readonly death?: number;
};

/** What a unit's Cues mark, in the order they come. `skipped` is a unit the map's data lacks. */
export const UNIT_PHASES = ["front", "side", "back", "stand", "move", "attack", "death", "end", "skipped"] as const;
export type UnitPhase = (typeof UNIT_PHASES)[number];

/** The stills taken of a unit, by the phase each is found at. */
export const UNIT_STILLS = ["front", "side", "back"] as const satisfies readonly UnitPhase[];

/** A phase's Cue: the unit's number from 1, then the phase's from 1. */
export const unitCue = (unit: number, phase: UnitPhase): number => (unit + 1) * 10 + UNIT_PHASES.indexOf(phase) + 1;

/** The pads, on the effect tour's 256 x 256 floor: far enough apart that no unit's remains are in the next one's frame. */
const PAD_FIRST = 32;
const PAD_STEP = 24;
const PADS_A_ROW = 9;
/** The most units a batch films, one a pad. */
export const MAX_UNITS = PADS_A_ROW * PADS_A_ROW;

/**
 * The pads in the order they're used: those two steps apart first, then the ones between, each from
 * the middle of the floor outward. A big unit's frame reaches the map's edge from the outer pads,
 * and smoke and wreckage drift onto the next one, so a short batch has none of either.
 */
const PADS = Array.from({ length: MAX_UNITS }, (_, n) => [n % PADS_A_ROW, Math.floor(n / PADS_A_ROW)] as const)
  .map(([column, row]) => ({ column, row, between: column % 2 || row % 2 ? 1 : 0, out: Math.hypot(column - (PADS_A_ROW - 1) / 2, row - (PADS_A_ROW - 1) / 2) }))
  .sort((a, b) => a.between - b.between || a.out - b.out);

/** A batch's pad for its `n`th unit, in cells. */
export const unitPad = (n: number): readonly [number, number] => {
  const { column, row } = PADS[n]!;
  return [PAD_FIRST + column * PAD_STEP, PAD_FIRST + row * PAD_STEP];
};

/** Seconds of real time each still's pose is held, and how far into it the still is taken: past the turn, and past a Cue noted a poll late. */
const POSE = 1;
const STILL_AFTER = 0.6;
/** Seconds each phase of the clip runs. */
const PHASE = { stand: 1.5, move: 2, work: 2.5, attack: 3, death: 3 } as const;
/** Seconds the camera's jump and a unit's actor take to settle, and a Pylon's power to reach what it powers. */
const SETTLE = 0.75;
const SETTLE_POWERED = 3;
/** The longest a death is filmed: a hero's can lie there ten seconds. */
const MAX_DEATH = 5;
/** How much of a phase's start is left out of the clip, while the camera is set for it. */
const PHASE_LEAD = 0.1;

export type UnitTourOptions = {
  /** The Light it is filmed in; the tileset's own when unset. */
  readonly lighting?: string;
  /** The player's colour index: 1 (red) by default. */
  readonly teamColor?: number;
};

const fx = (value: number): string => (Number.isInteger(value) ? `${value}.0` : String(value));

/** Refuses a batch the tour can't film: none, too many for the pads, or the same look twice. */
export function checkUnits(units: readonly TourUnit[]): void {
  if (units.length === 0) throw new Error("A unit tour needs at least one unit");
  if (units.length > MAX_UNITS) throw new Error(`A unit tour films at most ${MAX_UNITS} units, one a pad; this one has ${units.length}: split it`);
  const names = units.map(lookName);
  const twice = names.find((name, n) => names.indexOf(name) !== n);
  if (twice) throw new Error(`${twice} is in the unit tour twice`);
}

/** A look's name, and its files': the unit's id, and its Skin's after a dot. */
export const lookName = ({ unit, skin }: TourUnit): string => (skin ? `${unit}.${skin}` : unit);

/**
 * The batch's Galaxy. Each unit's size, height and targets are read from the game as it is filmed,
 * so the list needs no more than ids. A Skin is applied to player 1 while its unit is made and
 * lives, and taken off after its death, so its death model is the Skin's too.
 */
export function unitTourScript(units: readonly TourUnit[], options: UnitTourOptions = {}): string {
  checkUnits(units);
  const data = units.map((each, n) => {
    const [x, y] = unitPad(n);
    return `    utUnit[${n}] = ${galaxyString(each.unit)}; utSkin[${n}] = ${galaxyString(each.skin ?? "")}; utStructure[${n}] = ${Boolean(each.structure)}; utPowered[${n}] = ${Boolean(each.powered)}; utAcross[${n}] = ${fx(each.size?.[0] ?? 0)}; utBottom[${n}] = ${fx(each.size?.[1] ?? 0)}; utTop[${n}] = ${fx(each.size?.[2] ?? 0)}; utNeeds[${n}] = ${galaxyString(each.needs ?? "")}; utBehavior[${n}] = ${galaxyString(each.behavior ?? "")}; utDeath[${n}] = ${fx(Math.min(MAX_DEATH, Math.max(PHASE.death, each.death ?? 0)))}; utSettle[${n}] = ${fx(each.settle ?? (each.powered ? SETTLE_POWERED : SETTLE))}; utX[${n}] = ${fx(x)}; utY[${n}] = ${fx(y)};`;
  });
  return `// Unit tour (generated by npm run unit-tour): films each unit on a pad of its own, and Cues each
// phase in bank "${UNIT_TOUR_BANK}" for the recording's clips and stills to be cut by.
include "TriggerLibs/NativeLib"
const int utCount = ${units.length};
const string utLighting = ${galaxyString(options.lighting ?? "")};
string[utCount] utUnit;
string[utCount] utSkin;
bool[utCount] utStructure;
bool[utCount] utPowered;
fixed[utCount] utAcross;
fixed[utCount] utBottom;
fixed[utCount] utTop;
fixed[utCount] utDeath;
string[utCount] utBehavior;
string[utCount] utNeeds;
fixed[utCount] utSettle;
fixed[utCount] utX;
fixed[utCount] utY;
bank utBank;

void UnitTour_Data() {
${data.join("\n")}
}

void UnitTour_Cue(int i, int phase) {
    BankValueSetFromInt(utBank, "tour", "cue", (i + 1) * 10 + phase);
    BankSave(utBank);
}

// Shows a pose's side: a building's by going round it, since turning one is no use (a Hatchery stays
// as it is, and a lowered Supply Depot rises).
void UnitTour_Turn(int i, unit u, fixed facing) {
    if (utStructure[i]) {
        CameraSetValue(1, c_cameraValueYaw, 90.0 + 300.0 - facing, 0.0, -1, 10.0);
    } else {
        UnitSetFacing(u, facing, 0.0);
    }
}

void UnitTour_Look(point at, fixed distance, fixed height, fixed time) {
    CameraSetValue(1, c_cameraValueDistance, distance, time, -1, 10.0);
    CameraSetValue(1, c_cameraValueHeightOffset, height, time, -1, 10.0);
    CameraPan(1, at, time, -1, 10.0, false);
}

// An enemy that stands still and outlasts the attack.
unit UnitTour_Target(string kind, point at) {
    unit target;
    UnitCreate(1, kind, c_unitCreateIgnorePlacement, 15, at, 180.0);
    target = UnitLastCreated();
    UnitSetPropertyFixed(target, c_unitPropLifeMax, 9999.0);
    UnitSetPropertyFixed(target, c_unitPropLife, 9999.0);
    UnitSetState(target, c_unitStatePaused, true);
    return target;
}

// Stops what makes a critter or a Larva stroll out of frame, and what kills a Larva off creep.
void UnitTour_KeepStill(unit u) {
    int n = UnitBehaviorCountAll(u);
    string behavior;
    // Idle critters stroll by their fidget, not a behavior.
    UnitSetState(u, c_unitStateFidget, false);
    // Cows and sheep herd: an ability of their own walks them to each other.
    if (UnitAbilityExists(u, "HerdInteract")) {
        UnitAbilityEnable(u, "HerdInteract", false);
    }
    while (n > 0) {
        behavior = UnitBehaviorGet(u, n);
        if (StringContains(behavior, "Wander", c_stringAnywhere, c_stringNoCase) || behavior == "DeathOffCreep") {
            UnitBehaviorRemove(u, behavior, 1);
        }
        n -= 1;
    }
}

void UnitTour_Film(int i) {
    point pad;
    point at;
    point aim;
    unit u;
    unit pylon;
    unit needed;
    unit target;
    order attack;
    fixed radius;
    fixed lift;
    fixed hover;
    fixed across;
    fixed bottom;
    fixed top;
    fixed middle;
    fixed tall;
    fixed near;
    fixed travel;
    pad = Point(utX[i], utY[i]);
    UIClearMessages(PlayerGroupAll(), c_messageAreaAll);
    if (utSkin[i] != "") {
        PlayerApplySkin(1, utSkin[i], true);
    }
    if (utPowered[i]) {
        // To the left, and hidden: a tall unit's frame is wide enough to hold it.
        UnitCreate(1, "Pylon", c_unitCreateIgnorePlacement, 1, PointWithOffset(pad, -6.3, 0.0), 270.0);
        pylon = UnitLastCreated();
        ActorSend(libNtve_gf_MainActorofUnit(pylon), "SetVisibility 0");
    }
    if (utNeeds[i] != "") {
        UnitCreate(1, utNeeds[i], c_unitCreateIgnorePlacement | c_unitCreateIgnoreBirth, 1, Point(8.0, 8.0), 270.0);
        needed = UnitLastCreated();
        Wait(0.5, c_timeReal);
    }
    UnitCreate(1, utUnit[i], c_unitCreateIgnorePlacement | c_unitCreateIgnoreBirth, 1, pad, 300.0);
    u = UnitLastCreated();
    if (u == null || !UnitIsAlive(u)) {
        UnitTour_Cue(i, 9);
        Wait(0.5, c_timeReal);
        return;
    }
    if (!utStructure[i]) {
        // One that isn't Turnable, as a ridden Vulture, is made at its own facing.
        UnitSetFacing(u, 300.0, 0.0);
    }
    UnitTour_KeepStill(u);
    // And the stroll it may have been given as it was made.
    UnitIssueOrder(u, Order(AbilityCommand("stop", 0)), c_orderQueueReplace);
    if (utBehavior[i] != "") {
        UnitBehaviorAdd(u, utBehavior[i], u, 1);
    }
    // Where it stands: the game puts a building with an odd footprint half a cell off its pad.
    pad = UnitGetPosition(u);
    radius = UnitGetPropertyFixed(u, c_unitPropRadius, c_unitPropCurrent);
    lift = 0.0;
    hover = UnitGetPropertyFixed(u, c_unitPropHeight, c_unitPropCurrent);
    if (hover > 1.0) {
        // A flyer is brought down near the ground, so its shadow and target stay in frame.
        lift = 1.25;
        UnitSetHeight(u, lift, 0.0);
    }
    across = utAcross[i];
    bottom = utBottom[i];
    top = utTop[i];
    if (across <= 0.0) {
        across = radius * 2.6;
        top = radius * 2.2;
    }
    // A flyer's lowest point clears the ground.
    if (lift > 0.0) {
        lift = MaxF(lift, 0.5 - bottom);
        UnitSetHeight(u, lift, 0.0);
    }
    // One that hovers low, as a Reaper does, is left at its own height.
    if (lift == 0.0 && hover > 0.0) {
        lift = hover;
    }
    middle = lift + (bottom + top) / 2.0;
    // A frame at 28 degrees is about 0.84 of the camera's distance wide and 0.47 high: near holds the
    // unit with room round it.
    tall = ((top - bottom) * 0.88 + across * 0.4) / 0.47 * 1.25;
    near = MaxF(4.5, MaxF(across / 0.84 * 1.5, tall));
    UnitTour_Look(pad, near, middle, 0.0);
    // The camera's jump and the unit's actor settle.
    Wait(utSettle[i], c_timeReal);
    UnitTour_Cue(i, 1);
    Wait(${fx(POSE)}, c_timeReal);
    UnitTour_Turn(i, u, 0.0);
    UnitTour_Cue(i, 2);
    Wait(${fx(POSE)}, c_timeReal);
    UnitTour_Turn(i, u, 120.0);
    UnitTour_Cue(i, 3);
    Wait(${fx(POSE)}, c_timeReal);
    UnitTour_Turn(i, u, 300.0);
    Wait(0.25, c_timeReal);
    UnitTour_Cue(i, 4);
    Wait(${fx(PHASE.stand)}, c_timeReal);
    if (utStructure[i]) {
        UnitTour_Cue(i, 5);
        ActorSend(libNtve_gf_MainActorofUnit(u), "AnimPlay UnitTour Work PlayForever");
        Wait(${fx(PHASE.work)}, c_timeReal);
        ActorSend(libNtve_gf_MainActorofUnit(u), "AnimClear UnitTour");
    } else if (UnitOrderIsValid(u, OrderTargetingPoint(AbilityCommand("move", 0), PointWithOffset(pad, 6.0, 0.0)))) {
        // It crosses a still frame wide enough for all its path: a camera that follows it jerks. A
        // Test Document's second covers about 1.2 times what the unit's speed says (measured from the
        // walk test, 2026-12-23), and a fast unit's path is capped so a small one isn't a speck.
        travel = MinF(5.0, MaxF(2.0, UnitGetPropertyFixed(u, c_unitPropMovementSpeed, c_unitPropCurrent) * 1.2 * ${fx(PHASE.move)}));
        UnitTour_Look(PointWithOffset(pad, travel / 2.0, 0.0), MaxF(near + 1.5, (travel + across + 1.0) / 0.84 * 1.15), middle, 0.0);
        UnitTour_Cue(i, 5);
        UnitIssueOrder(u, OrderTargetingPoint(AbilityCommand("move", 0), PointWithOffset(pad, travel, 0.0)), c_orderQueueReplace);
        Wait(${fx(PHASE.move)}, c_timeReal);
        UnitIssueOrder(u, Order(AbilityCommand("stop", 0)), c_orderQueueReplace);
    }
    // Close enough that a melee unit stays in frame, and past a sieged tank's minimum range.
    at = UnitGetPosition(u);
    aim = PointWithOffset(at, radius + 2.5, 0.0);
    target = UnitTour_Target("Zealot", aim);
    attack = OrderTargetingUnit(AbilityCommand("attack", 0), target);
    if (!UnitOrderIsValid(u, attack)) {
        // Some attack only what flies.
        UnitRemove(target);
        target = UnitTour_Target("Overlord", aim);
        UnitSetHeight(target, 1.25, 0.0);
        attack = OrderTargetingUnit(AbilityCommand("attack", 0), target);
    }
    if (UnitOrderIsValid(u, attack)) {
        UnitTour_Look(PointWithOffset(at, (radius + 2.5) / 2.0, 0.0), MaxF(near + 1.5, (across + radius + 3.5) / 0.84 * 1.15), middle, 0.0);
        UnitTour_Cue(i, 6);
        UnitIssueOrder(u, attack, c_orderQueueReplace);
        Wait(${fx(PHASE.attack)}, c_timeReal);
    }
    UnitRemove(target);
    // A Baneling is gone with its attack.
    if (UnitIsAlive(u)) {
        UnitTour_Look(UnitGetPosition(u), near + 1.5, middle, 0.0);
        UnitTour_Cue(i, 7);
        UnitKill(u);
        Wait(utDeath[i], c_timeReal);
    }
    UnitTour_Cue(i, 8);
    // Some don't die, and would stand in the next one's frame.
    UnitRemove(u);
    if (needed != null) {
        UnitRemove(needed);
    }
    if (utPowered[i]) {
        UnitRemove(pylon);
    }
    CameraSetValue(1, c_cameraValueYaw, 90.0, 0.0, -1, 10.0);
    if (utSkin[i] != "") {
        PlayerApplySkin(1, utSkin[i], false);
    }
    // Longer than a poll, so the end's Cue is noted before the next unit's.
    Wait(0.4, c_timeReal);
}

bool UnitTour_Run(bool testConds, bool runActions) {
    int i;
    utBank = BankLoad("${UNIT_TOUR_BANK}", 1);
    if (utLighting != "") {
        GameSetLighting(utLighting, 0.0);
    }
    VisEnable(c_visTypeMask, false);
    VisEnable(c_visTypeFog, false);
    libNtve_gf_HideGameUI(false, PlayerGroupAll());
    UISetFrameVisible(PlayerGroupAll(), c_syncFrameTypeMenuBar, false);
    UISetFrameVisible(PlayerGroupAll(), c_syncFrameTypeErrorDisplayPanel, false);
    UISetFrameVisible(PlayerGroupAll(), c_syncFrameTypeAlertPanel, false);
    TriggerDebugOutputEnable(false);
    TriggerDebugWindowOpen(false);
    UISetCursorVisible(PlayerGroupAll(), false);
    PlayerSetColorIndex(1, ${options.teamColor ?? 1}, true);
    CameraLockInput(1, true);
    CameraApplyInfo(1, CameraInfoDefault(), 0.0, -1, 10.0, false);
    CameraSetValue(1, c_cameraValuePitch, 28.0, 0.0, -1, 10.0);
    UnitTour_Data();
    // The Host Adapter sizes and starts recording the window only once the game has loaded.
    Wait(12.0, c_timeReal);
    BankValueSetFromInt(utBank, "tour", "stop", 1);
    BankSave(utBank);
    Wait(3.0, c_timeReal);
    i = 0;
    while (i < utCount) {
        UnitTour_Film(i);
        i += 1;
    }
    BankValueSetFromInt(utBank, "tour", "stop", -1);
    BankSave(utBank);
    return true;
}

void ${UNIT_TOUR_INIT}() {
    TriggerAddEventMapInit(TriggerCreate("UnitTour_Run"));
}
`;
}

/** Where a unit's stills and clip are in the recording, in seconds. */
export type UnitCut = { readonly unit: number; readonly stills: Readonly<Partial<Record<(typeof UNIT_STILLS)[number], number>>>; readonly phases: readonly UnitPhase[]; readonly spans: readonly Span[] };

/** Seconds after a unit's first still each pose starts, as UnitTour_Film times them. */
const POSE_AT = { front: 0, side: POSE, back: 2 * POSE, stand: 3 * POSE + 0.25 } as const;

/**
 * Each filmed unit's cut, from its Cues: a still STILL_AFTER into each pose, and a clip of its
 * phases from `stand` on, each up to the next one's Cue. A unit whose Cues the watch missed, or that
 * was skipped, has no cut.
 */
export function unitCuts(units: readonly TourUnit[], timeline: VideoTimeline): UnitCut[] {
  return units.flatMap((_, unit) => {
    const at = (phase: UnitPhase) => timeline.cues.get(unitCue(unit, phase));
    const marks = UNIT_PHASES.slice(UNIT_PHASES.indexOf("stand"), UNIT_PHASES.indexOf("end") + 1).flatMap((phase) => {
      const time = at(phase);
      return time === undefined ? [] : [{ phase, time }];
    });
    // A watch held up notes a Cue late, or misses it, but never early: the earliest start any of the
    // poses gives is the true one, and the others follow from the script's own timing.
    const start = Math.min(...Object.entries(POSE_AT).map(([phase, after]) => (at(phase as UnitPhase) ?? Infinity) - after));
    if (marks.at(-1)?.phase !== "end" || marks[0]?.phase !== "stand") return [];
    const stills = Object.fromEntries(UNIT_STILLS.map((phase) => [phase, start + POSE_AT[phase as keyof typeof POSE_AT] + STILL_AFTER]));
    const spans = marks.slice(0, -1).map((mark, n) => ({ from: mark.time + PHASE_LEAD, to: marks[n + 1]!.time }));
    return [{ unit, stills, phases: marks.slice(0, -1).map((mark) => mark.phase), spans }];
  });
}

export type UnitTourRun = UnitTourOptions & {
  readonly units: readonly TourUnit[];
  /** The map it's filmed on: the effect tour's base, or one like it whose dependencies hold the units. */
  readonly base: string;
  readonly out: string;
  readonly log: (line: string) => void;
};

/** What a run filmed: each look's files, in `<out>`, and the looks it has none for. */
export type UnitTourResult = { readonly filmed: readonly string[]; readonly missing: readonly string[] };

/** Films `units` through the Editor Broker into `<out>/frames`, and cuts their stills and clips. */
export async function filmUnits(host: Host, { units, base, out, log, ...options }: UnitTourRun): Promise<UnitTourResult> {
  const script = unitTourScript(units, options);
  const framesDir = path.join(out, "frames");
  await rm(framesDir, { recursive: true, force: true });
  await mkdir(out, { recursive: true });
  await writeFile(path.join(out, "units.json"), `${JSON.stringify(units, null, 1)}\n`);
  const { end, logs } = await runCaptureTour(host, {
    source: base,
    label: "unit-tour",
    copy: { script: "own", bank: UNIT_TOUR_BANK, customScript: { id: UNIT_TOUR_SCRIPT_ID, script, init: UNIT_TOUR_INIT } },
    record: { width: 1600, fps: 30, quality: 0.9 },
    settings: { startSeconds: 450, pressSpaceAfterSeconds: 90 },
    outputDir: framesDir,
    log: (line) => log(`  ${line}`),
  });
  for (const line of formatRunLogReport(logs, "game logs")) log(`  ${line}`);
  if (end !== "done") log(`The tour ended early (${end}): only the units it reached are cut`);
  return cutUnits(out, log);
}

/** Cuts the stills (`stills/<look>-<pose>.jpg`) and clips (`clips/<look>.mp4`) of a filmed tour folder again, and writes its index.html. */
export async function cutUnits(out: string, log: (line: string) => void): Promise<UnitTourResult> {
  const units = JSON.parse(await readFile(path.join(out, "units.json"), "utf8")) as TourUnit[];
  const video = path.join(out, "frames", "video.mp4");
  const stops = path.join(out, "frames", VIDEO_STOPS_FILE);
  if (!existsSync(video) || !existsSync(stops)) throw new Error(`No recording in ${path.join(out, "frames")}`);
  for (const folder of ["stills", "clips"]) await rm(path.join(out, folder), { recursive: true, force: true });
  const cuts = unitCuts(units, parseVideoStops(await readFile(stops, "utf8")));
  const { made } = await cutEach(
    cuts,
    async (cut) => {
      const name = lookName(units[cut.unit]!);
      for (const [pose, seconds] of Object.entries(cut.stills)) await posterFrame(video, seconds, path.join(out, "stills", `${name}-${pose}.jpg`));
      await encodeClip(video, cut.spans, path.join(out, "clips", `${name}.mp4`), "master");
      return cut;
    },
    { jobs: 3, onFailed: ({ cut, reason }) => log(`${lookName(units[cut.unit]!)}: couldn't be cut: ${reason}`) },
  );
  const filmed = made.map((cut) => lookName(units[cut.unit]!));
  const missing = units.map(lookName).filter((name) => !filmed.includes(name));
  await writeFile(path.join(out, "index.html"), unitIndex(units, made, missing));
  return { filmed, missing };
}

const html = (text: string): string => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** The tour's contact sheet: a row a look, its stills and its clip. */
function unitIndex(units: readonly TourUnit[], cuts: readonly UnitCut[], missing: readonly string[]): string {
  const rows = cuts.map((cut) => {
    const name = html(lookName(units[cut.unit]!));
    const stills = Object.keys(cut.stills).map((pose) => `<img loading="lazy" src="stills/${name}-${pose}.jpg" alt="${pose}">`);
    return `<section><h2>${name}</h2><p>${cut.phases.join(", ")}</p><div>${stills.join("")}<video src="clips/${name}.mp4" controls loop muted playsinline preload="none"></video></div></section>`;
  });
  return `<!doctype html><meta charset="utf-8"><title>Unit tour</title>
<style>body{font:14px system-ui;background:#222;color:#ddd;margin:16px}h2{font-size:14px;margin:16px 0 2px}p{margin:0 0 6px;color:#999}div{display:flex;gap:6px;flex-wrap:wrap}img,video{width:400px;display:block}</style>
<h1>Unit tour</h1>${missing.length ? `<p>Not filmed: ${html(missing.join(", "))}</p>` : ""}
${rows.join("\n")}
`;
}
