// Cutting clips out of a recording of the game window (a Host Adapter's video.mp4): the encoder the
// effect tour (effect-video.ts) and capture_clips (clips.ts) share. A clip is encoded again, never
// stream-copied: a copy can only start at a keyframe, and the recorder's come about a second apart
// (docs/reference/effect-tour.md). Every file is written under a `.partial` name and renamed last,
// so a file under its own name is always whole, and each ffmpeg run is bounded (runBounded): a cut
// that fails, or is stopped at its time limit, rejects and leaves nothing. A recording's sound
// track, when it has one (#224), is cut with the same spans. The recorder writes a frame only when
// the window changes, so each frame keeps its own time (`-fps_mode passthrough`, on the filter's
// time base): made constant-rate at the recording's average, a 4-minute clip's picture moved by up
// to 60 ms against its sound.

import { execFile } from "node:child_process";
import { mkdir, rename, rm } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

import { runBounded } from "../host/derive.js";

const execFileAsync = promisify(execFile);

/** A span of the recording, in seconds into it. */
export type Span = { readonly from: number; readonly to: number };

/** How ffmpeg runs: `nice` runs it at a lower priority, for a machine busy with something else. */
export type CutOptions = { readonly nice?: boolean };

/** An ffmpeg run's limits: a minute plus four seconds per second of video, and its output's size. */
export const cutLimits = (seconds: number, maxOutputBytes: number) => ({ timeoutMs: (60 + seconds * 4) * 1000, maxOutputBytes });

/** Runs ffmpeg with `args`, bounded by `limit`, under `nice` when asked. */
export const runFfmpeg = (args: readonly string[], limit: ReturnType<typeof cutLimits>, options: CutOptions = {}) =>
  options.nice ? runBounded("nice", ["-n", "10", "ffmpeg", ...args], limit) : runBounded("ffmpeg", [...args], limit);

/**
 * The filter that trims `spans` out of a stream seeked to `start` and joins them, ending in [joined];
 * with `audio`, the sound track's same spans too, ending in [joineda]. Each span is moved back by
 * its own start, not by its first frame's: the recorder writes a frame only when the window
 * changes, so the first frame can come a frame or more after the span starts, and moving the
 * picture back by that would put it ahead of the sound. The sound is padded with silence past
 * its end, so a track that stops early still gives the clip a whole one.
 */
export function joinFilter(spans: readonly Span[], start: number, audio = false): string {
  const at = (span: Span) => `start=${(span.from - start).toFixed(3)}:end=${(span.to - start).toFixed(3)}`;
  const back = (span: Span) => `PTS-${(span.from - start).toFixed(3)}/TB`;
  const trims = spans.flatMap((span, n) => [`[0:v]trim=${at(span)},setpts=${back(span)}[s${n}]`, ...(audio ? [`[0:a]apad,atrim=${at(span)},asetpts=${back(span)}[a${n}]`] : [])]);
  const inputs = spans.map((_, n) => (audio ? `[s${n}][a${n}]` : `[s${n}]`)).join("");
  return `${trims.join(";")};${inputs}concat=n=${spans.length}:v=1:a=${audio ? 1 : 0}[joined]${audio ? "[joineda]" : ""}`;
}

/** The sound track's codec and bit rate in a clip, master and web copy alike. */
const AUDIO_CODEC = ["-c:a", "aac", "-b:a", "128k"];

/** Whether a recording has a sound track, by ffprobe. */
export async function hasAudio(video: string): Promise<boolean> {
  const { stdout } = await execFileAsync("ffprobe", ["-v", "error", "-select_streams", "a", "-show_entries", "stream=index", "-of", "csv=p=0", video], { timeout: 30_000 });
  return stdout.trim() !== "";
}

/**
 * A clip's HEVC quality (hevc_videotoolbox's -q:v, 0-100): as high as the recording's, so the
 * second encode loses next to nothing more. The clips are masters, which a gallery encodes for the
 * web itself.
 */
export const CLIP_QUALITY = 90;

/**
 * libx265's constant rate factor and preset where ffmpeg has no VideoToolbox: 18 is about where
 * x265 stops losing anything the eye sees (its default is 28), the look of CLIP_QUALITY. `fast`
 * keeps a long clip inside cutLimits' time on a machine with no hardware encoder.
 */
const CLIP_CRF = 18;
const CLIP_PRESET = "fast";

/**
 * The master's HEVC encoder from `encoders`, what `ffmpeg -encoders` lists: hevc_videotoolbox
 * where ffmpeg has it (a Mac's hardware encoder), else libx265, both tagged hvc1 so QuickTime plays
 * them. Throws when ffmpeg has neither. Exported for its test: callers only ever encode a clip.
 */
export function hevcCodec(encoders: string): string[] {
  const listed = new Set(encoders.split("\n").map((line) => line.trim().split(/\s+/)[1]));
  if (listed.has("hevc_videotoolbox")) return ["-c:v", "hevc_videotoolbox", "-q:v", String(CLIP_QUALITY), "-tag:v", "hvc1"];
  if (listed.has("libx265")) return ["-c:v", "libx265", "-crf", String(CLIP_CRF), "-preset", CLIP_PRESET, "-x265-params", "log-level=error", "-tag:v", "hvc1"];
  throw new Error("Can't cut an HEVC clip: this machine's ffmpeg has neither hevc_videotoolbox nor libx265 (ffmpeg -encoders lists them)");
}

