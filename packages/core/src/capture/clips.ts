// capture_clips (#221): films a test map's Clip Run (triggers/clip-run.ts) through the Editor
// Broker with video on, then cuts the recording into one clip per Cue. The map is the clip copy
// build_test_map writes beside a test map whose spec has clips, `<Name>-clips.SC2Map`, with its clip
// list `<Name>-clips.json`. The broker copies it into `<cacheDir>/capture/maps/` (data errors hidden, and a
// lighting set when one is asked for), and filmed there with its own script, which saves the
// ClipRun bank. The capture folder is `<the test map's folder>/clip-captures/<name>/`:
//
//   clips.json         what was filmed and cut (ClipCapture)
//   recording/         the Host Adapter's video.mp4, the watch's video-stops.txt, and a still at each clip's start
//   clips/NN.mp4       each clip's HEVC master, NN its number
//   web/NN.mp4         its H.264 copy for a page, and web/NN.jpg its poster
//
// The recording has the game's sound where the Host Adapter records it (#224); the master and the
// web copy keep it, as AAC, and clips.json marks those clips `audio`.

import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { z } from "zod";

import { requireCapability, type Host } from "../host/host.js";
import { type ClipList, clipFiles, readTestMapSpec } from "../map/build-test-map.js";
import type { RunLogReport } from "../host/game-run-report.js";
import type { CaptureTourResult } from "../plugins/plugin-api.js";
import type { ClipListing } from "../triggers/clip-run.js";
import { checkCaptureName, defaultName, refuseUsedFolder, runCaptureTour, type VideoTimeline } from "./capture-tour-run.js";
import { cutEach, type CutOptions, encodeClip, hasAudio, posterFrame, type Span, videoSeconds } from "./video-cut.js";

/**
 * How long before its Cue a clip opens. The Clip Run Cues just before the clip starts, and the
 * watch notes it at its next pass: 0.1 s while recording, longer when a pass captures the clip's
 * still or runs the Host Adapter's own work. Kept at the half second the first Clip Reviews were cut
 * with, which covers a slow pass.
 */
export const CLIP_LEAD = 0.5;
/** How long past its seconds a clip may run, for an effect that lingers. */
export const CLIP_TAIL = 1;

/** A clip's span of the recording, by its number (`mark`, which its Cue carries). */
export type ClipCut = { readonly mark: number } & Span;

/** Where a clip is in the recording, in seconds into it; or missing, when its Cue wasn't seen. */
export type ClipPlace = ClipCut | { readonly mark: number; readonly missing: true };

/**
 * Where each clip is in a recording of its Clip Run: from CLIP_LEAD before its Cue to the next
 * Cue seen (or `end`, the recording's end), and no more than its seconds plus CLIP_TAIL after the
 * Cue. A clip whose Cue isn't in the timeline is missing.
 */
export function clipSpans(clips: readonly ClipListing[], timeline: VideoTimeline, end: number): ClipPlace[] {
  return clips.map(({ mark, seconds }) => {
    const at = timeline.cues.get(mark);
    if (at === undefined) return { mark, missing: true };
    const later = [...timeline.cues].filter(([other, time]) => other > mark && time > at).map(([, time]) => time);
    return { mark, from: Math.max(0, at - CLIP_LEAD), to: Math.min(end, ...later, at + (seconds + CLIP_TAIL)) };
  });
}


/** A clip's files, relative to the capture folder: its HEVC master, its web copy and the web copy's poster. */
export type ClipFiles = { readonly master: string; readonly web: string; readonly poster: string };

/** A clip's files' names: `clips/NN.mp4`, `web/NN.mp4` and `web/NN.jpg`, NN its mark, two digits at least. */
export function clipFileNames(mark: number): ClipFiles {
  const nn = String(mark).padStart(2, "0");
  return { master: `clips/${nn}.mp4`, web: `web/${nn}.mp4`, poster: `web/${nn}.jpg` };
}

/**
 * Cuts each clip's span out of `video` into `folder`, going on past one that can't be cut: the
 * HEVC master (`clips/NN.mp4`), the H.264 web copy (`web/NN.mp4`) and a poster from the middle of
 * it (`web/NN.jpg`). When the recording has a sound track, the master and the web copy keep it, as
 * AAC, and `audio` is true. A clip that fails leaves none of its files: each made clip, with its
 * files relative to `folder`, and each failed one with the reason.
 */
