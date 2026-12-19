// The effect tour's video (capture/effect-video.ts): placing each effect in the recording's timeline, picking the frames that changed most, and cutting each effect's clip.
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import type { EffectCue, EffectShot } from "../../src/capture/effect-tour.js";
import { parseVideoStops } from "../../src/capture/capture-tour-run.js";
import { BASE_AFTER_CUE, brightScores, changeScores, cutEffect, effectCut, effectSegments, joinedPlace, pickPeaks, recordingTime, spansUntil, trimToTrail, wholeCut } from "../../src/capture/effect-video.js";

const shot = (stop: number, effect: number, label: EffectShot["label"]): EffectShot => ({ stop, effect, file: `Assets/Effects/E${effect}.m3`, label });
const cue = (n: number, effect: number, event: EffectCue["event"]): EffectCue => ({ cue: n, effect, event });

describe("effectSegments", () => {
  const shots = [shot(1, 0, "birth"), shot(2, 0, "stand"), shot(3, 0, "moving"), shot(4, 0, "after-destroy"), shot(5, 1, "stand"), shot(6, 1, "after-destroy")];

  it("bases each effect just after its reset Cue, searches up to its stand frame, and ends at the next effect's reset Cue", () => {
    const timeline = parseVideoStops("c1 2\n1 3\n2 5\n3 8\n4 10\nc2 13\n5 14\n6 16\n");
    const [first, second] = effectSegments(shots, timeline, 1.5);
    expect(first).toEqual({ effect: 0, base: 2 + BASE_AFTER_CUE, searchEnd: 5, end: 13 });
    // The last effect's clip runs past its last stop by the frame's hold, open to its events after that.
    expect(second).toEqual({ effect: 1, base: 13 + BASE_AFTER_CUE, searchEnd: 14, end: 16 + 1.5, open: true });
  });

  it("leaves out an effect none of whose stops were timed", () => {
    expect(effectSegments(shots, parseVideoStops("c1 2\nc2 13\n5 14\n"), 1.5).map((each) => each.effect)).toEqual([1]);
  });

  it("without Cues, bases an effect in the reset after the previous one's last frame, and the first by its lead-in", () => {
    // Stops only: a recording made without Cues.
    const timeline = parseVideoStops("1 10\n2 12\n3 15\n4 17\n5 22\n6 25\n");
    const [first, second] = effectSegments(shots, timeline, 1.5, () => 0.6);
    expect(first!.base).toBeCloseTo(10 - 0.6 - 0.25);
    expect(first!.searchEnd).toBe(12);
    // After stop 4's frame is held 1.5 s, half way through the 0.5 s reset.
    expect(second!.base).toBeCloseTo(17 + 1.5 + 0.25);
    expect(first!.end).toBeCloseTo(second!.base);
  });
});

