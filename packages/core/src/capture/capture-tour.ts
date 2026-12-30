// A Capture Tour's watch (ADR-0031): from the game's start to the tour's end, core reads the bank
// the map saves, takes a frame at each Stop, drops frames taken too late, presses Space for a
// loading screen that waits for it, and notes each Cue on a recording's timeline (video-stops.txt).
// The Host Adapter launches the Editor and the game, then hands the running game to the watch
// through a TourWorld: its primitives for reading the bank, capturing the window, pressing Space,
// its own work each pass (`poll`), and the recorder, when it records.

import { appendFile, rm } from "node:fs/promises";
import path from "node:path";

import type { CaptureTourRequest, CaptureTourResult } from "../plugins/plugin-api.js";

/** A tour's recording timeline in its output folder, written by the watch and read by parseVideoStops (capture-tour-run.ts). */
export const VIDEO_STOPS_FILE = "video-stops.txt";

/** How often the watch reads the bank, in seconds. */
const POLL_SECONDS = 0.5;
/** How often the watch reads the bank while recording, in seconds, so each Cue's time in the video is close. */
const RECORDING_POLL_SECONDS = 0.1;
/** How often Space is pressed while no Stop comes, once pressSpaceAfterSeconds have passed, in seconds. */
const SPACE_EVERY_SECONDS = 10;
/**
 * The bank's int key a capture copy's script saves as the map starts, before anything else it does
 * (writeCaptureCopy adds it). A script the game couldn't compile never saves it, and the game says
 * nothing of its own: the map loads with none of its triggers.
 */
export const RUNNING_KEY = "running";

/** A pass slower than this, in seconds, is logged: a watch this slow misses Stops. */
const SLOW_PASS_SECONDS = 1.5;

/** A bank file's int or fixed value for a key, as the game writes it (`<Key name="..."><Value int="..."/>`). */
function bankValue(bank: string, key: string, kind: "int" | "fixed"): string | undefined {
  const match = new RegExp(`name="${key}"[^\\n]*\\n[^\\n]*${kind}="([-0-9.]*)"`).exec(bank);
  return match?.[1];
}

/** A Stop's frame: `<stop>.jpg`, zero-padded to `digits`. */
const frameName = (stop: string, digits: number): string => `${stop.padStart(digits, "0")}.jpg`;

/** A Stop's line in stops.txt: the Stop, then each key's fixed value (empty when the bank lacks it). */
const stopsLine = (stop: string, bank: string, keys: readonly string[]): string => `${[stop, ...keys.map((key) => bankValue(bank, key, "fixed") ?? "")].join(" ")}\n`;

/** A recording of the game window under way. */
export type TourRecorder = {
  /** The time into the video now, in seconds, for a Cue labelled `label`; undefined before recording starts, or once it has failed. */
  readonly cue: (label: string) => number | undefined | Promise<number | undefined>;
  /**
   * Which recording is under way, counting each start. A recorder started again replaces the video,
   * so the Cues noted against an earlier recording are dropped from the timeline, and the cue key
   * the bank still holds is noted again against the new one. Without it, there's only one recording.
   */
  readonly take?: () => number;
};

/** What the watch does to the game and the machine: the Host Adapter's primitives. */
export type TourWorld = {
  readonly gameRunning: () => Promise<boolean>;
  /**
   * The bank file's content, "" when there's none, and when the game saved it (its modified time,
   * in ms on the `now` clock), taken before the content so a save in between only makes it earlier.
   */
  readonly readBank: () => Promise<{ readonly text: string; readonly savedAt?: number }>;
  /** Captures the game's window to this frame; false when there was no window or the capture failed, for the next pass to try again. */
  readonly capture: (frame: string) => Promise<boolean>;
  /** Deletes a frame captured too late to trust; slow work (a crop still writing it) is left to finish in the background, as the watch waits for the call. */
  readonly discard: (frame: string) => Promise<void>;
  readonly pressSpace: () => Promise<void>;
  /**
   * Whether the game has loaded the map, asked each pass until it has. Left out by a Host Adapter
   * that can't tell, whose tours then wait out `startSeconds` for a script that never runs.
   */
  readonly mapLoaded?: () => Promise<boolean>;
  /** Appends a line to stops.txt. */
  readonly record: (line: string) => Promise<void>;
  readonly wait: (seconds: number) => Promise<void>;
  /** Milliseconds, for the waits and the late-frame rule. */
  readonly now: () => number;
  readonly log: (line: string) => void;
  /** The adapter's own work, run at the start of each pass: sizing the game window, starting or retrying the recorder. */
  readonly poll?: () => Promise<void>;
  /** The recording, when the adapter records the tour; the watch then polls faster and notes Cues. */
  readonly recorder?: TourRecorder;
};

