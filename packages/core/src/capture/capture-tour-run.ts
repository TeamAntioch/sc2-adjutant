// Running a Capture Tour (#238): one call above the Editor Broker's client for every capture,
// Shots, edited areas, Clip Runs, the effect tour, cinematic sets and Exemplars alike. It owns the
// tour's default settings, so a caller passes only what differs; it reads the recording's Stop/Cue
// timeline (video-stops.txt) when the tour records; and it reads the game's logs once the game has
// quit, so every caller reports a crash as the MCP tools do. Beside it, what a capture of planned
// Stops shares: its folder's name, the refusal to reuse a folder, the frames' planned names and the
// summary's tail.

import { existsSync } from "node:fs";
import { readdir, readFile, rename } from "node:fs/promises";
import path from "node:path";

import { reportRunLogs, type RunLogReport } from "../host/game-run-report.js";
import { type Host, requireCapability } from "../host/host.js";
import type { CaptureTourResult, GameProcess } from "../plugins/plugin-api.js";
import { type CopyRecipe, TOUR_KEYS } from "./capture-copy.js";
import { VIDEO_STOPS_FILE } from "./capture-tour.js";
import { runBrokeredCapture, type TourSettings } from "./editor-broker-client.js";

/** The settings a tour runs with unless its caller says otherwise: frames 1600 wide at JPEG quality 85, named in two digits, five minutes for the first Stop, Space pressed after 30 s without one. */
export const DEFAULT_TOUR_SETTINGS = { width: 1600, quality: 85, frameDigits: 2, startSeconds: 300, pressSpaceAfterSeconds: 30 } as const satisfies Omit<TourSettings, "video" | "recordKeys" | "quitOtherGames">;

/** A recording's timeline, from video-stops.txt: each Stop's time into the video, and each Cue's (`c<n>`). */
export type VideoTimeline = { readonly stops: ReadonlyMap<number, number>; readonly cues: ReadonlyMap<number, number> };

/**
 * Reads video-stops.txt (capture-tour.ts writes it): `<stop> <seconds>` and `c<cue> <seconds>` lines;
 * the first time of each wins. A recording made before the bank key `mark` became `cue` has
 * `m<cue>` lines, read as Cues too.
 */
export function parseVideoStops(text: string): VideoTimeline {
  const stops = new Map<number, number>();
  const cues = new Map<number, number>();
  for (const line of text.split("\n")) {
    const match = /^([cm]?)(\d+)\s+([0-9.]+)$/.exec(line.trim());
    if (!match) continue;
    const into = match[1] ? cues : stops;
    const key = Number(match[2]);
    if (!into.has(key)) into.set(key, Number(match[3]));
  }
  return { stops, cues };
}

export type CaptureTourRun = {
  /** The Map Package the broker copies, as `copy` says, or the map whose game the author started, with `attach`. */
  readonly source: string;
  /** Names the copy, beside the source's name and the job's id. */
  readonly label: string;
  readonly copy: CopyRecipe;
  /** Only watch the game the author started on `source`: no copy, so the recipe is `own`. */
  readonly attach?: boolean;
  /** Where the frames go, with stops.txt, and video.mp4 and video-stops.txt when recording. */
  readonly outputDir: string;
  /** Record the game window as well (`CaptureTourRequest.video`): refused without the Host Adapter's `editor.recordTour`, and `audio` dropped when it says it records no sound. */
  readonly record?: TourSettings["video"];
  /** What differs from DEFAULT_TOUR_SETTINGS. A generated tour records its Stops' camera targets (`x`, `y`) unless `recordKeys` says otherwise. */
  readonly settings?: Partial<Omit<TourSettings, "video">>;
  /** The known-error lists the game's logs are read against: the Workspace's, and a Mission's beside its Blueprint. Without them, every error is new. */
  readonly knownErrors?: { readonly workspaceRoot: string; readonly missionDir?: string };
  readonly log?: (line: string) => void;
  readonly onQueued?: (id: string) => void;
  readonly signal?: AbortSignal;
};

