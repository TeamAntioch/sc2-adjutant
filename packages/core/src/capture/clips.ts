// capture_clips (#221): films a test map's Clip Run (triggers/clip-run.ts) through the Editor
// Broker with video on, then cuts the recording into one clip per Cue. The map is the clip copy
// build_test_map writes beside a test map whose spec has clips, `<Name>-clips.SC2Map`, with its clip
// list `<Name>-clips.json`. It is copied into `<cacheDir>/capture/maps/` (data errors hidden, and a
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
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { requireCapability, type Host } from "../host/host.js";
import { hostContext } from "../host/machine-config.js";
import { type ClipList, clipFiles, readTestMapSpec } from "../map/build-test-map.js";
import { CAPTURE_MAPS_FOLDER, type CaptureTourResult, type GameProcess } from "../plugins/plugin-api.js";
import type { ClipListing } from "../triggers/clip-run.js";
import { withCustomScript, withCustomScriptInMapScript } from "../triggers/custom-script.js";
import { galaxyString, hideErrorsDuringTest } from "./capture-copy.js";
import { VIDEO_STOPS_FILE } from "./capture-tour.js";
import { runBrokeredCapture } from "./editor-broker-client.js";
import { parseVideoStops, type VideoTimeline } from "./effect-video.js";
import { checkCaptureName, defaultName, refuseUsedFolder } from "./stop-tour.js";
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
};

export type CaptureClipsOptions = {
  readonly host: Host;
  /** The capture folder's name; the time by default. */
  readonly name?: string;
  /** A Light id to set as the run starts and a second later, over any the map's own triggers set. */
  readonly lighting?: string;
  /** Quit games the tool didn't start instead of refusing, for an unattended run. */
  readonly quitOtherGames?: boolean;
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
  readonly run: { readonly games: readonly GameProcess[]; readonly startedAt?: string };
};

/** The recording's size, rate and HEVC quality, as the effect tour records (1600 wide, 30 fps, quality 0.9), with the game's sound. */
const VIDEO = { width: 1600, fps: 30, quality: 0.9, audio: true } as const;

/** The custom script that sets a lighting in the filmed copy. */
const LIGHTING_SCRIPT_ID = "ClipCaptureLighting";
const LIGHTING_INIT = "ClipCapture_LightingInit";

/** Galaxy that sets `lighting` as the map starts and again a second later, after the map's own initialization triggers. */
export function lightingScript(lighting: string): string {
  return `bool ClipCapture_Lighting (bool testConds, bool runActions) {
    GameSetLighting(${galaxyString(lighting)}, 0.0);
    Wait(1.0, c_timeReal);
    GameSetLighting(${galaxyString(lighting)}, 0.0);
    return true;
}

void ${LIGHTING_INIT} () {
    TriggerAddEventMapInit(TriggerCreate("ClipCapture_Lighting"));
}`;
}