/** The master's encoder, asked of ffmpeg once a process (a failure is asked again next time). */
let masterCodec: Promise<string[]> | undefined;
function masterCodecOnce(): Promise<string[]> {
  masterCodec ??= execFileAsync("ffmpeg", ["-hide_banner", "-encoders"], { timeout: 30_000, maxBuffer: 4 * 1024 * 1024 }).then(
    ({ stdout }) => hevcCodec(stdout),
    (error: unknown) => {
      masterCodec = undefined;
      throw error;
    },
  );
  return masterCodec;
}

/** The largest clip written, in bytes: a clip is seconds long, a few MB at CLIP_QUALITY. */
const CLIP_MAX_BYTES = 200 * 1024 * 1024;

/** The web copy's width, H.264 constant rate factor and preset: what the gallery's import uses, a few MB for 20 clips of 5-10 s. */
export const WEB_WIDTH = 960;
const WEB_CRF = 28;
const WEB_PRESET = "slow";

/**
 * How a clip is encoded. `master`: HEVC at the recording's size and CLIP_QUALITY, with whichever
 * encoder ffmpeg has (hevcCodec). `web`: H.264 WEB_WIDTH wide, yuv420p, with its index at the
 * front (`+faststart`), which every browser plays as it loads.
 */
export type ClipEncoding = "master" | "web";

const encoderArgs = async (encoding: ClipEncoding): Promise<{ filter: string; out: string; codec: string[] }> =>
  encoding === "master"
    ? { filter: "", out: "[joined]", codec: await masterCodecOnce() }
    : { filter: `;[joined]scale=${WEB_WIDTH}:-2,format=yuv420p[web]`, out: "[web]", codec: ["-c:v", "libx264", "-crf", String(WEB_CRF), "-preset", WEB_PRESET, "-movflags", "+faststart"] };

/** Writes `file` whole, or not at all: `write` writes its `.partial`, which is renamed once done and removed when it fails. */
async function whole(file: string, write: (partial: string) => Promise<unknown>): Promise<string> {
  const partial = `${file}.partial`;
  await mkdir(path.dirname(file), { recursive: true });
  try {
    await write(partial);
    await rename(partial, file);
    return file;
  } catch (error) {
    await rm(partial, { force: true });
    throw error;
  }
}

/**
 * Encodes `spans` of `video`, joined in order, into `file` as `encoding` says, with the same spans
 * of its sound track, as AAC, when `audio` says it has one. Rejects, leaving no file, when the
 * encode fails or runs past its limits.
 */
export async function encodeClip(video: string, spans: readonly Span[], file: string, encoding: ClipEncoding, options: CutOptions & { readonly audio?: boolean } = {}): Promise<string> {
  if (spans.length === 0) throw new Error(`No spans to cut into ${file}`);
  const start = spans[0]!.from;
  const reach = spans[spans.length - 1]!.to - start;
  const { filter, out, codec } = await encoderArgs(encoding);
  const sound = options.audio ? ["-map", "[joineda]", ...AUDIO_CODEC] : ["-an"];
  return whole(file, (partial) =>
    runFfmpeg(
      ["-v", "error", "-y", "-ss", start.toFixed(3), "-t", reach.toFixed(3), "-i", video, "-filter_complex", joinFilter(spans, start, options.audio) + filter, "-map", out, ...sound, ...codec, "-fps_mode", "passthrough", "-enc_time_base", "filter", "-fs", String(CLIP_MAX_BYTES), "-f", "mp4", partial],
      cutLimits(reach, CLIP_MAX_BYTES),
      options,
    ),
  );
}

/** Writes the frame `seconds` into `clip` as a JPEG, `file`. */
export async function posterFrame(clip: string, seconds: number, file: string, options: CutOptions = {}): Promise<string> {
  return whole(file, (partial) =>
    runFfmpeg(["-v", "error", "-y", "-ss", seconds.toFixed(3), "-i", clip, "-an", "-frames:v", "1", "-q:v", "3", "-c:v", "mjpeg", "-f", "image2", "-update", "1", partial], cutLimits(1, 20 * 1024 * 1024), options),
  );
}

/** A cut that couldn't be made, and why. */
export type FailedCut<Cut> = { readonly cut: Cut; readonly reason: string };

/**
 * Makes each of `cuts` with `cut`, `jobs` at a time, going on past one that fails: each made cut's
 * result in the order `cuts` gives them, and each failed one with its reason.
 */
export async function cutEach<Cut, Result>(cuts: readonly Cut[], cut: (each: Cut) => Promise<Result>, { jobs = 1, onFailed }: { readonly jobs?: number; readonly onFailed?: (failed: FailedCut<Cut>) => void } = {}): Promise<{ readonly made: Result[]; readonly failed: FailedCut<Cut>[] }> {
  const made: { index: number; result: Result }[] = [];
  const failed: { index: number; failed: FailedCut<Cut> }[] = [];
  let next = 0;
  const worker = async () => {
    while (next < cuts.length) {
      const index = next++;
      const each = cuts[index]!;
      try {
        made.push({ index, result: await cut(each) });
      } catch (error) {
        const failure = { cut: each, reason: (error as Error).message };
        failed.push({ index, failed: failure });
        onFailed?.(failure);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, jobs) }, worker));
  const inOrder = <T extends { index: number }>(list: T[]) => list.sort((a, b) => a.index - b.index);
  return { made: inOrder(made).map((each) => each.result), failed: inOrder(failed).map((each) => each.failed) };
}

/** A recording's length in seconds, by ffprobe. */
export async function videoSeconds(video: string): Promise<number> {
  const { stdout } = await execFileAsync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", video], { timeout: 30_000 });
  const seconds = Number(stdout.trim());
  if (!Number.isFinite(seconds)) throw new Error(`ffprobe gave no length for ${video}`);
  return seconds;
}