export type CaptureTourRunResult = {
  readonly frames: number;
  readonly end: CaptureTourResult["end"];
  /** For a tour that never started, whether the map's script ran at all, when the Host Adapter could tell. */
  readonly scriptRan?: boolean;
  /** The Stops whose frame was captured after the camera moved on, and dropped. */
  readonly late: readonly number[];
  /** The copy the tour ran on: removed when it finished, kept to debug one that ended early. Absent with `attach`. */
  readonly copy?: string;
  /** The recording and its Stop/Cue timeline, when the tour recorded and the Host Adapter left both. */
  readonly recording?: { readonly video: string; readonly timeline: VideoTimeline };
  /** The games the tour started, and when it began. */
  readonly games: readonly GameProcess[];
  readonly startedAt?: string;
  /** The game's logs for this tour, read after it quit: crashes, and each distinct error with its count. */
  readonly logs: RunLogReport;
};

/**
 * Runs one Capture Tour through the Editor Broker for `host`'s machine, as above. The broker builds
 * the copy inside the host's writeMap, from the recipe, and quits the games the tour started, so
 * their logs are written by the time they are read. A log that can't be read is a note in the
 * report, never a failed tour. With `attach` the game is the author's, still running, so its logs
 * aren't read.
 */
export async function runCaptureTour(host: Host, run: CaptureTourRun & { readonly attach?: false }): Promise<CaptureTourRunResult & { readonly copy: string }>;
export async function runCaptureTour(host: Host, run: CaptureTourRun): Promise<CaptureTourRunResult>;
export async function runCaptureTour(host: Host, run: CaptureTourRun): Promise<CaptureTourRunResult> {
  const began = new Date();
  const video = run.record ? await recordingAsked(host, run.record) : undefined;
  const settings: TourSettings = {
    ...DEFAULT_TOUR_SETTINGS,
    ...(run.copy.script === "generated" ? { recordKeys: TOUR_KEYS } : {}),
    ...run.settings,
    ...(video ? { video } : {}),
  };
  const result = await runBrokeredCapture(
    host,
    { kind: "capture", source: run.source, label: run.label, copy: run.copy, ...(run.attach ? { attach: true } : {}), settings, outputDir: run.outputDir },
    { ...(run.log ? { log: run.log } : {}), ...(run.onQueued ? { onQueued: run.onQueued } : {}), ...(run.signal ? { signal: run.signal } : {}) },
  );
  if (!run.attach && !result.copy) throw new Error("The Editor Broker made no capture copy for the tour");
  const games = result.games ?? [];
  const recording = run.record ? await readRecording(run.outputDir) : undefined;
  const logs: RunLogReport = run.attach
    ? { folder: "", sessions: [], stale: [], note: "not read: the author's game is still running, so its logs aren't written yet" }
    : await reportRunLogs({
        host,
        ...run.knownErrors,
        selection: { after: new Date(result.startedAt ?? began), parameters: [path.basename(result.copy!), "EditorTest.SC2Map"], pids: games.map((game) => game.pid) },
      }).catch((error: unknown): RunLogReport => ({ folder: "", sessions: [], stale: [], note: `couldn't read the game's logs: ${(error as Error).message}` }));
  return {
    frames: result.frames,
    end: result.end,
    ...(result.scriptRan !== undefined ? { scriptRan: result.scriptRan } : {}),
    late: result.late ?? [],
    ...(result.copy ? { copy: result.copy } : {}),
    ...(recording ? { recording } : {}),
    games,
    ...(result.startedAt ? { startedAt: result.startedAt } : {}),
    logs,
  };
}

/**
 * The recording to ask the Host Adapter for: `record`, with the game's sound only when its
 * editor.recordTour says it records sound. Throws, before any tour is queued, when it can't record.
 */