describe("effectCut", () => {
  // A missile filmed as the tour films one (batch-04's PhoenixMissile): Birth 0.067 s, a looping
  // Stand, a 2 s fast move and a 0.667 s Death; its reset Cue (c20), its events' Cues and its stops as the watch noted them.
  const missile = { birth: 0.03, standShot: 0.5, standLoops: true, move: 2, death: 0.33, fast: true };
  const shots = [shot(70, 19, "birth"), shot(71, 19, "stand"), shot(72, 19, "moving"), shot(73, 19, "after-destroy"), shot(74, 19, "death")];
  const cues = [cue(201, 19, "attach"), cue(202, 19, "move-start"), cue(203, 19, "move-end"), cue(204, 19, "destroy"), cue(205, 19, "death")];
  const timeline = parseVideoStops("c20 238.132\nc201 239.15\n70 239.585\n71 241.766\nc202 243.3\nc203 245.3\n72 245.6\nc204 247.1\n73 247.85\nc205 250.1\n74 250.7\n");
  const [segment] = effectSegments(shots, timeline, 1.5);

  it("keeps the attach, the move, the Destroy and the Death, each from just before its Cue, and drops the holds between", () => {
    const cut = effectCut(segment!, cues, missile, timeline);
    expect(cut.spans.map((span) => span.parts)).toEqual([["attach"], ["move"], ["destroy"], ["death"]]);
    const [attach, move, destroy, death] = cut.spans;
    // From half a second of bare pad before the attach to 0.8 s into Stand, past the 0.06 s Birth.
    expect(attach!.from).toBeCloseTo(238.65);
    expect(attach!.to).toBeCloseTo(240.01);
    // The move, from 0.4 s before its start's Cue to 0.3 s after its end's.
    expect(move!.from).toBeCloseTo(242.9);
    expect(move!.to).toBeCloseTo(245.6);
    // The Destroy and what lingers 1.25 s after it.
    expect(destroy!.from).toBeCloseTo(246.7);
    expect(destroy!.to).toBeCloseTo(248.35);
    // The 0.66 s Death and 0.3 s after it.
    expect(death!.from).toBeCloseTo(249.7);
    expect(death!.to).toBeCloseTo(251.06);
    // A missile's frames are searched through its move, where its trail is.
    expect(cut.searchEnd).toBeCloseTo(move!.to);
    expect(cut.trail).toEqual(move);
  });

  it("searches the rest only up to the stand frame, with no trail", () => {
    const cut = effectCut(segment!, cues, { ...missile, fast: false }, timeline);
    expect(cut.searchEnd).toBe(241.766);
    expect(cut.trail).toBeUndefined();
  });

  it("ends a move whose end's Cue the watch missed the plan's move after its start, and leaves out an event whose Cue it missed", () => {
    const missed = parseVideoStops("c20 238.132\nc201 239.15\n70 239.585\n71 241.766\nc202 243.3\n72 245.6\n73 247.85\nc205 250.1\n74 250.7\n");
    const cut = effectCut(effectSegments(shots, missed, 1.5)[0]!, cues, missile, missed);
    expect(cut.spans.map((span) => span.parts)).toEqual([["attach"], ["move"], ["death"]]);
    expect(cut.spans[1]!.to).toBeCloseTo(245.6);
  });

  it("keeps the whole segment for a recording without the events' Cues, made before the tour Cued them", () => {
    const old = parseVideoStops("c20 238.132\n70 239.585\n71 241.766\n72 245.224\n73 247.482\n74 251.344\nc21 252.861\n");
    const [placed] = effectSegments(shots, old, 1.5);
    expect(effectCut(placed!, cues, missile, old)).toEqual(wholeCut(placed!));
  });

  it("keeps all of a Stand that plays once, joins windows that touch, and ends a long Death before the next reset", () => {
    const once = { birth: 0, standShot: 1.5, standLoops: false, move: 0, death: 4, fast: false };
    const own = [shot(1, 0, "stand"), shot(2, 0, "after-destroy"), shot(3, 0, "death"), shot(4, 1, "stand")];
    const events = [cue(3, 0, "attach"), cue(4, 0, "destroy"), cue(5, 0, "death")];
    const stops = parseVideoStops("c1 10\nc3 11\n1 12.6\nc4 14.2\n2 14.9\nc5 22\n3 26.25\nc2 27.7\n4 29\n");
    const cut = effectCut(effectSegments(own, stops, 1.5)[0]!, events, once, stops);
    // The 3 s Stand runs into the Destroy's window: one span.
    expect(cut.spans.map((span) => span.parts)).toEqual([["attach", "destroy"], ["death"]]);
    expect(cut.spans[0]!.from).toBeCloseTo(10.5);
    expect(cut.spans[0]!.to).toBeCloseTo(15.45);
    // An 8 s Death is cut 0.4 s before the next effect's reset Cue, as the copy is removed.
    expect(cut.spans[1]!.from).toBeCloseTo(21.6);
    expect(cut.spans[1]!.to).toBeCloseTo(27.3);
  });

  describe("for the last effect, which no reset Cue ends", () => {
    const looping = { birth: 0, standShot: 0.5, standLoops: true, move: 0, death: 4, fast: false };
    const own = [shot(1, 0, "stand"), shot(2, 0, "after-destroy"), shot(3, 0, "death")];
    const events = [cue(3, 0, "attach"), cue(4, 0, "destroy"), cue(5, 0, "death")];

    it("keeps a Death Cued after the last stop the watch noted", () => {
      // The death frame's stop was missed; its Cue wasn't.
      const stops = parseVideoStops("c1 10\nc3 11\n1 12.6\nc4 14.2\n2 14.9\nc5 22\n");
      const cut = effectCut(effectSegments(own, stops, 1.5)[0]!, events, looping, stops);
      expect(cut.spans.map((span) => span.parts)).toEqual([["attach"], ["destroy"], ["death"]]);
      expect(cut.spans[2]!.from).toBeCloseTo(21.6);
      expect(cut.spans[2]!.to).toBeCloseTo(30.3);
    });

    it("keeps all of a Destroy whose after-destroy stop was missed", () => {
      const stops = parseVideoStops("c1 10\nc3 11\n1 12.6\nc4 14.2\n");
      const cut = effectCut(effectSegments(own, stops, 1.5)[0]!, events, { ...looping, death: 0 }, stops);
      expect(cut.spans.map((span) => span.parts)).toEqual([["attach"], ["destroy"]]);
      expect(cut.spans[1]!.to).toBeCloseTo(15.45);
    });
  });
});

