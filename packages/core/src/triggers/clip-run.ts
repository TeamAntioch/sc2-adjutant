// The Clip Run's Galaxy: a test map's clips, played one after another with no one at the keyboard,
// for a capture to film (a Clip Review). Written by build-test-map.ts into the test map's clip copy
// only, never into the test map the author plays: the Debug Menu is built as usual, then hidden,
// and each clip's setup, camera and run are played in turn, each announced in a bank the Host
// Adapter hands to core's Capture Tour watch (CaptureTourRequest: `cue` and `stop` = the clip's
// number before each clip, `stop` -1 after the last).

import { z } from "zod";

import { type DebugButton, literal, orderedButtons, shown, statements } from "./debug-menu.js";

/**
 * The bank the Clip Run saves, in section `tour`: int keys `cue` and `stop`, both the clip's number
 * from 1 as it starts, and `stop` -1 after the last clip. `cue` times the clip in the video; `stop`
 * starts the tour (the capture gives up on one with no `stop` within its `startSeconds`, pressing
 * Space after `pressSpaceAfterSeconds`), and takes a still of the clip's start.
 */
export const CLIP_RUN_BANK = "ClipRun";
/** The Clip Run's init function, called from the test's custom script. */
export const CLIP_RUN_INIT = "ClipRun_Init";
/**
 * Seconds of real time the Clip Run waits once the map has loaded before its first clip, for the
 * capture to find the game window, resize it and start recording, as the effect tour waits before
 * its first effect.
 */
export const CLIP_RUN_LEAD_SECONDS = 12;

const number = z.number().finite();

export const ClipCameraSchema = z
  .strictObject({
    point: z.tuple([number, number]).optional().describe("A point to look at, [x, y] in cells"),
    unit: z
      .string()
      .regex(/^\w+$/, "a unit type's id")
      .optional()
      .describe("A unit type's id: the camera follows the first unit of that type on the map, any player's, from after the clip's setup until a later clip moves the camera"),
    distance: number.positive().optional().describe("The camera's distance"),
    pitch: number.optional().describe("The camera's pitch, in degrees"),
    yaw: number.optional().describe("The camera's yaw, in degrees"),
  })
  .refine((camera) => camera.point === undefined || camera.unit === undefined, "a camera has point or unit, not both");

export const ClipSchema = z
  .strictObject({
    label: shown(24).describe("The clip's name: a word or two"),
    description: shown(400).describe("What the clip sets off and what to expect, for whoever watches it"),
    setup: z.string().trim().min(1).optional().describe("Galaxy statements run before the clip's Cue, to reset what it needs (clear units, spawn some); not filmed"),
    run: z.string().trim().min(1).optional().describe("Galaxy statements run right after the clip's Cue, in a trigger of their own, so they may Wait"),
    button: shown(24).optional().describe("A Debug Menu button's label, whose run or trigger the clip runs in place of run"),
    seconds: number.positive().describe("How long the clip runs after run starts, in seconds of real time"),
    camera: ClipCameraSchema.optional().describe("Where the camera looks: a point or a unit, with a distance, pitch and yaw. Left out, the camera stays as it is"),
  })
  .refine((clip) => (clip.run === undefined) !== (clip.button === undefined), "a clip has run or button, one of them");

export type Clip = z.infer<typeof ClipSchema>;
export type ClipCamera = z.infer<typeof ClipCameraSchema>;

/** What a capture and a Clip Review need of each clip: its number (`mark`, which its Cue carries), label, description and length. */
export type ClipListing = { readonly mark: number; readonly label: string; readonly description: string; readonly seconds: number };

export const clipListing = (clips: readonly Clip[]): ClipListing[] => clips.map(({ label, description, seconds }, index) => ({ mark: index + 1, label, description, seconds }));

/**
 * The clips to film, by label, in the spec's order, and the labels skipped. The camera stays where
 * the last clip left it, so a filmed clip after skipped ones is given what they would have set and
 * it doesn't. Throws on a label no clip has.
 */
export function filmedClips(clips: readonly Clip[], film: readonly string[]): { readonly filmed: Clip[]; readonly skipped: string[] } {
  const unknown = film.filter((label) => !clips.some((clip) => clip.label === label));
  if (unknown.length > 0) throw new Error(`No clip is labelled ${unknown.join(", ")}: the spec's clips are ${clips.map((clip) => clip.label).join(", ") || "none"}`);
  const filmed: Clip[] = [];
  const skipped: string[] = [];
  let carried: ClipCamera | undefined;
  for (const clip of clips) {
    const camera = cameraAfter(carried, clip.camera);
    if (film.includes(clip.label)) {
      filmed.push(camera !== undefined ? { ...clip, camera } : clip);
      carried = undefined;
    } else {
      skipped.push(clip.label);
      carried = camera;
    }
  }
  return { filmed, skipped };
}

/** Where the camera is after `next`, set over `before`: a point or a unit replaces either. */
function cameraAfter(before: ClipCamera | undefined, next: ClipCamera | undefined): ClipCamera | undefined {
  if (before === undefined || next === undefined) return next ?? before;
  const { point, unit, ...view } = before;
  const aimed = next.point !== undefined || next.unit !== undefined;
  return { ...(aimed || point === undefined ? {} : { point }), ...(aimed || unit === undefined ? {} : { unit }), ...view, ...next };
}

/** Galaxy wants a decimal point in a fixed literal. */
const fixed = (value: number): string => value.toFixed(2);