export async function cutClips(
  video: string,
  cuts: readonly ClipCut[],
  folder: string,
  options: CutOptions = {},
): Promise<{ readonly made: (ClipCut & ClipFiles)[]; readonly failed: (ClipCut & { readonly reason: string })[]; readonly audio: boolean }> {
  const audio = cuts.length > 0 && (await hasAudio(video));
  const { made, failed } = await cutEach(cuts, async (cut) => {
    const files = clipFileNames(cut.mark);
    const inFolder = (file: string) => path.join(folder, file);
    try {
      if (!(cut.to > cut.from)) throw new Error(`its span of the recording, ${cut.from.toFixed(2)}-${cut.to.toFixed(2)} s, is empty`);
      const spans = [{ from: cut.from, to: cut.to }];
      await encodeClip(video, spans, inFolder(files.master), "master", { ...options, audio });
      await encodeClip(video, spans, inFolder(files.web), "web", { ...options, audio });
      await posterFrame(inFolder(files.web), (cut.to - cut.from) / 2, inFolder(files.poster), options);
      return { ...cut, ...files };
    } catch (error) {
      for (const file of Object.values(files)) await rm(inFolder(file), { force: true });
      throw error;
    }
  });
  return { made, failed: failed.map(({ cut, reason }) => ({ ...cut, reason })), audio };
}

/** The test map to film: its spec file (build_test_map's), or the built test map or its clip copy. */
export type ClipsSource = { readonly spec: string } | { readonly mapPath: string };

/** The clip copy and clip list a source names: the test map's `<Name>-clips.SC2Map` and `<Name>-clips.json`. */
export async function clipSource(source: ClipsSource): Promise<{ readonly map: string; readonly list: string }> {
  const given = "spec" in source ? (await readTestMapSpec(source.spec)).map : path.resolve(source.mapPath).replace(/[\\/]+$/, "");
  const files = path.basename(given, ".SC2Map").endsWith("-clips") ? { map: given, list: given.replace(/\.SC2Map$/, ".json") } : clipFiles(given);
  // The capture is written beside it, so only in a git-ignored output/ folder, where test maps are built.
  if (!files.map.split(path.sep).slice(0, -1).includes("output")) throw new Error(`${files.map} isn't inside an output/ folder, where build_test_map writes a test map's clip copy`);
  if (!existsSync(files.map) || !existsSync(files.list)) {
    throw new Error(`No clip copy at ${files.map} with its clip list ${path.basename(files.list)}: give the test map's spec clips and build it with build_test_map first`);
  }
  return files;
}

/** One clip in clips.json: the clip list's entry, then where it is in the recording and its files, or why it has none. */
export type ClipRecord = ClipListing & {
  /** Seconds into recording/video.mp4 the clip spans. */
  readonly span?: Span;
  /** Its files, relative to the capture folder. */
  readonly files?: ClipFiles;
  /** No Cue was seen for it: the run never reached it, or the recording stopped first. */
  readonly missing?: true;
  /** Why its cut failed. */
  readonly failedCut?: string;
  /** Its master and web copy carry the game's sound. */
  readonly audio?: true;
};

/** clips.json, in the capture folder: what a Clip Review reads. */
export type ClipCapture = {
  readonly title: string;
  /** The clip copy filmed. */
  readonly map: string;
  readonly name: string;
  /** The Light set for the run, when one was. */
  readonly lighting?: string;
  /** When it was filmed (ISO). */
  readonly capturedAt: string;
  /** How the run ended: done, or ended early (the game exited, or the run never started). */
  readonly end: CaptureTourResult["end"];
  /** The recording, relative to the capture folder, when there is one. */
  readonly recording?: string;
  readonly clips: readonly ClipRecord[];
  /** The labels of the spec's clips this run left out on purpose (build_test_map's `film`). */
  readonly skipped?: readonly string[];
};

/** A clip as clips.json holds it, read back: what a Clip Review reads. */
export const ClipRecordSchema = z
  .object({
    mark: z.number().int(),
    label: z.string(),
    description: z.string().default(""),
    seconds: z.number(),
    span: z.object({ from: z.number(), to: z.number() }).optional(),
    files: z.object({ master: z.string(), web: z.string(), poster: z.string() }).optional(),
    missing: z.literal(true).optional(),
    failedCut: z.string().optional(),
    audio: z.literal(true).optional(),
  })
  .passthrough();