describe("spansUntil and joinedPlace", () => {
  const spans = [
    { parts: ["attach" as const], from: 10, to: 12 },
    { parts: ["move" as const], from: 15, to: 18 },
  ];
  it("cuts the spans at a time, and places a stretch of the recording in the joined clip", () => {
    expect(spansUntil(spans, 16)).toEqual([spans[0], { ...spans[1], to: 16 }]);
    expect(spansUntil(spans, 11)).toEqual([{ ...spans[0], to: 11 }]);
    expect(joinedPlace(spans, 15, 18)).toEqual([2, 5]);
    expect(joinedPlace(spans, 11, 16)).toEqual([1, 3]);
  });
});

describe("trimToTrail", () => {
  const attach = { parts: ["attach" as const], from: 10, to: 12 };
  const move = { parts: ["move" as const], from: 14, to: 17 };
  const destroy = { parts: ["destroy" as const], from: 18, to: 19 };
  const spans = [attach, move, destroy];
  // A frame every 0.1 s of each span, bright only from 15 s to 16.5 s.
  const scored = (bright: (time: number) => boolean) =>
    spans.flatMap((span) => Array.from({ length: Math.round((span.to - span.from) * 10) }, (_, n) => span.from + n / 10)).map((time) => ({ time, score: bright(time) ? 0.2 : 0 }));

  it("drops the spans that show nothing and starts the move a little before the trail", () => {
    const trimmed = trimToTrail(spans, move, scored((time) => time >= 15 && time < 16.5));
    expect(trimmed.map((span) => span.parts[0])).toEqual(["move"]);
    expect(trimmed[0]!.from).toBeCloseTo(14.7);
    expect(trimmed[0]!.to).toBe(17);
  });

  it("keeps a span that shows something", () => {
    const trimmed = trimToTrail(spans, move, scored((time) => (time >= 15 && time < 16.5) || (time >= 10.5 && time < 11)));
    expect(trimmed.map((span) => span.parts[0])).toEqual(["attach", "move"]);
  });

  it("keeps every span when the move shows nothing either", () => {
    expect(trimToTrail(spans, move, scored(() => false))).toEqual(spans);
  });

  it("places a time into joined spans back in the recording", () => {
    expect(recordingTime(spans, 0.5)).toBe(10.5);
    expect(recordingTime(spans, 2.5)).toBe(14.5);
    expect(recordingTime(spans, 99)).toBe(19);
  });
});

describe("pickPeaks", () => {
  it("takes the highest frames, at least the gap apart, in time order, and none under the floor", () => {
    const scores = [0, 1, 9, 10, 8, 0, 0, 7, 0, 3];
    expect(pickPeaks(scores, 3, 3, 2)).toEqual([3, 7]);
    expect(pickPeaks(scores, 2, 1)).toEqual([2, 3]);
    expect(pickPeaks([0.5, 1, 0.2], 4, 1, 1.5)).toEqual([]);
  });
});