const indented = (code: string): string =>
  statements(code)
    .split("\n")
    .map((line) => `    ${line}`)
    .join("\n");

/** The statements that point the camera for a clip; none when it keeps the camera as it is. */
function cameraLines(camera: ClipCamera | undefined): string[] {
  if (camera === undefined) return [];
  const lines: string[] = [];
  // Lets go of whatever the camera follows, from an earlier clip or a button's run. Following an
  // empty group doesn't: the camera keeps following the group it had.
  if (camera.point !== undefined || camera.unit !== undefined) lines.push("    CameraFollowUnitGroup(1, CameraFollowUnitGroupGet(1), false, false);");
  if (camera.point !== undefined) lines.push(`    CameraPan(1, Point(${fixed(camera.point[0])}, ${fixed(camera.point[1])}), 0.0, -1, 10.0, false);`);
  if (camera.unit !== undefined) {
    lines.push(`    clrn_follow = UnitGroup(${literal(camera.unit)}, c_playerAny, RegionEntireMap(), UnitFilter(0, 0, 0, 0), 1);`);
    lines.push("    if (UnitGroupCount(clrn_follow, c_unitCountAll) > 0) { CameraPan(1, UnitGetPosition(UnitGroupUnit(clrn_follow, 1)), 0.0, -1, 10.0, false); }");
    lines.push("    CameraFollowUnitGroup(1, clrn_follow, true, false);");
  }
  if (camera.distance !== undefined) lines.push(`    CameraSetValue(1, c_cameraValueDistance, ${fixed(camera.distance)}, 0.0, -1, 10.0);`);
  if (camera.pitch !== undefined) lines.push(`    CameraSetValue(1, c_cameraValuePitch, ${fixed(camera.pitch)}, 0.0, -1, 10.0);`);
  if (camera.yaw !== undefined) lines.push(`    CameraSetValue(1, c_cameraValueYaw, ${fixed(camera.yaw)}, 0.0, -1, 10.0);`);
  return lines;
}

/**
 * The Clip Run as Galaxy, to go after the Debug Menu's (it uses the menu's dialogs and button
 * triggers). `buttons` are the menu's, as the spec lists them. Throws when a clip names a button
 * the menu doesn't have, or one whose label two buttons share.
 */
export function clipRunScript(clips: readonly Clip[], buttons: readonly DebugButton[]): string {
  const ordered = orderedButtons(buttons);
  const buttonIndex = (clip: Clip): number => {
    const matches = ordered.flatMap((button, index) => (button.label === clip.button ? [index] : []));
    if (matches.length === 0) throw new Error(`No Debug Menu button is labelled ${clip.button}, which the clip ${clip.label} names`);
    if (matches.length > 1) throw new Error(`${matches.length} Debug Menu buttons are labelled ${clip.button}, which the clip ${clip.label} names: give them labels of their own`);
    return matches[0]!;
  };
  const functions = clips.flatMap((clip, index) => [
    ...(clip.setup !== undefined ? [`void ClipRun_Setup${index + 1} () {\n${indented(clip.setup)}\n}\n`] : []),
    ...(clip.run !== undefined ? [`bool ClipRun_Run${index + 1} (bool testConds, bool runActions) {\n${indented(clip.run)}\n    return true;\n}\n`] : []),
  ]);
  const steps = clips.flatMap((clip, index) => {
    const mark = index + 1;
    return [
      `    // Clip ${mark}: ${clip.label.replace(/\s+/g, " ")}`,
      ...(clip.setup !== undefined ? [`    ClipRun_Setup${mark}();`] : []),
      ...cameraLines(clip.camera),
      `    BankValueSetFromInt(clrn_bank, "tour", "cue", ${mark});`,
      `    BankValueSetFromInt(clrn_bank, "tour", "stop", ${mark});`,
      "    BankSave(clrn_bank);",
      clip.button !== undefined ? `    clrn_run = dbgm_run[${buttonIndex(clip)}];` : `    clrn_run = TriggerCreate("ClipRun_Run${mark}");`,
      "    TriggerExecute(clrn_run, true, false);",
      `    Wait(${fixed(clip.seconds)}, c_timeReal);`,
      // A run still waiting would set things off in the next clip.
      "    TriggerStop(clrn_run);",
    ];
  });
  return `// Clip Run: plays each clip in turn for a capture, the Debug Menu hidden. Before each clip it saves
// bank "${CLIP_RUN_BANK}" with keys "cue" and "stop" = the clip's number, and after the last "stop" = -1.
bank clrn_bank;
unitgroup clrn_follow;
trigger clrn_run;

${functions.join("\n")}
bool ClipRun_Start (bool testConds, bool runActions) {
    clrn_bank = BankLoad(${literal(CLIP_RUN_BANK)}, 1);
    // Time for the capture to start recording; the Debug Menu is built by now.
    Wait(${fixed(CLIP_RUN_LEAD_SECONDS)}, c_timeReal);
    DebugMenu_Open(false);
    DialogSetVisible(dbgm_tab, PlayerGroupAll(), false);
    // No one is at the keyboard: the camera goes only where the clips say, and no cursor is filmed.
    CameraLockInput(1, true);
    UISetCursorVisible(PlayerGroupAll(), false);
${steps.join("\n")}
    BankValueSetFromInt(clrn_bank, "tour", "stop", -1);
    BankSave(clrn_bank);
    return true;
}

void ${CLIP_RUN_INIT} () {
    TriggerAddEventMapInit(TriggerCreate("ClipRun_Start"));
}`;
}