/** Copies the clip copy to `copy`, with data errors hidden during the run and `lighting` set if given. */
async function writeFilmedCopy(map: string, copy: string, lighting: string | undefined): Promise<void> {
  await rm(copy, { recursive: true, force: true });
  await mkdir(path.dirname(copy), { recursive: true });
  await cp(map, copy, { recursive: true });
  await writeFile(path.join(copy, "MapInfo"), hideErrorsDuringTest(await readFile(path.join(copy, "MapInfo"))));
  if (lighting === undefined) return;
  const script = lightingScript(lighting);
  const triggers = path.join(copy, "Triggers");
  await writeFile(triggers, withCustomScript(existsSync(triggers) ? await readFile(triggers, "utf8") : undefined, LIGHTING_SCRIPT_ID, script, LIGHTING_INIT));
  const mapScript = path.join(copy, "MapScript.galaxy");
  await writeFile(mapScript, withCustomScriptInMapScript(await readFile(mapScript, "utf8"), LIGHTING_SCRIPT_ID, script, LIGHTING_INIT));
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** Films a test map's Clip Run and cuts one clip per Cue, as above. */
export async function captureClips(source: ClipsSource, options: CaptureClipsOptions): Promise<CaptureClipsResult> {
  requireCapability(options.host, "editor.captureTour", "Filming clips");
  const { map, list: listFile } = await clipSource(source);
  const list = JSON.parse(await readFile(listFile, "utf8")) as ClipList;
  const name = options.name ?? defaultName(new Date(), "");
  checkCaptureName(name);
  const outputDir = path.join(path.dirname(map), "clip-captures", name);
  await refuseUsedFolder(outputDir, "clips.json", "a clip capture");
  const recordingDir = path.join(outputDir, "recording");
  const log = options.log ?? (() => undefined);

  const copy = path.join(hostContext(options.host.machine).requirePath("cacheDir"), CAPTURE_MAPS_FOLDER, `${path.basename(map, ".SC2Map")} ${name}.SC2Map`);
  await writeFilmedCopy(map, copy, options.lighting);
  if (list.clips.length === 0) throw new Error(`${listFile} lists no clips`);
  const longest = Math.max(...list.clips.map((clip) => clip.seconds));
  const capturedAt = new Date().toISOString();
  const result = await runBrokeredCapture(
    options.host,
    {
      kind: "map",
      source: copy,
      label: `clips-${name}`,
      copy: false,
      bank: list.bank,
      settings: {
        // A still of each clip's start, as recording/NN.jpg, at the stills' usual size and JPEG quality.
        frameDigits: 2,
        width: VIDEO.width,
        quality: 85,
        // Until the first stop, the run's lead and its first clip's setup, after the game has loaded:
        // never less than the lead plus the longest clip, so a slow load isn't taken for a run that never started.
        startSeconds: 300 + list.leadSeconds + longest,
        pressSpaceAfterSeconds: 90,
        video: VIDEO,
        ...(options.quitOtherGames ? { quitOtherGames: true } : {}),
      },
      outputDir: recordingDir,
    },
    { log, ...(options.onQueued ? { onQueued: options.onQueued } : {}), ...(options.signal ? { signal: options.signal } : {}) },
  );
  // A copy that stopped early stays, to open and debug.
  if (result.end === "done") await rm(copy, { recursive: true, force: true });

  const video = path.join(recordingDir, "video.mp4");
  const stops = path.join(recordingDir, VIDEO_STOPS_FILE);
  const recorded = existsSync(video) && existsSync(stops);
  const places = recorded ? clipSpans(list.clips, parseVideoStops(await readFile(stops, "utf8")), await videoSeconds(video)) : list.clips.map(({ mark }) => ({ mark, missing: true as const }));
  const placed = places.filter((place): place is ClipCut => !("missing" in place));
  if (placed.length) log(`cutting ${plural(placed.length, "clip")}`);
  const { made, failed, audio } = await cutClips(video, placed, outputDir);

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
    ...(recorded ? { recording: "recording/video.mp4" } : {}),
    clips,
  };
  await mkdir(outputDir, { recursive: true });
  const clipsJson = path.join(outputDir, "clips.json");
  await writeFile(clipsJson, `${JSON.stringify(capture, null, 2)}\n`);

  const named = (clip: ClipRecord) => `${clip.mark} (${clip.label})`;
  const missing = clips.filter((clip) => clip.missing).map(named);
  const failedClips = clips.filter((clip) => clip.failedCut !== undefined);
  const failedNames = failedClips.map(named);
  const summary = [
    `Cut ${plural(made.length, "clip")} of ${list.clips.length} into ${outputDir}`,
    ...(result.end === "done" ? [] : [`: the run ended early (${result.end}), its copy kept at ${copy}`]),
    ...(recorded ? [] : ["; the Host Adapter left no recording"]),
    ...(missing.length ? [`; no Cue seen for ${missing.join(", ")}`] : []),
    ...(failedNames.length ? [`; couldn't cut ${failedClips.map((clip) => `${named(clip)}: ${clip.failedCut}`).join("; ")}`] : []),
  ].join("");
  log(summary);
  return { summary, outputDir, clipsJson, capture, missing, failed: failedNames, copy, run: { games: result.games ?? [], ...(result.startedAt ? { startedAt: result.startedAt } : {}) } };
}