describe("changeScores", () => {
  it("scores each frame by the percentage of its pixels that changed past the threshold from the first", () => {
    const frames = new Uint8Array([10, 10, 10, 10, 20, 0, 10, 10, 60, 200, 10, 30]);
    expect(changeScores(frames, 2, 16)).toEqual([0, 0, 0, 0, 100, 50]);
  });
});

describe("brightScores", () => {
  it("scores the share of pixels brighter than the first frame's brightest, less the first frame's own", () => {
    // 1000 pixels a frame: the first frame's brightest is 50, so a pixel counts over 66.
    const frame = (bright: number) => Uint8Array.from({ length: 1000 }, (_, i) => (i < bright ? 200 : i === 999 ? 50 : 20));
    const frames = new Uint8Array([...frame(0), ...frame(0), ...frame(10)]);
    expect(brightScores(frames, 1000, 16)).toEqual([0, 0, 1]);
  });
});

// The clip is encoded with VideoToolbox where ffmpeg has it (a Mac), else libx265; the recordings
// it's cut from are made with libx264. CI's ffmpeg has them on every platform, so there the cuts
// always run: a missing encoder fails rather than skips them.
const canCut = (() => {
  if (process.env["CI"]) return true;
  try {
    const encoders = execFileSync("ffmpeg", ["-hide_banner", "-encoders"], { encoding: "utf8" });
    return (encoders.includes("hevc_videotoolbox") || encoders.includes("libx265")) && encoders.includes("libx264");
  } catch {
    return false;
  }
})();

/** A test recording `seconds` long at the recorder's size. */
const record = (video: string, seconds: number) =>
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=1600x900:rate=30", "-t", String(seconds), "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", video]);

// ffprobe ends its lines in CRLF on Windows: the probes read them as LF.
const probe = (...args: string[]) => execFileSync("ffprobe", ["-v", "error", ...args], { encoding: "utf8" }).replace(/\r\n/g, "\n");

// libx265 at 1600x900 on a CI machine with no hardware encoder: far past the default.
const FFMPEG_TIMEOUT = 120_000;

describe("cutEffect", () => {
  it.skipIf(!canCut)("cuts the clip at the recording's size, as HEVC, from the base to the end", { timeout: FFMPEG_TIMEOUT }, async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "cut-effect-"));
    try {
      const video = path.join(dir, "video.mp4");
      record(video, 4);
      const result = await cutEffect(video, { effect: 0, base: 1, searchEnd: 2, end: 3 }, dir, "0001");
      const probed = probe("-select_streams", "v", "-show_entries", "stream=codec_name,width,height:format=duration", "-of", "default=nw=1", result.clip);
      expect(probed).toMatch(/codec_name=hevc\nwidth=1600\nheight=900/);
      expect(Number(/duration=([0-9.]+)/.exec(probed)![1])).toBeCloseTo(2, 1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it.skipIf(!canCut)("joins the cut's spans into one clip, and times each picked frame into it", { timeout: FFMPEG_TIMEOUT }, async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "cut-effect-"));
    try {
      const video = path.join(dir, "video.mp4");
      record(video, 6);
      const spans = [
        { parts: ["attach" as const], from: 0.5, to: 1.5 },
        { parts: ["move" as const], from: 3, to: 4.5 },
      ];
      // Niced where there's a nice to run it under.
      const result = await cutEffect(video, { effect: 0, base: 0.5, searchEnd: 1, end: 5.5 }, dir, "0001", { spans, searchEnd: 4.5, trail: spans[1] }, { nice: process.platform !== "win32" });
      const probed = probe("-show_entries", "format=duration", "-of", "default=nw=1", result.clip);
      expect(Number(/duration=([0-9.]+)/.exec(probed)![1])).toBeCloseTo(2.5, 1);
      expect(result.spans).toEqual(spans);
      for (const peak of result.peaks) expect(peak.seconds).toBeLessThan(2.5);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