/** What the watch needs of a CaptureTourRequest, and the bank an earlier run left when it attaches to a game already running. */
export type TourWatch = Pick<CaptureTourRequest, "outputDir" | "frameDigits" | "recordKeys" | "startSeconds" | "runningSeconds" | "pressSpaceAfterSeconds" | "holdSeconds" | "signal"> & {
  /** The bank as an earlier run left it, attached to a game already running: ignored until the game saves it again. */
  readonly leftover?: string;
};

/**
 * Watches a running game until its Capture Tour ends: reads the bank every half second (every
 * tenth of a second while recording), captures each new Stop, and records it in stops.txt when
 * `recordKeys` are given. Ends "done" at Stop -1, "game exited" when the game quits first, and
 * "never started" with no Stop within `startSeconds`, having pressed Space every 10 s after
 * `pressSpaceAfterSeconds`, for a loading screen that waits for it. Once the first Stop comes it
 * neither times out nor presses Space. With `runningSeconds`, it doesn't wait `startSeconds` for a
 * script that never runs: it ends "never started" that long after the map loaded when the script
 * hasn't saved RUNNING_KEY, having pressed Space from halfway. A script that has saved it is past
 * any loading screen, so Space isn't pressed for it. With `holdSeconds`, a frame whose capture finished after the
 * bank's save plus the hold is deleted and its Stop listed as late, not taken again: the camera may
 * have moved on. Rejects when `signal` is aborted.
 */
export async function watchTour(watch: TourWatch, world: TourWorld): Promise<CaptureTourResult> {
  // When the watch began, until the first Stop comes; then undefined.
  let waiting: number | undefined = world.now();
  let leftover = watch.leftover;
  let last = 0;
  let frames = 0;
  const late: number[] = [];
  let lastSpace: number | undefined;
  // Whether the copy's script has said it runs, and when the map was first seen loaded.
  let running = false;
  let loadedAt: number | undefined;
  const scriptRan = () => (running ? { scriptRan: true } : {});
  const every = world.recorder ? RECORDING_POLL_SECONDS : POLL_SECONDS;
  let passed = world.now();
  const cues = cueing(watch.outputDir, world);
  if (world.recorder) await rm(cues.file, { force: true });
  // The last Stop and cue key noted: a Stop whose capture failed is tried again, but Cued once. A
  // Cue the recorder couldn't time yet is tried again each pass, as long as the bank still holds it.
  let cuedStop = 0;
  let cueKey: string | undefined;
  for (;;) {
    await world.wait(every);
    if (watch.signal?.aborted) throw new Error("the capture was cancelled");
    const took = (world.now() - passed) / 1000;
    if (took > SLOW_PASS_SECONDS) world.log(`slow watch loop: ${took.toFixed(1)} s since the last poll`);
    passed = world.now();
    await world.poll?.();
    if (await cues.retaken()) {
      cueKey = undefined;
      cuedStop = 0;
    }
    if (!(await world.gameRunning())) {
      world.log(`game exited at stop ${last}`);
      return { frames, end: "game exited", late };
    }
    const { text: bank, savedAt } = await world.readBank();
    if (leftover !== undefined && bank !== leftover) leftover = undefined;
    const stop = leftover === undefined ? bankValue(bank, "stop", "int") : undefined;
    // The bank's int key `cue`, saved just before something worth timing (a Clip, an effect's attach);
    // `mark` in a map built before it was renamed.
    const cue = leftover === undefined ? (bankValue(bank, "cue", "int") ?? bankValue(bank, "mark", "int")) : undefined;
    if (cue !== undefined && cue !== cueKey && (await cues.note(`c${cue}`))) cueKey = cue;
    if (stop === undefined) {
      // Once the tour has started, a bank caught mid-write is just read again.
      if (waiting === undefined) continue;
      const waited = (world.now() - waiting) / 1000;
      if (!running && leftover === undefined && bankValue(bank, RUNNING_KEY, "int") !== undefined) {
        running = true;
        world.log("the map's script is running");
      }
      if (!running && loadedAt === undefined && watch.runningSeconds !== undefined && (await world.mapLoaded?.())) loadedAt = world.now();
      // How long the loaded map's script has said nothing; undefined when it has, or the map isn't known to have loaded.
      const silent = running || loadedAt === undefined || watch.runningSeconds === undefined ? undefined : (world.now() - loadedAt) / 1000;
      if (silent !== undefined && silent >= watch.runningSeconds!) {
        world.log(`the map loaded ${silent.toFixed(0)} s ago and its script never ran: stopping now, not at ${watch.startSeconds} s`);
        return { frames, end: "never started", late, scriptRan: false };
      }
      const spaceDue = !running && (waited >= watch.pressSpaceAfterSeconds || (silent !== undefined && silent >= watch.runningSeconds! / 2));
      if (spaceDue && (lastSpace === undefined || waited - lastSpace >= SPACE_EVERY_SECONDS)) {
        lastSpace = waited;
        world.log("no stop yet; pressing Space in the game (takes focus)");
        await world.pressSpace();
      }
      if (waited > watch.startSeconds) {
        world.log("the tour never started");
        return { frames, end: "never started", late, ...scriptRan() };
      }
      continue;
    }
    waiting = undefined;
    if (stop === "-1") {
      world.log(`tour done (${frames} stops)`);
      return { frames, end: "done", late };
    }
    if (Number(stop) === last) continue;
    if (Number(stop) !== cuedStop && (await cues.note(stop))) cuedStop = Number(stop);
    const frame = path.join(watch.outputDir, frameName(stop, watch.frameDigits));
    if (!(await world.capture(frame))) continue;
    last = Number(stop);
    const over = lateBy(savedAt, world.now(), watch.holdSeconds);
    if (over !== undefined) {
      await world.discard(frame);
      late.push(last);
      world.log(`stop ${stop}: captured ${over.toFixed(1)} s after its hold ended, so the camera may have moved on: dropped as late`);
      continue;
    }
    frames++;
    world.log(`stop ${stop}`);
    if (watch.recordKeys) await world.record(stopsLine(stop, bank, watch.recordKeys));
  }
}