export type ReadClip = z.infer<typeof ClipRecordSchema>;

/** clips.json, read back. */
export const ClipCaptureSchema = z.object({ title: z.string().default(""), map: z.string().default(""), lighting: z.string().optional(), clips: z.array(ClipRecordSchema), skipped: z.array(z.string()).default([]) }).passthrough();
export type ReadClipCapture = z.infer<typeof ClipCaptureSchema>;

/** A capture_clips folder's clips.json, checked. */
export async function readClipCapture(folder: string): Promise<ReadClipCapture> {
  const file = path.join(folder, "clips.json");
  if (!existsSync(file)) throw new Error(`${folder} has no clips.json: give a capture_clips folder`);
  const parsed = ClipCaptureSchema.safeParse(JSON.parse(await readFile(file, "utf8")));
  if (!parsed.success) throw new Error(`${file} isn't a capture_clips record: ${parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ")}`);
  return parsed.data;
}

export type CaptureClipsOptions = {
  readonly host: Host;
  /** The capture folder's name; the time by default. */
  readonly name?: string;
  /** A Light id to set as the run starts and a second later, over any the map's own triggers set. */
  readonly lighting?: string;
  /** Quit games the tool didn't start instead of refusing, for an unattended run. */
  readonly quitOtherGames?: boolean;
  /** The Workspace's root, whose known-error list the game's logs are read against. */
  readonly workspaceRoot?: string;
  readonly log?: (line: string) => void;
  readonly onQueued?: (id: string) => void;
  readonly signal?: AbortSignal;
};

export type CaptureClipsResult = {
  readonly summary: string;
  readonly outputDir: string;
  readonly clipsJson: string;
  readonly capture: ClipCapture;
  /** The clips with no Cue seen, and the ones that couldn't be cut, by label. */
  readonly missing: readonly string[];
  readonly failed: readonly string[];
  /** The copy that was filmed: removed after a run that finished, kept to debug one that ended early. */
  readonly copy: string;
  /** The game's logs for this run, read after it quit (host/game-run-report.ts). */
  readonly logs: RunLogReport;
};

/** The recording's size, rate and HEVC quality, as the effect tour records (1600 wide, 30 fps, quality 0.9), with the game's sound where the Host Adapter records it. */
const VIDEO = { width: 1600, fps: 30, quality: 0.9, audio: true } as const;

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** What a run whose script never started most likely means: the game says nothing of its own. */
const NEVER_RAN =
  "Every clip is missing and the Clip Run never started, so most likely the game couldn't compile the map script: the map then loads with none of its triggers, and ScriptError.txt can stay empty. build_test_map checks the names and argument counts of the test's calls and that no function is defined twice, so look for what it can't: an argument of the wrong type, a constant or variable that doesn't exist, a syntax error, or a Mod the map loads that changed since the build. Fix it and build again before filming again";

/** What a run whose script ran but reached no clip means. */
const NO_CLIP_BEGAN = "The map's script ran but no clip began, so look at the first clip's setup: a Wait or a loop in it that doesn't end holds up the whole run";

