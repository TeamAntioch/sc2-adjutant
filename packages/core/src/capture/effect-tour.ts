// The effect tour: films the game's effect models (Assets/Effects) in the game itself, for an
// effects gallery (sc2-asset-catalog docs/effects-gallery.md). A batch map holds one CModel per
// effect file and a script that, for each effect in turn, attaches it to a host unit on a pad,
// films its Birth, its Stand, the host moving (do its particles trail?), a plain Destroy (do they
// linger?) and its Death, and announces each frame in bank "FxTour" for the Host Adapter's capture
// to screenshot. A renderer can't show this: Blender and WhiteoutFlakes draw no particles.
//
// Each effect's timing comes from its own animations and its framing from its bounds, both read
// from the .m3 (catalog/m3-sequences.ts, m3-footprint.ts). Where it is attached, and whether it is
// moved fast, comes from where the game attaches it (data/effect-sites.json, scripts/build-effect-sites.mjs).
// When it is recorded, the script Cues each event its clip is cut by (effect-video.ts). Below the
// script, the batches' lifecycle: making their maps, filming them, and cutting their recordings;
// cli/effect-tour.ts parses the command's arguments.

import { constants as fsConstants, existsSync } from "node:fs";
import { cp, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";

import { readM3Footprint } from "../catalog/m3-footprint.js";
import { type M3Sequence, readM3Sequences } from "../catalog/m3-sequences.js";
import { readM3TexturePaths } from "../catalog/m3-textures.js";
import { formatRunLogReport } from "../host/game-run-report.js";
import type { Host } from "../host/host.js";
import { withCustomScript } from "../triggers/custom-script.js";
import { PLAYER_CAMERA } from "./area-tour.js";
import { galaxyString } from "./capture-copy.js";
import { VIDEO_STOPS_FILE } from "./capture-tour.js";
import { parseVideoStops, runCaptureTour } from "./capture-tour-run.js";
import { type ClipSpan, cutEffect, type CutOptions, effectCut, effectSegments, type EffectVideoResult } from "./effect-video.js";
import { cutEach } from "./video-cut.js";

/** The bank the effect tour saves, with int key `stop`. */
export const EFFECT_TOUR_BANK = "FxTour";
/** The tour's Custom Script element and its init function. */
export const EFFECT_TOUR_SCRIPT_ID = "F7700001";
export const EFFECT_TOUR_INIT = "FxTour_Init";

type Vec3 = readonly [number, number, number];

/**
 * Where the game attaches an effect model, from data/effect-sites.json: the site most of its uses
 * name (null when nothing says; `guessed` from its CModel parents, ImpactFX or LaunchFX, with no
 * use), whether it is a missile and how many ribbons it has.
 */
export type EffectPlacement = { readonly site: string | null; readonly guessed?: boolean; readonly missile?: boolean; readonly ribbons?: number };

/** One effect model to film: its storage path, its animations, its bounds (cells, in its own frame) and where the game attaches it. */
export type TourEffect = {
  readonly file: string;
  readonly sequences: readonly M3Sequence[];
  readonly min: Vec3;
  readonly max: Vec3;
  readonly placement?: EffectPlacement;
};

/** The host model's attachment points, each with its height above the host's origin in the bind pose (data/effect-sites.json `hosts`). */
export type HostSites = Readonly<Record<string, number>>;

/** What a frame shows. */
export type EffectShotLabel = "birth" | "stand" | "moving" | "after-destroy" | "death";

/** A frame the tour takes: its stop number (the bank's `stop`, and the frame's file name), the effect and what it shows. */
export type EffectShot = { readonly stop: number; readonly effect: number; readonly file: string; readonly label: EffectShotLabel };

/** What happens to an effect that its clip is cut by: the attach, the host's move starting and ending, the plain Destroy, and Death played on the fresh copy. */
export const EFFECT_EVENTS = ["attach", "move-start", "move-end", "destroy", "death"] as const;
export type EffectEvent = (typeof EFFECT_EVENTS)[number];

/**
 * A Cue the tour saves just before an event, when it is recorded: its number (the bank's `cue`, and
 * `c<cue>` on the video's timeline), the effect and the event. Cues 1 to the batch's count of effects
 * are the effects' resets, the bare pad before each; the events' are numbered on from there.
 */
export type EffectCue = { readonly cue: number; readonly effect: number; readonly event: EffectEvent };

/** How one effect is filmed: seconds of game time, and the camera. Zero skips a part. */
export type EffectPlan = {
  /** Half its Birth, when the birth frame is taken; then the rest of it. */
  readonly birth: number;
  /** Into Stand when the stand frame is taken. */
  readonly standShot: number;
  /** Whether Stand loops; one that plays once is filmed half way through (`standShot` is half of it). */
  readonly standLoops: boolean;
  /** How long the host moves before the moving frame; 0 for an effect too short to move. */
  readonly move: number;
  /** How far it moves in that time, in cells. */
  readonly moveCells: number;
  /**
   * Moved fast, turned to face the way it goes: a missile, or a model with ribbons, whose trail
   * forms only at a missile's speed. The camera pulls back to `moveDistance` and follows.
   */
  readonly fast: boolean;
  /** The camera's distance while it moves. */
  readonly moveDistance: number;
  /** How far the host gets from the pad before the camera follows it, in cells: a quarter of the frame's width, so a trail has the rest behind it. */
  readonly lead: number;
  /** The host's attachment point it is attached at. */
  readonly site: string;
  /** Whether the host is hidden: a missile or a model with ribbons, which the host stands in the way of. */
  readonly hideHost: boolean;
  /** Half its Death, when the death frame is taken; 0 when it has none. */
  readonly death: number;
  /**
   * An animation to play as soon as it's made: the only one a model has when it has neither Birth
   * nor Stand (an impact with only Death), which the game's bracket wouldn't play; "" for none.
   */
  readonly play: string;
  /**
   * A loop to play as Birth ends, for a model with Birth whose loop isn't named Stand (`GLstand`),
   * which the bracket wouldn't play; "" for none. The stand frame is taken that far into it.
   */
  readonly loop: string;
  /** The camera: distance (cells) and the height it looks at, above the pad. */
  readonly distance: number;
  readonly height: number;
  /** Each frame's stop, 0 when the frame isn't taken. */
  readonly stops: Readonly<Record<EffectShotLabel, number>>;
};

/** The camera's pitch: three quarters from above, as effects are seen in play but with more of their height. */
export const EFFECT_PITCH = 40;
/** How much more than the effect's bounds the frame holds: bounds seldom cover all the particles. */
export const FRAME_MARGIN = 1.3;
/** The closest and farthest the camera goes. */
const MIN_DISTANCE = 6;
const MAX_DISTANCE = 70;
/** The longest wait into a part: a 30 s Birth is filmed 4 s in. */
const MAX_PART = 4;
/** An animation under this long is a flash; one this long or longer has time to move in. */
const MOVE_MIN = 1.5;
/** A fast move: cells a second, near a slow missile's (a Phoenix's is 15, a Stalker's 10), for how long. */
export const FAST_SPEED = 10;
export const FAST_MOVE = 2;
/** The closest the camera is while a fast move films a trail. */
const FAST_DISTANCE = 12;
/** The site every host has, and the one a site the host lacks falls back to. */
const ORIGIN = "Ref_Origin";
const CENTER = "Ref_Center";

/**
 * Where to attach an effect on the host: a missile at Ref_Center, as it flies round its own centre;
 * else the site the game attaches it at, guessed or not; Ref_Origin when nothing says. A site the
 * host lacks is Ref_Center. `hostSites` unset doesn't check.
 */
export function attachSite(placement: EffectPlacement | undefined, hostSites?: HostSites): string {
  const wanted = placement?.missile ? CENTER : (placement?.site ?? ORIGIN);
  if (!hostSites || wanted === ORIGIN || wanted in hostSites) return wanted;
  return CENTER in hostSites ? CENTER : ORIGIN;
}

/**
 * How high a site is on the host, for framing: its bind-pose height, but no lower than Ref_Center
 * for a raised one, since a weapon bone rests at the feet in the bind pose (the Marine's) and is
 * held up in Stand.
 */
function siteHeight(site: string, hostSites?: HostSites): number {
  if (site === ORIGIN || !hostSites) return 0;
  return Math.max(hostSites[site] ?? 0, hostSites[CENTER] ?? 0);
}

const animation = (sequences: readonly M3Sequence[], name: string): M3Sequence | undefined =>
  sequences.find((sequence) => sequence.name.toLowerCase() === name.toLowerCase()) ?? sequences.find((sequence) => sequence.name.toLowerCase().startsWith(`${name.toLowerCase()} `));

/** A model's loop when it has no Stand: its first looping animation not named Birth or Death (`GLstand`). */
const otherLoop = (sequences: readonly M3Sequence[]): M3Sequence | undefined =>
  sequences.find((sequence) => sequence.looping && !/^(birth|death)( |$)/i.test(sequence.name));

const round = (value: number): number => Math.round(value * 100) / 100;

/**
 * Plans one effect: which frames it gets and when. The game plays a generic model actor's
 * animations as a bracket, Birth, then Stand (looping), then Death once the bracket is stopped,
 * so the plan follows the animations the file has:
 * - `birth` half way through Birth, when it has one;
 * - `stand` a second into a looping Stand, or half way through one that plays once (a one-shot);
 * - `moving` after the host has moved sideways for a second, when Stand loops or lasts long enough;
 * - `after-destroy` half a second after a plain Destroy, which shows particles left in the world;
 * - `death` half way through Death, on a fresh copy whose bracket is stopped, when it has one.
 * A model with no Stand that loops under another name (`GLstand`) has that loop played instead:
 * as Birth ends, or at once when it has no Birth either.
 * It is attached where the game attaches it (attachSite), and the camera looks at that point. A
 * missile or a model with ribbons moves fast (FAST_SPEED for FAST_MOVE seconds) with the camera
 * pulled back and following, so a trail has room to form, and its host hidden, which would stand
 * in its way.
 * `firstStop` is the first stop number; the plan numbers its frames on from it.
 */
export function planEffect(effect: TourEffect, firstStop: number, hostSites?: HostSites): EffectPlan {
  const birth = animation(effect.sequences, "Birth");
  const named = animation(effect.sequences, "Stand");
  const other = named ? undefined : otherLoop(effect.sequences);
  const stand = named ?? other ?? (birth ? undefined : effect.sequences[0]);
  const play = !birth && !named && stand ? stand.name : "";
  const loop = birth && other ? other.name : "";
  // A model whose only animation is Death plays it at once: no second copy for a death frame.
  const death = play && play === animation(effect.sequences, "Death")?.name ? undefined : animation(effect.sequences, "Death");
  const standSeconds = stand ? stand.durationMs / 1000 : 0;
  const looping = stand?.looping ?? true;
  const standShot = round(looping ? Math.min(1, Math.max(standSeconds / 2, 0.25)) : Math.min(MAX_PART, Math.max(standSeconds / 2, 0.1)));
  const moves = looping || standSeconds - standShot >= MOVE_MIN;
  const [x0, y0, z0] = effect.min;
  const [x1, y1, z1] = effect.max;
  // Framed as a sphere round its bounds, on the pad: SC2 models stand on their origin.
  const radius = Math.max(0.5, Math.hypot(x1 - x0, y1 - y0, z1 - z0) / 2);
  const halfFov = ((PLAYER_CAMERA.fov / 2) * Math.PI) / 180;
  const distance = round(Math.min(MAX_DISTANCE, Math.max(MIN_DISTANCE, (radius * FRAME_MARGIN) / Math.tan(halfFov))));
  const labels: EffectShotLabel[] = [...(birth ? (["birth"] as const) : []), "stand", ...(moves ? (["moving"] as const) : []), "after-destroy", ...(death ? (["death"] as const) : [])];
  const stops = { birth: 0, stand: 0, moving: 0, "after-destroy": 0, death: 0 };
  labels.forEach((label, n) => (stops[label] = firstStop + n));
  const hideHost = Boolean(effect.placement?.missile || effect.placement?.ribbons);
  const fast = moves && hideHost;
  const moveDistance = fast ? Math.max(distance, FAST_DISTANCE) : distance;
  const site = attachSite(effect.placement, hostSites);
  return {
    birth: birth ? round(Math.min(MAX_PART, birth.durationMs / 2000)) : 0,
    standShot,
    standLoops: looping,
    move: fast ? FAST_MOVE : moves ? 1 : 0,
    // Slow, a quarter of the frame's width, so the host stays in view: the frame is about 0.84 × distance wide.
    moveCells: fast ? FAST_SPEED * FAST_MOVE : moves ? round(Math.min(12, Math.max(1, distance * 0.21))) : 0,
    fast,
    moveDistance,
    lead: moves ? round(moveDistance * 0.21) : 0,
    site,
    hideHost,
    death: death ? round(Math.min(MAX_PART, Math.max(death.durationMs / 2000, 0.1))) : 0,
    play,
    loop,
    distance,
    // The effect's middle, above the site it's attached at; never below the ground.
    height: round(Math.max(0, siteHeight(site, hostSites) + Math.min((z0 + z1) / 2, radius))),
    stops,
  };
}

/** A batch of effects planned for one map: each effect's CModel id, its plan, every frame in stop order and every event's Cue in order. */
export type EffectBatch = {
  readonly effects: readonly TourEffect[];
  readonly ids: readonly string[];
  readonly plans: readonly EffectPlan[];
  readonly shots: readonly EffectShot[];
  readonly cues: readonly EffectCue[];
};

/** The map-local CModel id of a batch's `n`th effect. */
export const effectModelId = (n: number): string => `FxTour${String(n + 1).padStart(4, "0")}`;

/** The events a plan has: the move only when the host moves, Death only when it has one. */
const planEvents = (plan: EffectPlan): EffectEvent[] => EFFECT_EVENTS.filter((event) => (event.startsWith("move") ? plan.move > 0 : event === "death" ? plan.death > 0 : true));

/** Plans a batch: its effects' plans, numbered from stop 1, attached at the host's `hostSites`, and their events' Cues, numbered on from the resets'. */
export function planEffectBatch(effects: readonly TourEffect[], hostSites?: HostSites): EffectBatch {
  if (effects.length === 0) throw new Error("An effect tour needs at least one effect");
  let next = 1;
  const plans = effects.map((effect) => {
    const plan = planEffect(effect, next, hostSites);
    next += Object.values(plan.stops).filter((stop) => stop > 0).length;
    return plan;
  });
  if (next - 1 > 9999) throw new Error(`An effect tour's frames are numbered in 4 digits; this batch has ${next - 1}: split it`);
  const shots = plans
    .flatMap((plan, effect) => (Object.entries(plan.stops) as [EffectShotLabel, number][]).filter(([, stop]) => stop > 0).map(([label, stop]) => ({ stop, effect, file: effects[effect]!.file, label })))
    .sort((a, b) => a.stop - b.stop);
  let cue = effects.length;
  const cues = plans.flatMap((plan, effect) => planEvents(plan).map((event) => ({ cue: ++cue, effect, event })));
  return { effects, ids: effects.map((_, n) => effectModelId(n)), plans, shots, cues };
}

/**
 * The script's own waits, in seconds, which batchSeconds reckons from too: before the first effect
 * (real; longer when recorded, for the recording to start), on the bare pad before each attach
 * (real; longer when recorded), before each frame's stop is saved (real), after a plain Destroy
 * (game), and the death copy's past its Birth (game). No cut is reckoned from them: each event is
 * Cued (effectCut).
 */
const WAIT = { start: 3, startRecorded: 12, pad: 0.5, padRecorded: 1, shot: 0.25, destroy: 0.5, deathSettle: 0.75 } as const;

/**
 * About how long a batch takes in game, in seconds, after the game starts: the script's waits. The
 * game's waits run at real speed in Test Document: the test batch (2026-11-23) took 143 s against
 * 117 planned.
 */
export function batchSeconds(batch: EffectBatch, options: Pick<EffectTourOptions, "hold" | "video"> = {}): number {
  const frame = WAIT.shot + (options.hold ?? DEFAULT_HOLD);
  const pad = options.video ? WAIT.padRecorded : WAIT.pad;
  const effect = (plan: EffectPlan): number =>
    pad +
    plan.birth * 2 +
    plan.standShot +
    plan.move +
    WAIT.destroy +
    (plan.death ? pad + plan.birth * 2 + WAIT.deathSettle + plan.death : 0) +
    Object.values(plan.stops).filter((stop) => stop > 0).length * frame;
  return Math.round((options.video ? WAIT.startRecorded : WAIT.start) + batch.plans.reduce((sum, plan) => sum + effect(plan), 0));
}

/** `--batches`: one batch (`3`) or a range (`3-5`); every batch when unset. */
export function batchRange(range: string | undefined): [number, number] {
  if (range === undefined) return [1, Infinity];
  const match = /^(\d+)(?:-(\d+))?$/.exec(range);
  if (!match || Number(match[1]) < 1 || (match[2] !== undefined && Number(match[2]) < Number(match[1]))) {
    throw new Error(`--batches takes one batch (3) or a range (3-5), not ${JSON.stringify(range)}`);
  }
  return [Number(match[1]), Number(match[2] ?? match[1])];
}

/** The map-local ModelData: one CModel per effect file. */
export function effectModelData(batch: EffectBatch): string {
  const models = batch.effects.map((effect, n) => `    <CModel id="${batch.ids[n]}" parent="FX">\n        <Model value="${effect.file.replace(/\//g, "\\")}"/>\n    </CModel>`);
  return `<?xml version="1.0" encoding="utf-8"?>\n<Catalog>\n${models.join("\n")}\n</Catalog>\n`;
}

/** Seconds of real time each frame is held for the screenshot, by default. */
export const DEFAULT_HOLD = 1.5;

export type EffectTourOptions = {
  /** Where on the map the pad is, in cells. */
  readonly pad?: readonly [number, number];
  /** The unit the effects are attached to; a Marine by default, which also shows the scale of those it isn't hidden for. */
  readonly host?: string;
  /** The host player's colour index, for the parts that take team colour; 8 (light pink) by default. */
  readonly teamColor?: number;
  /** The Light the batch is filmed in; the tileset's own when unset. */
  readonly lighting?: string;
  /** Seconds of real time each frame is held for the screenshot. */
  readonly hold?: number;
  /**
   * Hold the game still while a frame is taken (Set Global Time Scale 0). Off by default: in the
   * test run (2026-11-23) the game wrote no bank while held, so the capture missed 15 of 38 frames.
   */
  readonly freeze?: boolean;
  /**
   * The capture records video as well: once the pad is reset for an effect, the tour saves int key
   * `cue` (the effect's number from 1), which the watch notes as a Cue in the video's timeline, and
   * attaches the effect a second later, so the frames of a burst over before any screenshot can
   * be found in it (effect-video.ts). It waits 12 s before the first effect, not 3, for the
   * recording to start.
   */
  readonly video?: boolean;
};

/** An animation's name as an actor message's anim props: its words joined by commas (`GLstand 01` is `GLstand,01`). */
const animProps = (name: string): string => name.trim().split(/\s+/).filter(Boolean).join(",");

const fx = (value: number): string => (Number.isInteger(value) ? `${value}.0` : String(value));

/**
 * The batch's Galaxy: hide the UI, make the host, then film each effect in turn on the pad. Each
 * frame is announced by saving bank "FxTour" with key `stop`, held for the screenshot, and the
 * tour ends with stop -1. Waits for animations are in game time, waits for screenshots in real time.
 */
export function effectTourScript(batch: EffectBatch, options: EffectTourOptions = {}): string {
  const [px, py] = options.pad ?? [128, 128];
  const host = options.host ?? "Marine";
  const n = batch.effects.length;
  const freeze = options.freeze ?? false;
  const data = batch.plans.map((plan, i) =>
    [
      `    fxModel[${i}] = ${galaxyString(batch.ids[i]!)}; fxPlay[${i}] = ${galaxyString(plan.play)}; fxLoop[${i}] = ${galaxyString(animProps(plan.loop))};`,
      `fxSite[${i}] = ${galaxyString(plan.site)}; fxFast[${i}] = ${plan.fast ? "true" : "false"}; fxHide[${i}] = ${plan.hideHost ? "true" : "false"};`,
      `fxBirth[${i}] = ${fx(plan.birth)}; fxStand[${i}] = ${fx(plan.standShot)}; fxMove[${i}] = ${fx(plan.move)}; fxMoveCells[${i}] = ${fx(plan.moveCells)}; fxDeath[${i}] = ${fx(plan.death)};`,
      `fxDistance[${i}] = ${fx(plan.distance)}; fxHeight[${i}] = ${fx(plan.height)}; fxMoveDistance[${i}] = ${fx(plan.moveDistance)}; fxLead[${i}] = ${fx(plan.lead)};`,
      `fxShot[${i}][0] = ${plan.stops.birth}; fxShot[${i}][1] = ${plan.stops.stand}; fxShot[${i}][2] = ${plan.stops.moving}; fxShot[${i}][3] = ${plan.stops["after-destroy"]}; fxShot[${i}][4] = ${plan.stops.death};`,
      EFFECT_EVENTS.map((event, k) => `fxCue[${i}][${k}] = ${batch.cues.find((cue) => cue.effect === i && cue.event === event)?.cue ?? 0};`).join(" "),
    ].join(" "),
  );
  return `// Effect tour (generated by npm run effect-tour): films each effect model on a pad and announces
// each frame by saving bank "${EFFECT_TOUR_BANK}" with key "stop", for an outside watcher to screenshot.
include "TriggerLibs/NativeLib"
const int fxCount = ${n};
const fixed fxHold = ${fx(options.hold ?? DEFAULT_HOLD)};
const bool fxFreeze = ${freeze ? "true" : "false"};
const bool fxVideo = ${options.video ? "true" : "false"};
const string fxLighting = ${galaxyString(options.lighting ?? "")};
string[fxCount] fxModel;
string[fxCount] fxPlay;
string[fxCount] fxLoop;
string[fxCount] fxSite;
bool[fxCount] fxFast;
bool[fxCount] fxHide;
fixed[fxCount] fxMoveDistance;
fixed[fxCount] fxLead;
fixed[fxCount] fxBirth;
fixed[fxCount] fxStand;
fixed[fxCount] fxMove;
fixed[fxCount] fxMoveCells;
fixed[fxCount] fxDeath;
fixed[fxCount] fxDistance;
fixed[fxCount] fxHeight;
int[fxCount][5] fxShot;
int[fxCount][5] fxCue;
bank fxBank;
unit fxHost;
point fxPad;

void FxTour_Data() {
${data.join("\n")}
}

// Saves a Cue just before something its clip is cut by (none when cue is 0), for the watch to note
// on the recording's timeline: only when the tour is recorded.
// Two tests, not one: the Editor refuses !fxVideo, a const, joined to another with || ("Expected a
// boolean expression").
void FxTour_Cue(int cue) {
    if (!fxVideo) {
        return;
    }
    if (cue <= 0) {
        return;
    }
    BankValueSetFromInt(fxBank, "tour", "cue", cue);
    BankSave(fxBank);
}

// Announces a frame (none when stop is 0): holds the game still, clears messages, saves the bank,
// and holds the frame for the screenshot.
void FxTour_Shot(int stop) {
    if (stop <= 0) {
        return;
    }
    if (fxFreeze) {
        GameSetGlobalTimeScale(0.0);
    }
    UIClearMessages(PlayerGroupAll(), c_messageAreaAll);
    Wait(${fx(WAIT.shot)}, c_timeReal);
    BankValueSetFromInt(fxBank, "tour", "stop", stop);
    BankSave(fxBank);
    Wait(fxHold, c_timeReal);
    if (fxFreeze) {
        GameSetGlobalTimeScale(1.0);
    }
}

// Puts the host back on the pad, hidden or not, clears every particle left over, and points the camera.
// With cue, Cues the bare pad: the effect's segment of the recording starts there.
void FxTour_Reset(int i, bool cue) {
    if (fxHide[i]) {
        ActorSend(libNtve_gf_MainActorofUnit(fxHost), libNtve_gf_SetOpacity(0.0, 0.0));
    } else {
        ActorSend(libNtve_gf_MainActorofUnit(fxHost), libNtve_gf_SetOpacity(1.0, 0.0));
    }
    ActorWorldParticleFXDestroy();
    UnitSetPosition(fxHost, fxPad, false);
    UnitSetFacing(fxHost, 270.0, 0.0);
    CameraSetValue(1, c_cameraValueDistance, fxDistance[i], 0.0, -1, 10.0);
    CameraSetValue(1, c_cameraValueHeightOffset, fxHeight[i], 0.0, -1, 10.0);
    CameraPan(1, fxPad, 0.0, -1, 10.0, false);
    if (fxVideo) {
        // Long enough on the bare pad that a clip opening before the attach's Cue, noted late,
        // still starts on it.
        if (cue) {
            FxTour_Cue(i + 1);
        }
        Wait(${fx(WAIT.padRecorded)}, c_timeReal);
    } else {
        Wait(${fx(WAIT.pad)}, c_timeReal);
    }
}

void FxTour_Film(int i) {
    actor fx;
    fixed step;
    fixed moved;
    FxTour_Reset(i, true);
    FxTour_Cue(fxCue[i][0]);
    fx = libNtve_gf_AttachModelToUnit(fxHost, fxModel[i], fxSite[i]);
    if (fxPlay[i] != "") {
        ActorSend(fx, "AnimPlay FxTour " + fxPlay[i]);
    }
    if (fxBirth[i] > 0.0) {
        Wait(fxBirth[i], c_timeGame);
        FxTour_Shot(fxShot[i][0]);
        Wait(fxBirth[i], c_timeGame);
    }
    if (fxLoop[i] != "") {
        // A loop not named Stand, which the bracket doesn't play after Birth.
        ActorSend(fx, "AnimPlay FxTour " + fxLoop[i] + " PlayForever");
    }
    Wait(fxStand[i], c_timeGame);
    FxTour_Shot(fxShot[i][1]);
    if (fxMove[i] > 0.0) {
        if (fxFast[i]) {
            // A missile flies facing the way it goes; the camera pulls back for its trail.
            UnitSetFacing(fxHost, 0.0, 0.0);
            CameraSetValue(1, c_cameraValueDistance, fxMoveDistance[i], 0.5, -1, 10.0);
        }
        // Moved a step each game loop, the art blended between, so the effect sees a smooth move.
        // Once the host is a quarter of the frame from the pad the camera follows it, the trail behind.
        step = fxMoveCells[i] / (fxMove[i] * 16.0);
        moved = 0.0;
        FxTour_Cue(fxCue[i][1]);
        while (moved < fxMoveCells[i]) {
            moved += step;
            UnitSetPosition(fxHost, PointWithOffset(fxPad, moved, 0.0), true);
            if (moved > fxLead[i]) {
                CameraPan(1, PointWithOffset(fxPad, moved - fxLead[i], 0.0), 0.0625, -1, 10.0, false);
            }
            Wait(0.0625, c_timeGame);
        }
        FxTour_Cue(fxCue[i][2]);
        FxTour_Shot(fxShot[i][2]);
    }
    FxTour_Cue(fxCue[i][3]);
    ActorSend(fx, "Destroy");
    Wait(${fx(WAIT.destroy)}, c_timeGame);
    FxTour_Shot(fxShot[i][3]);
    if (fxDeath[i] > 0.0) {
        FxTour_Reset(i, false);
        fx = libNtve_gf_AttachModelToUnit(fxHost, fxModel[i], fxSite[i]);
        Wait(fxBirth[i] * 2.0 + ${fx(WAIT.deathSettle)}, c_timeGame);
        // Played outright: stopping the bracket of the generic actor this makes removes it at once.
        FxTour_Cue(fxCue[i][4]);
        ActorSend(fx, "AnimPlay FxTour Death");
        Wait(fxDeath[i], c_timeGame);
        FxTour_Shot(fxShot[i][4]);
        ActorSend(fx, "Destroy Immediate");
    }
}

bool FxTour_Run(bool testConds, bool runActions) {
    int i;
    fxBank = BankLoad("${EFFECT_TOUR_BANK}", 1);
    fxPad = Point(${fx(px)}, ${fx(py)});
    if (fxLighting != "") {
        GameSetLighting(fxLighting, 0.0);
    }
    VisEnable(c_visTypeMask, false);
    VisEnable(c_visTypeFog, false);
    libNtve_gf_HideGameUI(false, PlayerGroupAll());
    UISetFrameVisible(PlayerGroupAll(), c_syncFrameTypeMenuBar, false);
    UISetFrameVisible(PlayerGroupAll(), c_syncFrameTypeErrorDisplayPanel, false);
    TriggerDebugOutputEnable(false);
    TriggerDebugWindowOpen(false);
    UISetCursorVisible(PlayerGroupAll(), false);
    PlayerSetColorIndex(1, ${options.teamColor ?? 8}, true);
    UnitCreate(1, ${galaxyString(host)}, c_unitCreateIgnorePlacement, 1, fxPad, 270.0);
    fxHost = UnitLastCreated();
    UnitSetState(fxHost, c_unitStateInvulnerable, true);
    UnitSetState(fxHost, c_unitStateSelectable, false);
    CameraLockInput(1, true);
    CameraApplyInfo(1, CameraInfoDefault(), 0.0, -1, 10.0, false);
    CameraSetValue(1, c_cameraValuePitch, ${fx(EFFECT_PITCH)}, 0.0, -1, 10.0);
    FxTour_Data();
    // Recording, the Host Adapter can resize and start recording the window only once the game has
    // loaded: a longer wait, so the first effect is filmed.
    if (fxVideo) {
        Wait(${fx(WAIT.startRecorded)}, c_timeReal);
    } else {
        Wait(${fx(WAIT.start)}, c_timeReal);
    }
    i = 0;
    while (i < fxCount) {
        FxTour_Film(i);
        i += 1;
    }
    BankValueSetFromInt(fxBank, "tour", "stop", -1);
    BankSave(fxBank);
    return true;
}

void ${EFFECT_TOUR_INIT}() {
    TriggerAddEventMapInit(TriggerCreate("FxTour_Run"));
}
`;
}

// A tour's batches, from making their maps to cutting their recordings. `make` writes each batch's
// map and manifest.json into <out>/batch-NN/; `capture` films each one through the Editor Broker
// into its frames/ and writes its index.html, a contact sheet, once it is filmed to its end; `pick`
// cuts a batch's recording again in place, and `recut` into a new folder. A clip that couldn't be
// cut leaves no file, is listed under its manifest's `failedCuts`, and is among the run's failures,
// which the caller reports (failureLines).

/** Core's data/effect-sites.json: where the game attaches each effect, and the hosts' attachment points. */
type EffectSites = { readonly hosts: Readonly<Record<string, { readonly model: string; readonly sites: HostSites }>>; readonly effects: Readonly<Record<string, EffectPlacement>> };
const effectSites = async (): Promise<EffectSites> => JSON.parse(await readFile(new URL("../../data/effect-sites.json", import.meta.url), "utf8")) as EffectSites;
/** The tour's host, a Marine: its attachment points, which each effect's site is checked against. */
const marineSites = async (): Promise<HostSites> => (await effectSites()).hosts["Marine"]!.sites;

/** The first dozen of `names`, for a message, with an ellipsis when there are more. */
const someOf = (names: readonly string[]): string => `${names.slice(0, 12).join(", ")}${names.length > 12 ? ", …" : ""}`;

/** A frame's file in a batch's frames/: its stop, in four digits. */
const frameFile = (shot: EffectShot): string => `${String(shot.stop).padStart(4, "0")}.jpg`;

/** A --placements file's placements by lower-cased path; throws on one whose model isn't among `models`. */
export function folderPlacements(text: string, models: readonly string[]): Map<string, EffectPlacement> {
  const { effects } = JSON.parse(text) as Partial<Pick<EffectSites, "effects">>;
  if (!effects) throw new Error('A placements file holds {"effects": {<path>: {site, missile?, ribbons?}}}');
  const known = new Set(models.map((file) => file.toLowerCase()));
  const strangers = Object.keys(effects).filter((file) => !known.has(file.toLowerCase()));
  if (strangers.length) throw new Error(`Placed models not in the folder (${strangers.length}): ${someOf(strangers)}`);
  return new Map(Object.entries(effects).map(([file, placement]) => [file.toLowerCase(), placement]));
}

/** A file's storage path, from its last Assets/ folder on (a folder above can be called assets too), with forward slashes; undefined outside one. */
function storagePath(full: string): string | undefined {
  const slashed = full.replace(/\\/g, "/");
  const at = slashed.toLowerCase().lastIndexOf("/assets/");
  return at >= 0 ? slashed.slice(at + 1) : undefined;
}

/** Every file under `folder`, by its storage path from Assets/ on, lower-cased. */
async function storageFiles(folder: string): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  for (const entry of await readdir(folder, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const full = path.join(entry.parentPath, entry.name);
    const storage = storagePath(full);
    if (storage && !files.has(storage.toLowerCase())) files.set(storage.toLowerCase(), full);
  }
  return files;
}

/** One effect's clip as the manifest records it: the clip, its length, and the spans of frames/video.mp4 it keeps, joined in order. */
type ManifestCut = { readonly effect: number; readonly clip: string; readonly seconds: number; readonly spans: readonly ClipSpan[] };

/**
 * A batch's manifest.json. `make` writes its effects, frames and estimated seconds; `capture` adds
 * the hold it filmed with and, when recorded, the Cues its script saved, which its clips are cut by
 * (a batch recorded before the tour Cued each event has none); a cut adds each clip's spans and the
 * effects whose clips couldn't be cut.
 */
type Manifest = {
  readonly batch: number;
  readonly map: string;
  readonly effects: readonly TourEffect[];
  readonly shots: readonly EffectShot[];
  readonly seconds: number;
  readonly hold?: number;
  readonly cues?: readonly EffectCue[];
  readonly cuts?: readonly ManifestCut[];
  readonly failedCuts?: readonly number[];
};

/** An effect whose clip couldn't be cut, and why. `effect` counts from 0, as the manifest does. */
export type FailedCut = { readonly effect: number; readonly reason: string };
/** What cutting a batch came to: each clip cut, and each that couldn't be. */
type BatchCuts = { readonly videos: ReadonlyMap<number, EffectVideoResult>; readonly failed: readonly FailedCut[] };
/** The clips a run couldn't cut, by batch name. */
export type RunFailures = Map<string, readonly FailedCut[]>;

/** Where a run's progress goes, a line at a time. */
type Log = { readonly log: (line: string) => void };

/** The lines that say which clips a run couldn't cut, and how to cut them again (`again`); none when it cut them all. */
export function failureLines(failures: RunFailures, again: string): string[] {
  if (failures.size === 0) return [];
  const count = [...failures.values()].reduce((sum, each) => sum + each.length, 0);
  return [`${count} ${count === 1 ? "clip" : "clips"} couldn't be cut; ${again}:`, ...[...failures].flatMap(([name, failed]) => failed.map((each) => `  ${name} effect ${each.effect + 1}: ${each.reason}`))];
}

/** What `make` films: the game's effects from a folder of the install's files (`models`), or every effect model under `folder`, with its `placements` file. */
export type MakeBatches = Log & {
  readonly models?: string;
  readonly folder?: string;
  readonly placements?: string;
  /** The base map each batch map is a copy of. */
  readonly base: string;
  readonly out: string;
  /** Effects a batch. */
  readonly size: number;
  /** Only the effects whose paths this matches, case ignored. */
  readonly only?: string;
  /** Only the first this many. */
  readonly limit?: number;
};

/**
 * Writes the batch maps: each a copy of `base` with the tour's script, a CModel per effect and, from
 * a folder, the models and the textures they name; each with its manifest.json. Glazes are left
 * out: a glaze is a material laid on another model, and draws nothing alone.
 */
export async function makeBatches({ models, folder, placements: placementsFile, base, out, size, only, limit, log }: MakeBatches): Promise<void> {
  // A folder's models are imported into the maps; the game's are named by their storage path.
  const files = await storageFiles(folder ?? models!);
  const gameModels = folder
    ? [...files.entries()].filter(([key]) => key.startsWith("assets/effects/") && key.endsWith(".m3")).map(([, full]) => storagePath(full)!).sort()
    : (JSON.parse(await readFile(new URL("../../data/game-models.json", import.meta.url), "utf8")) as string[]);
  // A folder's models aren't the game's: no actor says where to attach them, so they go at Ref_Origin
  // unless a --placements file says otherwise.
  const placements = placementsFile
    ? folderPlacements(await readFile(placementsFile, "utf8"), gameModels)
    : new Map(folder ? [] : Object.entries((await effectSites()).effects).map(([file, placement]) => [file.toLowerCase(), placement]));
  const host = await marineSites();
  const effects: TourEffect[] = [];
  const missing: string[] = [];
  const unreadable: string[] = [];
  for (const file of gameModels) {
    // A folder's own spelling of the path is kept, so compared in lower case.
    if (!file.toLowerCase().startsWith("assets/effects/") || file.toLowerCase().startsWith("assets/effects/glaze/")) continue;
    if (only && !new RegExp(only, "i").test(file)) continue;
    const found = files.get(file.toLowerCase());
    if (!found) {
      missing.push(file);
      continue;
    }
    try {
      const data = new Uint8Array(await readFile(found));
      const { min, max } = readM3Footprint(data);
      const placement = placements.get(file.toLowerCase());
      effects.push({ file, sequences: readM3Sequences(data), min, max, ...(placement ? { placement } : {}) });
    } catch (error) {
      unreadable.push(`${file} (${(error as Error).message})`);
    }
  }
  const taken = limit ? effects.slice(0, limit) : effects;
  await mkdir(out, { recursive: true });
  let total = 0;
  let frames = 0;
  const missingTextures = new Set<string>();
  for (let b = 0; b * size < taken.length; b++) {
    const batch = planEffectBatch(taken.slice(b * size, (b + 1) * size), host);
    const name = `batch-${String(b + 1).padStart(2, "0")}`;
    const dir = path.join(out, name);
    const map = path.join(dir, `effect-tour-${String(b + 1).padStart(2, "0")}.SC2Map`);
    await rm(map, { recursive: true, force: true });
    await mkdir(dir, { recursive: true });
    await cp(base, map, { recursive: true });
    await rm(path.join(map, "MapScript.galaxy"), { force: true });
    await writeFile(path.join(map, "Triggers"), withCustomScript(undefined, EFFECT_TOUR_SCRIPT_ID, effectTourScript(batch), EFFECT_TOUR_INIT));
    await mkdir(path.join(map, "Base.SC2Data", "GameData"), { recursive: true });
    await writeFile(path.join(map, "Base.SC2Data", "GameData", "ModelData.xml"), effectModelData(batch));
    if (folder) {
      // Imported at the paths they're named by: the model's own, and each texture's as the model names it.
      for (const effect of batch.effects) {
        const source = files.get(effect.file.toLowerCase())!;
        await mkdir(path.dirname(path.join(map, effect.file)), { recursive: true });
        await cp(source, path.join(map, effect.file));
        for (const texture of readM3TexturePaths(new Uint8Array(await readFile(source)))) {
          const found = files.get(texture.replace(/\\/g, "/").toLowerCase());
          if (!found) {
            missingTextures.add(texture);
            continue;
          }
          const to = path.join(map, texture.replace(/\\/g, "/"));
          await mkdir(path.dirname(to), { recursive: true });
          await cp(found, to);
        }
      }
    }
    const seconds = batchSeconds(batch);
    const manifest: Manifest = { batch: b + 1, map, effects: batch.effects, shots: batch.shots, seconds };
    await writeFile(path.join(dir, "manifest.json"), `${JSON.stringify(manifest, null, 1)}\n`);
    total += seconds;
    frames += batch.shots.length;
    log(`${name}: ${batch.effects.length} effects, ${batch.shots.length} frames, about ${Math.ceil(seconds / 60)} min in game`);
  }
  if (folder && missingTextures.size) log(`Textures not in ${folder} (${missingTextures.size}): ${someOf([...missingTextures])}`);
  log(`${taken.length} effects, ${frames} frames in ${Math.ceil(taken.length / size)} batches, about ${Math.round(total / 60)} min in game plus 1–2 min to start each batch`);
  if (missing.length) log(`Not in ${models} (${missing.length}): ${someOf(missing)}`);
  if (unreadable.length) log(`Unreadable (${unreadable.length}): ${unreadable.join("; ")}`);
}

const html = (text: string): string => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** A batch's contact sheet: one row per effect, its frames in order, each labelled, then its clip and picked frames when it was recorded. */
function batchIndex(manifest: Manifest, framesDir: string, present: ReadonlySet<string>, videos: ReadonlyMap<number, EffectVideoResult> = new Map()): string {
  const dir = path.dirname(framesDir);
  const rel = (file: string) => html(path.relative(dir, file).split(path.sep).join("/"));
  const rows = manifest.effects.map((effect, n) => {
    const shots = manifest.shots.filter((shot) => shot.effect === n);
    const cells = shots.map((shot) => {
      const frame = frameFile(shot);
      return present.has(frame)
        ? `<figure><img loading="lazy" src="${html(path.basename(framesDir))}/${frame}"><figcaption>${shot.label}</figcaption></figure>`
        : `<figure class="missing"><div>no frame</div><figcaption>${shot.label}</figcaption></figure>`;
    });
    const anims = effect.sequences.map((sequence) => `${sequence.name} ${sequence.durationMs / 1000}s${sequence.looping ? "" : " once"}`).join(", ") || "no animations";
    const video = videos.get(n);
    const recorded = video
      ? `<div class="row"><figure><video src="${rel(video.clip)}" controls loop muted playsinline preload="none"></video><figcaption>clip</figcaption></figure>${video.peaks
          .map((peak) => `<figure><img loading="lazy" src="${rel(peak.file)}"><figcaption>+${peak.seconds.toFixed(2)} s</figcaption></figure>`)
          .join("")}${video.peaks.length ? "" : `<figure class="missing"><div>nothing new on screen</div><figcaption>video</figcaption></figure>`}</div>`
      : "";
    return `<section><h2>${html(effect.file.replace(/^Assets\/Effects\//, ""))}</h2><p>${html(anims)}</p><div class="row">${cells.join("")}</div>${recorded}</section>`;
  });
  return `<!doctype html><meta charset="utf-8"><title>Effect tour, batch ${manifest.batch}</title>
<style>body{font:14px system-ui;background:#222;color:#ddd;margin:16px}h2{font-size:14px;margin:16px 0 2px}p{margin:0 0 6px;color:#999}.row{display:flex;gap:6px;flex-wrap:wrap}figure{margin:0}img,video{width:320px;display:block}.row+.row{margin-top:6px}figcaption{font-size:12px;color:#aaa}.missing div{width:320px;height:180px;background:#400;display:grid;place-items:center}</style>
<h1>Effect tour, batch ${manifest.batch}</h1>
${rows.join("\n")}
`;
}

/** The batches of `out` from `from` to `to`, by folder name and number. */
async function batchesIn(out: string, from: number, to: number): Promise<string[]> {
  return (await readdir(out)).filter((name) => /^batch-\d+$/.test(name) && Number(name.slice(6)) >= from && Number(name.slice(6)) <= to).sort();
}

const readManifest = async (dir: string): Promise<Manifest> => JSON.parse(await readFile(path.join(dir, "manifest.json"), "utf8")) as Manifest;

/** The JPEG frames in `framesDir`, none when it isn't there. */
const framesIn = async (framesDir: string): Promise<Set<string>> => new Set(existsSync(framesDir) ? (await readdir(framesDir)).filter((file) => file.endsWith(".jpg")) : []);

export type CaptureSettings = Log & { readonly from: number; readonly to: number; readonly freeze: boolean; readonly video: boolean; readonly redo: boolean; readonly quitOtherGames: boolean };

/**
 * The recording's size, rate and HEVC quality: the stills' 1600x900, at 30 fps, at a quality that
 * keeps sparks and particles (at 0.5 they smeared away). Sizes: docs/reference/effect-tour.md.
 */
const VIDEO_SETTINGS = { width: 1600, fps: 30, quality: 0.9 } as const;

/**
 * Films each batch of `out` from `from` to `to` through the Editor Broker on `host`, into its
 * frames/, and, with `video`, cuts its recording. A batch filmed to its end gets its index.html,
 * which marks it done: a re-run skips it unless `redo`, and with `video` cuts again from its
 * recording the clips it couldn't cut before. Clips that couldn't be cut go into `failures`, by
 * batch, as the run goes.
 */
export async function captureBatches(out: string, host: Host, { from, to, freeze, video, redo, quitOtherGames, log }: CaptureSettings, failures: RunFailures): Promise<void> {
  for (const name of await batchesIn(out, from, to)) {
    const dir = path.join(out, name);
    const made = await readManifest(dir);
    const framesDir = path.join(dir, "frames");
    // A batch filmed to its end has its index; a frame or two the capture missed doesn't refilm it.
    if (!redo && existsSync(path.join(dir, "index.html"))) {
      if (video && made.failedCuts?.length) {
        // Filmed, but some of its clips couldn't be cut: the recording is there to cut them from.
        log(`${name}: already filmed, with ${made.failedCuts.length} clips not cut; cutting it again`);
        const { failed } = await pickBatch(dir, made, log);
        if (failed.length) failures.set(name, failed);
        continue;
      }
      log(`${name}: already filmed (${(await framesIn(framesDir)).size} of ${made.shots.length} frames), skipped`);
      continue;
    }
    // The batch's own map, wherever the folder now is.
    const map = path.join(dir, path.basename(made.map));
    // The broker's copy gets this run's script, in place of the one the batch was made with, so it
    // matches this run's options (--freeze, and --video's Cues); the batch's map is left as it was
    // made. The manifest records what this script holds and Cues, for the cut.
    const options: EffectTourOptions = { freeze, video };
    const batch = planEffectBatch(made.effects, await marineSites());
    const customScript = { id: EFFECT_TOUR_SCRIPT_ID, script: effectTourScript(batch, options), init: EFFECT_TOUR_INIT };
    // Filmed again: the Cues, clips and failed cuts of an earlier filming are gone with its frames/.
    const { cues: _, cuts: __, failedCuts: ___, ...rest } = made;
    const manifest: Manifest = { ...rest, hold: DEFAULT_HOLD, ...(video ? { cues: batch.cues } : {}) };
    await rm(framesDir, { recursive: true, force: true });
    // Written before filming, so a run that stops part way (cancelled, a failed launch) leaves its
    // recording the hold and Cues a later pick or recut cuts it by; written again with the cuts.
    await writeManifest(dir, manifest);
    const started = Date.now();
    log(`${name}: filming ${manifest.effects.length} effects, ${manifest.shots.length} frames (about ${Math.ceil(batchSeconds(batch, options) / 60)} min once the game is up)`);
    const { frames, end, logs } = await runCaptureTour(host, {
      source: map,
      label: name,
      copy: { script: "own", bank: EFFECT_TOUR_BANK, customScript },
      ...(video ? { record: VIDEO_SETTINGS } : {}),
      settings: { frameDigits: 4, startSeconds: 450, pressSpaceAfterSeconds: 90, ...(quitOtherGames ? { quitOtherGames: true } : {}) },
      outputDir: framesDir,
      log: (line) => log(`  ${line}`),
    });
    // Outside any Workspace, so with no known-error list: every error is new.
    for (const line of formatRunLogReport(logs, `${name}: game logs`)) log(`  ${line}`);
    const present = await framesIn(framesDir);
    const { videos, failed }: BatchCuts = video ? await cutBatch(dir, manifest, log) : { videos: new Map(), failed: [] };
    await writeManifest(dir, manifest, video ? { videos, failed } : undefined);
    if (failed.length) failures.set(name, failed);
    // Only a batch filmed to its end gets its index, which marks it done: one that ended early is filmed again.
    if (end === "done") await writeFile(path.join(dir, "index.html"), batchIndex(manifest, framesDir, present, videos));
    const missed = manifest.shots.filter((shot) => !present.has(frameFile(shot)));
    log(`${name}: ${frames} frames, ${end}, ${Math.round((Date.now() - started) / 60000)} min${missed.length ? `; ${missed.length} missing` : ""}; ${path.join(dir, "index.html")}`);
  }
}

/**
 * Cuts a batch's recording into each effect's clip and picked frames, by the Cues its manifest
 * lists, going on past a clip that can't be cut; nothing when it has no recording. The recording is
 * read from `dir`'s frames/; the clips and peaks are written into `outDir` (`dir` by default),
 * `jobs` effects at a time.
 */
async function cutBatch(dir: string, manifest: Manifest, log: (line: string) => void, outDir = dir, options: CutOptions & { readonly jobs?: number } = {}): Promise<BatchCuts> {
  const framesDir = path.join(dir, "frames");
  const video = path.join(framesDir, "video.mp4");
  const stopsFile = path.join(framesDir, VIDEO_STOPS_FILE);
  const results = new Map<number, EffectVideoResult>();
  const failed: FailedCut[] = [];
  if (!existsSync(video) || !existsSync(stopsFile)) {
    log(`  no recording in ${framesDir}`);
    return { videos: results, failed };
  }
  const timeline = parseVideoStops(await readFile(stopsFile, "utf8"));
  const segments = effectSegments(manifest.shots, timeline, manifest.hold ?? DEFAULT_HOLD);
  // Planned again from the manifest, as the batch was filmed: the plan gives each animation's length.
  const plans = planEffectBatch(manifest.effects, await marineSites()).plans;
  await rm(path.join(outDir, "clips"), { recursive: true, force: true });
  await rm(path.join(outDir, "peaks"), { recursive: true, force: true });
  const cuts = await cutEach(
    segments,
    async (segment) => {
      const cut = effectCut(segment, manifest.cues ?? [], plans[segment.effect]!, timeline);
      results.set(segment.effect, await cutEffect(video, segment, outDir, String(segment.effect + 1).padStart(4, "0"), cut, options));
    },
    { jobs: options.jobs ?? 1, onFailed: ({ cut: segment, reason }) => log(`  effect ${segment.effect + 1}: couldn't cut its clip: ${reason}`) },
  );
  failed.push(...cuts.failed.map(({ cut: segment, reason }) => ({ effect: segment.effect, reason })));
  const unplaced = manifest.effects.length - segments.length;
  log(`  ${results.size} clips, ${[...results.values()].reduce((sum, each) => sum + each.peaks.length, 0)} picked frames${failed.length ? `; ${failed.length} couldn't be cut` : ""}${unplaced ? `; ${unplaced} effects not found in the recording` : ""}`);
  return { videos: results, failed: failed.sort((a, b) => a.effect - b.effect) };
}

const clipSeconds = (spans: readonly ClipSpan[]): number => spans.reduce((sum, span) => sum + span.to - span.from, 0);
const round3 = (value: number): number => Math.round(value * 1000) / 1000;

/** Writes `dir`'s manifest.json, with each clip's kept spans (`cuts`) and the effects whose clips couldn't be cut (`failedCuts`), in effect order, when it was cut. */
async function writeManifest(dir: string, manifest: Manifest, cut?: BatchCuts): Promise<void> {
  const { cuts: _, failedCuts: __, ...made } = manifest;
  const written = cut
    ? {
        ...made,
        cuts: [...cut.videos.values()]
          .sort((a, b) => a.effect - b.effect)
          .map((each) => ({
            effect: each.effect,
            clip: path.relative(dir, each.clip).split(path.sep).join("/"),
            seconds: round3(clipSeconds(each.spans)),
            spans: each.spans.map((span) => ({ parts: span.parts, from: round3(span.from), to: round3(span.to) })),
          })),
        ...(cut.failed.length ? { failedCuts: cut.failed.map((each) => each.effect) } : {}),
      }
    : manifest;
  await writeFile(path.join(dir, "manifest.json"), `${JSON.stringify(written, null, 1)}\n`);
}

/**
 * Cuts a batch's recording again in place, and writes its manifest. Only an index capture wrote is
 * rewritten: an index marks a batch filmed to its end, and one that ended early, or never started,
 * has to stay unmarked so capture films it again. A clip that couldn't be cut doesn't take the index
 * away, or capture would film the batch again and lose the recording.
 */
async function pickBatch(dir: string, manifest: Manifest, log: (line: string) => void): Promise<BatchCuts> {
  const name = path.basename(dir);
  const framesDir = path.join(dir, "frames");
  const cut = await cutBatch(dir, manifest, log);
  await writeManifest(dir, manifest, cut);
  const index = path.join(dir, "index.html");
  if (!existsSync(index)) {
    log(`${name}: not filmed to its end; clips cut, no index written`);
    return cut;
  }
  await writeFile(index, batchIndex(manifest, framesDir, await framesIn(framesDir), cut.videos));
  log(`${name}: ${index}`);
  return cut;
}

/** Cuts the clips and picks the frames again in place, for each batch of `out` from `from` to `to`; clips that couldn't be cut go into `failures`. */
export async function pickBatches(out: string, { from, to, log }: Log & { readonly from: number; readonly to: number }, failures: RunFailures): Promise<void> {
  for (const name of await batchesIn(out, from, to)) {
    const dir = path.join(out, name);
    if (!existsSync(path.join(dir, "manifest.json"))) {
      log(`${name}: no manifest.json, skipped`);
      continue;
    }
    log(`${name}:`);
    const { failed } = await pickBatch(dir, await readManifest(dir), log);
    if (failed.length) failures.set(name, failed);
  }
}

export type RecutSettings = Log & { readonly from: number; readonly to: number; readonly jobs: number; readonly redo: boolean };

/**
 * Re-cuts a tour folder into `out` without the game: for each batch, its frames/ cloned, its clips
 * and peaks cut again from the recording there, `jobs` at a time and niced, and its manifest (with
 * each clip's spans) and index written. Nothing in `tour` is written. A batch already in `out` with
 * its index is skipped unless `redo`. A batch not filmed to its end (no index.html) gets clips but
 * no index, as `pick` leaves it. Neither does one with a clip that couldn't be cut, so a re-run cuts
 * it again; its clips go into `failures`.
 */
export async function recutBatches(tour: string, out: string, { from, to, jobs, redo, log }: RecutSettings, failures: RunFailures): Promise<void> {
  const source = path.resolve(tour);
  const target = path.resolve(out);
  if (target === source || target.startsWith(`${source}${path.sep}`) || source.startsWith(`${target}${path.sep}`)) throw new Error("recut writes to a folder of its own, not in or around the tour it reads");
  let bytes = 0;
  let seconds = 0;
  let clips = 0;
  for (const name of await batchesIn(source, from, to)) {
    const dir = path.join(source, name);
    const outDir = path.join(target, name);
    if (!existsSync(path.join(dir, "manifest.json"))) {
      log(`${name}: no manifest.json, skipped`);
      continue;
    }
    if (!redo && existsSync(path.join(outDir, "index.html"))) {
      log(`${name}: already cut, skipped`);
      continue;
    }
    const manifest = await readManifest(dir);
    log(`${name}:`);
    await rm(outDir, { recursive: true, force: true });
    await mkdir(outDir, { recursive: true });
    const framesDir = path.join(outDir, "frames");
    if (existsSync(path.join(dir, "frames"))) await cp(path.join(dir, "frames"), framesDir, { recursive: true, mode: fsConstants.COPYFILE_FICLONE });
    const { videos, failed } = await cutBatch(dir, manifest, log, outDir, { nice: true, jobs });
    await writeManifest(outDir, manifest, { videos, failed });
    for (const each of videos.values()) {
      bytes += (await stat(each.clip)).size;
      seconds += clipSeconds(each.spans);
      clips++;
    }
    if (failed.length) {
      failures.set(name, failed);
      log(`${name}: ${failed.length} of its clips couldn't be cut; no index written, so a re-run cuts it again`);
      continue;
    }
    if (!existsSync(path.join(dir, "index.html"))) {
      log(`${name}: not filmed to its end; clips cut, no index written`);
      continue;
    }
    await writeFile(path.join(outDir, "index.html"), batchIndex(manifest, framesDir, await framesIn(framesDir), videos));
    log(`${name}: ${path.join(outDir, "index.html")}`);
  }
  if (clips) log(`${clips} clips cut this run, ${(bytes / 1024 ** 3).toFixed(2)} GB, ${(seconds / clips).toFixed(1)} s on average`);
}