/**
 * Notes Cues on the recording's timeline, `<label> <seconds>` a line in video-stops.txt, at the
 * recorder's time into the video. `note` says whether the Cue is done with: false only when the
 * recorder can't time it yet (no recording under way), which is logged once a Cue, for the watch to
 * try again. Without a recorder there's nothing to note. A failure to write is logged, not thrown,
 * so it never stops a tour.
 */
function cueing(outputDir: string, world: TourWorld): { readonly file: string; readonly note: (label: string) => Promise<boolean>; readonly retaken: () => Promise<boolean> } {
  const file = path.join(outputDir, VIDEO_STOPS_FILE);
  const untimed = new Set<string>();
  // The recording (its take) the timeline's lines were noted against, once there are any.
  let noted: number | undefined;
  return {
    file,
    // Whether the recorder started again since the timeline's lines were noted: they're dropped then,
    // as the video they were timed in is gone, and the watch notes what the bank holds again.
    retaken: async () => {
      const take = world.recorder?.take?.();
      if (noted === undefined || take === undefined || take === noted) return false;
      world.log("the recorder started again: dropping the Cues noted against its earlier recording");
      noted = undefined;
      untimed.clear();
      await rm(file, { force: true }).catch((error: unknown) => world.log(`couldn't clear ${VIDEO_STOPS_FILE}: ${(error as Error).message}`));
      return true;
    },
    note: async (label) => {
      if (!world.recorder) return true;
      const into = await world.recorder.cue(label);
      if (into === undefined) {
        if (!untimed.has(label)) world.log(`cue ${label}: no recording under way to time it yet`);
        untimed.add(label);
        return false;
      }
      noted = world.recorder.take?.();
      await appendFile(file, `${label} ${Math.max(0, into).toFixed(3)}\n`).catch((error: unknown) => world.log(`couldn't write ${VIDEO_STOPS_FILE}: ${(error as Error).message}`));
      return true;
    },
  };
}

/**
 * How many seconds after its Stop's hold a capture that finished at `finished` (ms) ended, the hold
 * running `holdSeconds` from the bank's save at `savedAt` (ms); undefined when it ended inside the
 * hold, or there's no hold or save time to judge by. The game's wait is real time and only runs
 * long, so a capture inside the window can't show a camera that moved on (spec #122).
 */
function lateBy(savedAt: number | undefined, finished: number, holdSeconds: number | undefined): number | undefined {
  if (savedAt === undefined || holdSeconds === undefined) return undefined;
  const over = (finished - savedAt) / 1000 - holdSeconds;
  return over > 0 ? over : undefined;
}