/** Films a test map's Clip Run and cuts one clip per Cue, as above. */
export async function captureClips(source: ClipsSource, options: CaptureClipsOptions): Promise<CaptureClipsResult> {
  requireCapability(options.host, "editor.captureTour", "Filming clips");
  requireCapability(options.host, "editor.recordTour", "Filming clips");
  const { map, list: listFile } = await clipSource(source);
  const list = JSON.parse(await readFile(listFile, "utf8")) as ClipList;
  const name = options.name ?? defaultName(new Date(), "");
  checkCaptureName(name);
  const outputDir = path.join(path.dirname(map), "clip-captures", name);
  await refuseUsedFolder(outputDir, "clips.json", "a clip capture");
  const recordingDir = path.join(outputDir, "recording");
  const log = options.log ?? (() => undefined);

  if (list.clips.length === 0) throw new Error(`${listFile} lists no clips`);
  const longest = Math.max(...list.clips.map((clip) => clip.seconds));
  const capturedAt = new Date().toISOString();
  const result = await runCaptureTour(options.host, {
    source: map,
    label: `clips-${name}`,
    // The broker films a copy, with data errors hidden and the lighting set if one is asked for.
    copy: { script: "own", bank: list.bank, ...(options.lighting !== undefined ? { lighting: options.lighting } : {}) },
    record: VIDEO,
    settings: {
      // A still of each clip's start, as recording/NN.jpg, as wide as the recording, at the default JPEG quality.
      width: VIDEO.width,
      // Until the first stop, the run's lead and its first clip's setup, after the game has loaded:
      // never less than the lead plus the longest clip, so a slow load isn't taken for a run that never started.
      startSeconds: 300 + list.leadSeconds + longest,
      pressSpaceAfterSeconds: 90,
      ...(options.quitOtherGames ? { quitOtherGames: true } : {}),
    },
    outputDir: recordingDir,
    ...(options.workspaceRoot ? { knownErrors: { workspaceRoot: options.workspaceRoot } } : {}),
    log,
    ...(options.onQueued ? { onQueued: options.onQueued } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
  });
  // The broker removed a copy that finished; one that stopped early stays, to open and debug.
  const { copy } = result;

  const { recording } = result;
  const places = recording ? clipSpans(list.clips, recording.timeline, await videoSeconds(recording.video)) : list.clips.map(({ mark }) => ({ mark, missing: true as const }));
  const placed = places.filter((place): place is ClipCut => !("missing" in place));
  if (placed.length) log(`cutting ${plural(placed.length, "clip")}`);
  const { made, failed, audio } = recording ? await cutClips(recording.video, placed, outputDir) : { made: [], failed: [], audio: false };

  const clips: ClipRecord[] = list.clips.map((clip) => {
    const place = places.find((each) => each.mark === clip.mark)!;
    if ("missing" in place) return { ...clip, missing: true };
    const span: Span = { from: place.from, to: place.to };
    const cut = made.find((each) => each.mark === clip.mark);
    if (cut) return { ...clip, span, files: { master: cut.master, web: cut.web, poster: cut.poster }, ...(audio ? { audio: true as const } : {}) };
    return { ...clip, span, failedCut: failed.find((each) => each.mark === clip.mark)?.reason ?? "not cut" };
  });
  const capture: ClipCapture = {
    title: list.title,
    map,
    name,
    ...(options.lighting ? { lighting: options.lighting } : {}),
    capturedAt,
    end: result.end,
    ...(recording ? { recording: "recording/video.mp4" } : {}),
    clips,
    ...(list.skipped?.length ? { skipped: list.skipped } : {}),
  };
  await mkdir(outputDir, { recursive: true });
  const clipsJson = path.join(outputDir, "clips.json");
  await writeFile(clipsJson, `${JSON.stringify(capture, null, 2)}\n`);

  const named = (clip: ClipRecord) => `${clip.mark} (${clip.label})`;
  const missing = clips.filter((clip) => clip.missing).map(named);
  const failedClips = clips.filter((clip) => clip.failedCut !== undefined);
  const failedNames = failedClips.map(named);
  // The script never ran: no Cue, and no stop either. A crash has its own report.
  const neverRan = result.end === "never started" && missing.length === clips.length && !result.logs.sessions.some((session) => session.crash);
  const summary = [
    `Cut ${plural(made.length, "clip")} of ${list.clips.length} into ${outputDir}`,
    ...(result.end === "done" ? [] : [`: the run ended early (${result.end}), its copy kept at ${copy}`]),
    ...(recording ? [] : ["; the Host Adapter left no recording"]),
    ...(missing.length ? [`; no Cue seen for ${missing.join(", ")}`] : []),
    ...(failedNames.length ? [`; couldn't cut ${failedClips.map((clip) => `${named(clip)}: ${clip.failedCut}`).join("; ")}`] : []),
    ...(list.skipped?.length ? [`; not filmed, as the clip copy was built without them: ${list.skipped.join(", ")}`] : []),
    ...(neverRan ? [`. ${result.scriptRan ? NO_CLIP_BEGAN : NEVER_RAN}`] : []),
  ].join("");
  log(summary);
  return { summary, outputDir, clipsJson, capture, missing, failed: failedNames, copy, logs: result.logs };
}
