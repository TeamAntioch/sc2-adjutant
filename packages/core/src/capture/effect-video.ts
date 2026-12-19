// The effect tour's video: cuts a recording of a batch's tour (the Host Adapter's video.mp4 and
// video-stops.txt) into one short clip per effect, and picks the frames where most is on screen.
// A screenshot misses what's over before it's taken: Heroes impacts, and SC2's own, burst 30-100 ms
// into Birth, and their particles live a few tenths of a second (sc2-research
// docs/research/hots-effects/particles.md). The watch notes Stop times only to a tenth of a second
// or so, too coarse to aim at a burst, so the frames are picked by what they show: the most changed
// from a frame of the host on the pad just before the effect was attached.

import { copyFile, mkdir, mkdtemp, readFile, rename, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import type { VideoTimeline } from "./capture-tour-run.js";
import type { EffectCue, EffectEvent, EffectPlan, EffectShot } from "./effect-tour.js";
import { cutLimits, type CutOptions, encodeClip, joinFilter, runFfmpeg } from "./video-cut.js";

export { CLIP_QUALITY, type CutOptions } from "./video-cut.js";

/**
 * One effect's place in the video, in seconds: `base` is a frame of the host on the pad before the
 * effect is attached; frames are searched from `base` to `searchEnd`, before the host moves; the
 * clip runs from `base` to `end`. An `open` segment's end is its last stop's hold, not the next
 * effect's reset Cue: the last effect placed, whose events can come after the last stop the watch noted.
 */
export type EffectSegment = { readonly effect: number; readonly base: number; readonly searchEnd: number; readonly end: number; readonly open?: true };

/**
 * How long after its Cue an effect's base frame is. The tour Cues once the pad is reset and attaches
 * the effect a second later; the watch notes the Cue a little late (a 0.1 s poll, more when a pass
 * runs long), so the base is a little after the noted time and still a bare pad as long as the
 * Cue is noted under 0.8 s late.
 */
export const BASE_AFTER_CUE = 0.2;

/** The tour's wait on the bare pad before each attach (FxTour_Reset), in real seconds, in a recording made before the tour saved any Cue. */
const RESET_WAIT = 0.5;

/**
 * Where each effect is in the video. Its Cue (saved once its pad is reset) places it: the base
 * frame is BASE_AFTER_CUE later. A recording without Cues places it by the previous effect's
 * last stop instead: after that frame's hold, the tour resets the pad and waits
 * RESET_WAIT, and the base is the middle of that wait. The first effect of such a recording has
 * no previous one: its base is `leadIn(effect)` seconds before its first stop, the time the tour
 * spends from the attach to that frame, plus half the reset wait. The search ends at its stand
 * frame's stop (the host moves only after it), else its last stop; the clip ends at the next
 * effect's reset Cue (its base, without Cues), or `hold` after its own last stop, open then. An
 * effect with no timed stop has no segment.
 */
export function effectSegments(shots: readonly EffectShot[], timeline: VideoTimeline, hold: number, leadIn: (effect: number) => number = () => 4): EffectSegment[] {
  const effects = [...new Set(shots.map((shot) => shot.effect))].sort((a, b) => a - b);
  const placed: { effect: number; base: number; reset: number | undefined; searchEnd: number; last: number }[] = [];
  let previousLast: number | undefined;
  for (const effect of effects) {
    const timed = shots.filter((shot) => shot.effect === effect && timeline.stops.has(shot.stop));
    if (timed.length === 0) {
      previousLast = undefined;
      continue;
    }
    const times = timed.map((shot) => timeline.stops.get(shot.stop)!);
    const first = Math.min(...times);
    const last = Math.max(...times);
    const cue = timeline.cues.get(effect + 1);
    const base =
      cue !== undefined
        ? cue + BASE_AFTER_CUE
        : previousLast !== undefined
          ? previousLast + hold + RESET_WAIT / 2
          : first - leadIn(effect) - RESET_WAIT / 2;
    const stand = timeline.stops.get(timed.find((shot) => shot.label === "stand")?.stop ?? -1);
    placed.push({ effect, base: Math.max(0, Math.min(base, first)), reset: cue, searchEnd: stand ?? last, last });
    previousLast = last;
  }
  return placed.map((each, n) => {
    const next = placed[n + 1];
    const bounded = next !== undefined && next.effect === each.effect + 1;
    const end = bounded ? (next.reset ?? next.base) : each.last + hold;
    return { effect: each.effect, base: each.base, searchEnd: Math.max(each.base, each.searchEnd), end: Math.max(each.searchEnd, end), ...(bounded ? {} : { open: true as const }) };
  });
}

/** What a kept span of a clip shows. */
export type ClipPart = "attach" | "move" | "destroy" | "death";

/** A span of the recording a clip keeps, in seconds into it, and what it shows (more than one part when their windows touch). */
export type ClipSpan = { readonly parts: readonly ClipPart[]; readonly from: number; readonly to: number };

/**
 * How one effect's clip is cut: the spans it keeps, in time order, joined into one clip; how far
 * into the recording its frames are searched (the kept spans up to there); and, for a missile or
 * a model with ribbons, the span of its move, where its trail is.
 */
export type EffectCut = { readonly spans: readonly ClipSpan[]; readonly searchEnd: number; readonly trail?: ClipSpan };

/** The whole segment as one span, searched to its searchEnd: the cut before phases. */
export const wholeCut = (segment: EffectSegment): EffectCut => ({ spans: [{ parts: ["attach", "move", "destroy", "death"], from: segment.base, to: segment.end }], searchEnd: segment.searchEnd });

/** How much of a looping Stand a clip keeps after Birth. */
const STAND_KEEP = 0.8;
/**
 * How long a clip keeps before an event's Cue, and after the event ends. A Cue is noted up to a
 * poll late (0.1 s while recording, capture-tour.ts), more when a pass runs long: the move's start
 * and the Destroy are Cued as a frame's hold ends, when the watch can still be finishing that
 * frame's capture. So a span opens LEAD before its Cue, and a long Death ends LEAD before the next
 * effect's reset Cue, as its copy is removed then.
 */
const LEAD = 0.4;
const TAIL = 0.3;
/**
 * How much bare pad a clip opens on before the attach's Cue: the frame the picks are scored
 * against, so it has to be bare even when the Cue is noted late. The tour waits a second on the
 * bare pad before the attach when it records (FxTour_Reset, effect-tour.ts's WAIT.padRecorded),
 * which this must stay under.
 */
const BARE_LEAD = 0.5;
/** How long a clip keeps after a plain Destroy, for particles that linger. */
const DESTROY_KEEP = 1.25;

/**
 * The phases of one effect's clip, each from the Cue the tour saved just before its event
 * (effectTourScript, batch `cues`): the attach and Birth, then STAND_KEEP of a looping Stand (all
 * of one that plays once); the whole move, from its start's Cue to its end's; the Destroy and what
 * lingers after it; the Death. The holds between, where the stills are taken and little moves, are
 * dropped. Each span opens LEAD before its Cue (BARE_LEAD for the attach) and ends TAIL after its
 * event; how long an animation runs comes from `plan`, its game seconds taken as real ones, as
 * Test Document runs them. A move whose end's Cue is missing ends `plan.move` after its start; an
 * event whose Cue is missing is left out. Without the attach's Cue (a recording made before the
 * tour Cued each event) the clip is the whole segment. Windows that touch are joined, and none
 * leaves the segment, but an open one's end gives way to its events: a Death or Destroy Cued after
 * the last stop the watch noted is kept whole. A missile's or ribbon model's frames are searched through its move, where its
 * trail is; others' up to the stand frame.
 */
export function effectCut(segment: EffectSegment, cues: readonly EffectCue[], plan: Pick<EffectPlan, "birth" | "standShot" | "standLoops" | "move" | "death" | "fast">, timeline: VideoTimeline): EffectCut {
  const at = new Map<EffectEvent, number>();
  for (const each of cues) {
    const time = each.effect === segment.effect ? timeline.cues.get(each.cue) : undefined;
    if (time !== undefined) at.set(each.event, time);
  }
  const attach = at.get("attach");
  if (attach === undefined) return wholeCut(segment);
  const windows: ClipSpan[] = [];
  const keep = plan.standLoops ? STAND_KEEP : Math.max(STAND_KEEP, 2 * plan.standShot + TAIL);
  windows.push({ parts: ["attach"], from: attach - BARE_LEAD, to: attach + 2 * plan.birth + keep });
  const started = at.get("move-start");
  let trail: ClipSpan | undefined;
  if (plan.move > 0 && started !== undefined) {
    trail = { parts: ["move"], from: started - LEAD, to: (at.get("move-end") ?? started + plan.move) + TAIL };
    windows.push(trail);
  }
  const destroyed = at.get("destroy");
  if (destroyed !== undefined) windows.push({ parts: ["destroy"], from: destroyed - LEAD, to: destroyed + DESTROY_KEEP });
  const dies = at.get("death");
  // The copy is removed and the next effect's pad reset a hold after the death frame, a long Death
  // cut short: the window ends before that reset's Cue.
  if (plan.death > 0 && dies !== undefined) windows.push({ parts: ["death"], from: dies - LEAD, to: segment.open ? dies + 2 * plan.death + TAIL : Math.min(dies + 2 * plan.death + TAIL, segment.end - LEAD) });
  const end = segment.open ? Math.max(segment.end, ...windows.map((each) => each.to)) : segment.end;
  const spans: ClipSpan[] = [];
  for (const window of windows
    .map((each) => ({ ...each, from: Math.max(segment.base, each.from), to: Math.min(end, each.to) }))
    .filter((each) => each.to > each.from)
    .sort((a, b) => a.from - b.from)) {
    const last = spans[spans.length - 1];
    if (last && window.from <= last.to) spans[spans.length - 1] = { parts: [...last.parts, ...window.parts], from: last.from, to: Math.max(last.to, window.to) };
    else spans.push(window);
  }
  const attachEnd = spans[0]?.to ?? segment.searchEnd;
  const fastTrail = plan.fast && trail ? spans.find((span) => span.parts.includes("move")) : undefined;
  return {
    spans,
    searchEnd: fastTrail ? fastTrail.to : Math.max(attachEnd, segment.searchEnd),
    ...(fastTrail ? { trail: { parts: ["move"], from: Math.max(fastTrail.from, trail!.from), to: Math.min(fastTrail.to, trail!.to) } } : {}),
  };
}

/** The spans of `spans` up to `end`, in time order. */
export function spansUntil(spans: readonly ClipSpan[], end: number): ClipSpan[] {
  return spans.filter((span) => span.from < end).map((span) => (span.to > end ? { ...span, to: end } : span));
}

/** A span's place once the spans are joined: seconds into the joined clip where it starts and ends. */
export function joinedPlace(spans: readonly ClipSpan[], from: number, to: number): [number, number] {
  let offset = 0;
  let start = Infinity;
  let end = -Infinity;
  for (const span of spans) {
    const a = Math.max(span.from, from);
    const b = Math.min(span.to, to);
    if (b > a) {
      start = Math.min(start, offset + a - span.from);
      end = Math.max(end, offset + b - span.from);
    }
    offset += span.to - span.from;
  }
  return [start, end];
}

/**
 * The `count` frames that changed most, by `scores` (one per frame), at least `minGap` frames
 * apart so they don't all show the same instant; in time order. Frames scoring under `floor` are
 * never picked: a stretch where nothing happened gives none.
 */
export function pickPeaks(scores: readonly number[], count: number, minGap: number, floor = 0): number[] {
  const order = scores.map((score, frame) => ({ score, frame })).sort((a, b) => b.score - a.score || a.frame - b.frame);
  const picked: number[] = [];
  for (const { score, frame } of order) {
    if (picked.length >= count || score < floor) break;
    if (picked.every((other) => Math.abs(other - frame) >= minGap)) picked.push(frame);
  }
  return picked.sort((a, b) => a - b);
}

/** How much a grey pixel must change to count: past the video's compression noise. */
const PIXEL_CHANGE = 16;

/**
 * How far each frame is from the first: the percentage of its grey pixels that changed by more
 * than PIXEL_CHANGE. A share, not a mean difference, so a small effect seen from far off (a Psi
 * Storm filmed whole is about 1% of the frame) still stands out of the noise.
 */
export function changeScores(frames: Uint8Array, frameBytes: number, threshold = PIXEL_CHANGE): number[] {
  const count = Math.floor(frames.length / frameBytes);
  const scores: number[] = [];
  for (let n = 0; n < count; n++) {
    let changed = 0;
    for (let i = 0; i < frameBytes; i++) if (Math.abs(frames[n * frameBytes + i]! - frames[i]!) > threshold) changed++;
    scores.push((100 * changed) / frameBytes);
  }
  return scores;
}

/**
 * How much bright that the first frame hasn't each frame shows: the percentage of its grey pixels
 * brighter than all but the first frame's brightest 0.1%, by more than `threshold`, less the first
 * frame's own. Unlike changeScores it hardly moves when the camera does, since the ground is the
 * same dark whichever patch of it is in view, so it finds a trail while the camera follows the host.
 */
export function brightScores(frames: Uint8Array, frameBytes: number, threshold = PIXEL_CHANGE): number[] {
  const count = Math.floor(frames.length / frameBytes);
  if (count === 0) return [];
  const sorted = Uint8Array.from(frames.subarray(0, frameBytes)).sort();
  const level = sorted[Math.min(frameBytes - 1, Math.floor(frameBytes * 0.999))]! + threshold;
  const bright = (n: number): number => {
    let over = 0;
    for (let i = 0; i < frameBytes; i++) if (frames[n * frameBytes + i]! > level) over++;
    return over;
  };
  const first = bright(0);
  const scores: number[] = [];
  for (let n = 0; n < count; n++) scores.push((100 * (bright(n) - first)) / frameBytes);
  return scores;
}

/** The size the frames are compared at, and their rate. */
const PROBE_WIDTH = 320;
const PROBE_HEIGHT = 180;
const PROBE_FPS = 30;
/** How many peak frames an effect gets, and how far apart, in seconds. */
const PEAKS = 4;
const PEAK_GAP = 0.15;
/** Under this share of changed pixels (percent) a frame shows nothing new: noise, or the host's idle animation. */
const CHANGE_FLOOR = 0.05;
/** How many of a missile's peak frames are kept for its move, and the share of new bright pixels (percent) under which a moving frame shows no trail. */
const TRAIL_PEAKS = 2;
const TRAIL_FLOOR = 0.05;

/** What one effect's clip and frames came to. */
export type EffectVideoResult = {
  readonly effect: number;
  readonly clip: string;
  /** The spans of the recording the clip keeps, joined in this order. */
  readonly spans: readonly ClipSpan[];
  /** The picked frames' files, and each one's seconds into the clip. */
  readonly peaks: readonly { readonly file: string; readonly seconds: number }[];
};

/** How long a trail's clip keeps of its host before the trail first shows. */
const TRAIL_LEAD = 0.3;

/** The time in the recording of `seconds` into `spans` joined; past their end, the last span's end. */
export function recordingTime(spans: readonly ClipSpan[], seconds: number): number {
  let left = seconds;
  for (const span of spans) {
    if (left < span.to - span.from) return span.from + left;
    left -= span.to - span.from;
  }
  return spans[spans.length - 1]?.to ?? seconds;
}

/**
 * A trail's clip, without what shows nothing: given each scored frame's time in the recording and
 * its new bright (brightScores), the move starts TRAIL_LEAD before the trail first shows, and an
 * attach, Destroy or Death span with no frame over TRAIL_FLOOR is dropped. A missile or a ribbon
 * model draws nothing until it moves, so these were a bare host. When the move shows nothing
 * either (a dark or faint trail, which new bright can't see), the spans are kept as they are.
 */
export function trimToTrail(spans: readonly ClipSpan[], trail: ClipSpan, scored: readonly { readonly time: number; readonly score: number }[]): ClipSpan[] {
  const onset = scored.find((each) => each.time >= trail.from && each.time < trail.to && each.score >= TRAIL_FLOOR)?.time;
  if (onset === undefined) return [...spans];
  const shows = (from: number, to: number) => scored.some((each) => each.time >= from && each.time < to && each.score >= TRAIL_FLOOR);
  const kept: ClipSpan[] = [];
  for (const span of spans) {
    if (span.parts.includes("move")) {
      const from = Math.max(span.from, onset - TRAIL_LEAD);
      kept.push(shows(span.from, from) ? span : { ...span, from });
    } else if (shows(span.from, span.to)) {
      kept.push(span);
    }
  }
  return kept;
}

/**
 * Cuts `segment` of `video` into `<outDir>/clips/<name>.mp4`, keeping `cut`'s spans joined in
 * order (the whole segment by default), and writes its peak frames as `<outDir>/peaks/<name>-<n>.jpg`.
 * `name` is usually the effect's number. The clip is HEVC at the recording's size and CLIP_QUALITY.
 * It is encoded again, not copied: a copy can only start at a keyframe, the recorder's come about a
 * second apart, and the bare pad before an attach can be as short as 0.3 s, so a copied clip would
 * start on the previous effect. The peaks are searched in the clip's spans up to `cut.searchEnd`,
 * so each one's seconds are into the clip. A cut with a `trail` keeps TRAIL_PEAKS of them for the
 * frames of the move with the most new bright on screen, where the camera moves too, and is trimmed
 * of the spans that show nothing (trimToTrail); with its attach dropped, all its picks are of the trail.
 * The clip is encoded under a `.partial` name and renamed last, so `<name>.mp4` is always whole: a
 * cut that fails, or is stopped at its time limit, rejects and leaves neither a clip nor peaks.
 */
export async function cutEffect(video: string, segment: EffectSegment, outDir: string, name: string, cut: EffectCut = wholeCut(segment), options: CutOptions = {}): Promise<EffectVideoResult> {
  const planned = cut.spans.length ? cut.spans : wholeCut(segment).spans;
  const start = planned[0]!.from;
  const searched = spansUntil(planned, cut.searchEnd);
  // A trail's clip is probed whole, to see which of its spans show anything; the rest only as far as they're searched.
  const probe = cut.trail ? [...planned] : searched.length ? searched : [{ ...planned[0]!, to: Math.min(planned[0]!.to, start + 0.1) }];
  const probeReach = probe[probe.length - 1]!.to - start;
  const probeSeconds = Math.max(0.1, probe.reduce((sum, span) => sum + span.to - span.from, 0));
  const clips = path.join(outDir, "clips");
  const peaksDir = path.join(outDir, "peaks");
  await mkdir(clips, { recursive: true });
  await mkdir(peaksDir, { recursive: true });
  const clip = path.join(clips, `${name}.mp4`);
  let encoded = false;
  const peaks: { file: string; seconds: number }[] = [];

  const scratch = await mkdtemp(path.join(os.tmpdir(), "effect-video-"));
  try {
    const raw = path.join(scratch, "frames.gray");
    const frameBytes = PROBE_WIDTH * PROBE_HEIGHT;
    const frameCount = Math.ceil(probeSeconds * PROBE_FPS + 2);
    // One decode for both: the small grey frames that are scored and the full frames to keep, from
    // the same resampled stream, so a picked frame is the one scored. Seeking for each picked frame
    // instead can land a frame off in a recording whose frames come unevenly, and a burst lasts three.
    await runFfmpeg(
      [
        "-v", "error", "-y", "-ss", start.toFixed(3), "-t", probeReach.toFixed(3), "-i", video, "-an",
        "-filter_complex", `${joinFilter(probe, start)};[joined]fps=${PROBE_FPS},split=2[probe][full];[probe]scale=${PROBE_WIDTH}:${PROBE_HEIGHT},format=gray[grey]`,
        "-map", "[grey]", "-f", "rawvideo", raw,
        "-map", "[full]", "-q:v", "3", path.join(scratch, "%05d.jpg"),
      ],
      cutLimits(probeReach, frameCount * (frameBytes + 2 * 1024 * 1024)),
      options,
    );
    const frames = new Uint8Array(await readFile(raw));
    const scores = changeScores(frames, frameBytes);
    const times = scores.map((_, frame) => recordingTime(probe, frame / PROBE_FPS));
    const gap = Math.round(PEAK_GAP * PROBE_FPS);
    let spans: readonly ClipSpan[] = planned;
    let picked: number[];
    if (cut.trail) {
      const trail = cut.trail;
      const bright = brightScores(frames, frameBytes);
      spans = trimToTrail(planned, trail, times.map((time, frame) => ({ time, score: bright[frame]! })));
      const inClip = (frame: number) => spans.some((span) => times[frame]! >= span.from && times[frame]! < span.to);
      const moving = (frame: number) => times[frame]! >= trail.from && times[frame]! < trail.to;
      const before = (frame: number) => times[frame]! < cut.searchEnd && !moving(frame) && inClip(frame);
      // With its bare attach dropped, all its picks are of the trail.
      const room = scores.some((_, frame) => before(frame)) ? TRAIL_PEAKS : PEAKS;
      const trailFrames = pickPeaks(bright.map((score, frame) => (moving(frame) && inClip(frame) ? score : -1)), room, gap, TRAIL_FLOOR);
      const others = pickPeaks(scores.map((score, frame) => (before(frame) ? score : -1)), PEAKS - trailFrames.length, gap, CHANGE_FLOOR);
      picked = [...trailFrames, ...others].sort((a, b) => a - b);
    } else {
      picked = pickPeaks(scores, PEAKS, gap, CHANGE_FLOOR);
    }
    // Encoded before the peaks are kept, so a cut that fails leaves neither.
    await encodeClip(video, spans, clip, "master", options);
    encoded = true;
    for (const [n, frame] of picked.entries()) {
      const file = path.join(peaksDir, `${name}-${n + 1}.jpg`);
      // Into the clip as cut: the same as into the probe unless a trail's spans were trimmed.
      const time = times[frame]!;
      peaks.push({ file, seconds: joinedPlace(spans, time, time + 1e-6)[0] });
      await rename(path.join(scratch, `${String(frame + 1).padStart(5, "0")}.jpg`), file).catch(() => copyFile(path.join(scratch, `${String(frame + 1).padStart(5, "0")}.jpg`), file));
    }
    return { effect: segment.effect, clip, spans, peaks };
  } catch (error) {
    // A clip there from before stays whole unless this cut replaced it.
    for (const file of [...(encoded ? [clip] : []), ...peaks.map((peak) => peak.file)]) await rm(file, { force: true });
    throw error;
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