async function recordingAsked(host: Host, record: NonNullable<CaptureTourRun["record"]>): Promise<NonNullable<CaptureTourRun["record"]>> {
  requireCapability(host, "editor.recordTour", "Recording a Capture Tour");
  const { audio: _, ...picture } = record;
  return record.audio && (await host.run("editor.recordTour", {})).audio ? record : picture;
}

/** The recording in `outputDir` and its timeline, or undefined when the Host Adapter left no video or no timeline. */
async function readRecording(outputDir: string): Promise<CaptureTourRunResult["recording"]> {
  const video = path.join(outputDir, "video.mp4");
  const stops = path.join(outputDir, VIDEO_STOPS_FILE);
  if (!existsSync(video) || !existsSync(stops)) return undefined;
  return { video, timeline: parseVideoStops(await readFile(stops, "utf8")) };
}

/** A prefix (`capture-` by default) and the time in UTC, as the renders' folders are named. */
export function defaultName(now = new Date(), prefix = "capture-"): string {
  return `${prefix}${now.toISOString().replace(/[-:]/g, "").replace(/\..*$/, "").replace("T", "-")}`;
}

/** Refuses a capture name that isn't a plain folder name. */
export function checkCaptureName(name: string): void {
  if (!/^[\w.-]+$/.test(name) || name.startsWith(".")) throw new Error(`A capture name is letters, digits, dots, dashes and underscores, not ${JSON.stringify(name)}`);
}

/**
 * Refuses a folder that holds an earlier capture: frames, its record (`record`), or stops.txt,
 * which is appended to, so a folder from a run that captured nothing isn't reused either.
 */
export async function refuseUsedFolder(outputDir: string, record: string, holds: string): Promise<void> {
  if (existsSync(outputDir) && (await readdir(outputDir)).some((file) => file.endsWith(".jpg") || file === "stops.txt" || file === record)) {
    throw new Error(`${outputDir} already holds ${holds}: name this capture something else, or move it first`);
  }
}

/** Gives each stop's frame (the host names them by stop) its planned name: the frames' paths, null for a stop with none. */
export async function nameFrames(outputDir: string, stops: readonly { readonly stop: number; readonly frame: string }[]): Promise<(string | null)[]> {
  const frames: (string | null)[] = [];
  for (const { stop, frame } of stops) {
    const raw = path.join(outputDir, `${String(stop).padStart(2, "0")}.jpg`);
    if (!existsSync(raw)) {
      frames.push(null);
      continue;
    }
    if (path.basename(raw) !== frame) await rename(raw, path.join(outputDir, frame));
    frames.push(path.join(outputDir, frame));
  }
  return frames;
}

/**
 * A capture's summary: `head`, then how the tour ended early, the stops with no frame, those
 * captured late (`late.names`, each a `late.noun`: "Shot") and those that show only part of what
 * they frame.
 */
export function tourSummary(
  head: string,
  end: CaptureTourResult["end"],
  missing: readonly string[],
  partial: readonly string[],
  partialWhat: { readonly its: string; readonly why: string },
  late: { readonly names: readonly string[]; readonly noun: string } = { names: [], noun: "stop" },
): string {
  const one = late.names.length === 1;
  return [
    head,
    ...(end === "done" ? [] : [`: the tour ended early (${end})`]),
    ...(missing.length ? [`; no frame for ${missing.join(", ")}`] : []),
    ...(late.names.length ? [`; ${late.noun}${one ? "" : "s"} ${late.names.join(", ")} ${one ? "was" : "were"} captured late, after the camera moved on: retake ${one ? "it" : "them"}`] : []),
    ...(partial.length ? [`; ${partial.join(", ")} show${partial.length === 1 ? "s" : ""} only part of ${partial.length === 1 ? "its" : "their"} ${partialWhat.its} (${partialWhat.why})`] : []),
  ].join("");
}
