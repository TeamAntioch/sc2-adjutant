// Cutting a filmed effect tour's batches (capture/effect-tour.ts and cutEffect): each clip cut by
// the Cues its batch's manifest lists, and what a clip that can't be cut leaves: no partial file, a
// batch a re-run cuts again, and the clip among the run's failures. ffmpeg is a stand-in that stops
// part way through the clips named in FAKE_FFMPEG_FAIL.
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { captureBatches, failureLines, pickBatches, planEffectBatch, recutBatches, type RunFailures, type TourEffect } from "../../src/capture/effect-tour.js";
import { cutEffect } from "../../src/capture/effect-video.js";

// A tour that films into its frames/ what `filmed` holds, then fails, as a cancelled one does.
const tourRun = vi.hoisted(() => ({ filmed: new Map<string, string>() }));
vi.mock("../../src/capture/capture-tour-run.js", async (original) => {
  const { mkdir: makeDir, writeFile: write } = await import("node:fs/promises");
  const { join } = await import("node:path");
  return {
    ...(await original<typeof import("../../src/capture/capture-tour-run.js")>()),
    runCaptureTour: async (_host: unknown, run: { readonly outputDir: string }) => {
      await makeDir(run.outputDir, { recursive: true });
      for (const [file, text] of tourRun.filmed) await write(join(run.outputDir, file), text);
      throw new Error("the capture was cancelled");
    },
  };
});

// It lists VideoToolbox among its encoders, for the cutter to pick. The probe gets a black frame and
// a white one, so each effect has one picked frame; a clip gets half its bytes, then the rest unless
// it's to fail.
const FAKE_FFMPEG = `#!/bin/sh
for last; do :; done
case " $* " in
*" -encoders "*)
  echo " V....D hevc_videotoolbox    VideoToolbox H.265 Encoder (codec hevc)"
  ;;
*" hevc_videotoolbox "*)
  printf 'half' > "$last"
  for name in $FAKE_FFMPEG_FAIL; do
    case "$last" in */"$name".mp4*) echo "stalled" >&2; exit 1;; esac
  done
  printf ' and half' >> "$last"
  ;;
*)
  previous=
  for arg; do [ "$previous" = rawvideo ] && raw=$arg; previous=$arg; done
  { head -c 57600 /dev/zero; head -c 57600 /dev/zero | tr '\\0' '\\377'; } > "$raw"
  printf 1 > "$(dirname "$raw")/00001.jpg"
  printf 2 > "$(dirname "$raw")/00002.jpg"
  ;;
esac
`;

const effect = (file: string): TourEffect => ({ file, sequences: [{ name: "Stand", durationMs: 2000, moveSpeed: 0, looping: true }], min: [-1, -1, 0], max: [1, 1, 2] });

type Manifest = { cuts: { effect: number; spans: { parts: string[]; from: number; to: number }[] }[]; failedCuts?: number[] };

describe.skipIf(process.platform === "win32")("cutting an effect tour's batches", () => {
  let root: string;
  let tour: string;
  let out: string;
  const oldPath = process.env["PATH"];
  const quiet = { log: () => {} };

  /**
   * A filmed batch of three effects, 30 s apart: each reset Cued at 1 s into its 30, its frames
   * from 4 s. With `cued`, its manifest lists the events' Cues and its timeline has them: the attach
   * at 2 s, the move from 6 s to 7 s, the Destroy at 9 s.
   */
  const filmBatch = async (name: string, cued = false) => {
    const dir = path.join(tour, name);
    const batch = planEffectBatch(["A", "B", "C"].map((each) => effect(`Assets/Effects/${each}.m3`)));
    await mkdir(path.join(dir, "frames"), { recursive: true });
    await writeFile(path.join(dir, "frames", "video.mp4"), "recording");
    const resets = [0, 1, 2].map((n) => `c${n + 1} ${n * 30 + 1}`);
    const at = { attach: 2, "move-start": 6, "move-end": 7, destroy: 9, death: 0 };
    const events = cued ? batch.cues.map((cue) => `c${cue.cue} ${cue.effect * 30 + at[cue.event]}`) : [];
    await writeFile(path.join(dir, "frames", "video-stops.txt"), [...resets, ...events, ...batch.shots.map((shot, n) => `${shot.stop} ${shot.effect * 30 + 4 + (n % 5)}`)].join("\n"));
    await writeFile(path.join(dir, "manifest.json"), JSON.stringify({ batch: Number(name.slice(6)), map: "none.SC2Map", effects: batch.effects, shots: batch.shots, seconds: 90, hold: 1.5, ...(cued ? { cues: batch.cues } : {}) }));
    await writeFile(path.join(dir, "index.html"), "filmed");
  };
  const manifest = async (dir: string) => JSON.parse(await readFile(path.join(dir, "manifest.json"), "utf8")) as Manifest;

  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), "effect-tour-cuts-"));
    tour = path.join(root, "tour");
    out = path.join(root, "cut");
    const bin = path.join(root, "bin");
    await mkdir(bin);
    await writeFile(path.join(bin, "ffmpeg"), FAKE_FFMPEG);
    await chmod(path.join(bin, "ffmpeg"), 0o755);
    process.env["PATH"] = `${bin}${path.delimiter}${oldPath}`;
    process.env["FAKE_FFMPEG_FAIL"] = "0002";
    await filmBatch("batch-01");
  });
  afterEach(async () => {
    process.env["PATH"] = oldPath;
    delete process.env["FAKE_FFMPEG_FAIL"];
    await rm(root, { recursive: true, force: true });
  });

  it("cuts each clip by the Cues its manifest lists: the attach, the move and the Destroy, without the holds", async () => {
    process.env["FAKE_FFMPEG_FAIL"] = "";
    await filmBatch("batch-02", true);
    await recutBatches(tour, out, { from: 2, to: 2, jobs: 1, redo: false, ...quiet }, new Map());
    const [first] = (await manifest(path.join(out, "batch-02"))).cuts;
    // Half a second of bare pad before the attach to 0.8 s into Stand; the move from 0.4 s before it starts to 0.3 s after; the Destroy and 1.25 s after.
    expect(first!.spans).toEqual([
      { parts: ["attach"], from: 1.5, to: 2.8 },
      { parts: ["move"], from: 5.6, to: 7.3 },
      { parts: ["destroy"], from: 8.6, to: 10.25 },
    ]);
  });

  it("cuts a batch filmed before the tour Cued each event as whole segments, from its reset Cues", async () => {
    process.env["FAKE_FFMPEG_FAIL"] = "";
    await recutBatches(tour, out, { from: 1, to: 1, jobs: 1, redo: false, ...quiet }, new Map());
    const cuts = (await manifest(path.join(out, "batch-01"))).cuts;
    expect(cuts.map((cut) => cut.spans.map((span) => span.parts.length))).toEqual([[4], [4], [4]]);
    expect(cuts[0]!.spans[0]).toMatchObject({ from: 1.2, to: 31 });
  });

  it("cutEffect rejects and leaves no clip, partial or peaks; a clip that was there already stays whole", async () => {
    const segment = { effect: 1, base: 1, searchEnd: 2, end: 3 };
    await expect(cutEffect("video.mp4", segment, out, "0002")).rejects.toThrow(/stalled/);
    expect(await readdir(path.join(out, "clips"))).toEqual([]);
    expect(await readdir(path.join(out, "peaks"))).toEqual([]);
    process.env["FAKE_FFMPEG_FAIL"] = "";
    await cutEffect("video.mp4", segment, out, "0002");
    process.env["FAKE_FFMPEG_FAIL"] = "0002";
    await expect(cutEffect("video.mp4", segment, out, "0002")).rejects.toThrow(/stalled/);
    expect(await readdir(path.join(out, "clips"))).toEqual(["0002.mp4"]);
    expect(await readFile(path.join(out, "clips", "0002.mp4"), "utf8")).toBe("half and half");
  });

  it("recut gives the batch no index, lists the clip among the run's failures, and cuts the batch again on a re-run", async () => {
    await filmBatch("batch-02");
    process.env["FAKE_FFMPEG_FAIL"] = "0002";
    let failures: RunFailures = new Map();
    await recutBatches(tour, out, { from: 1, to: Infinity, jobs: 2, redo: false, ...quiet }, failures);
    const dir = path.join(out, "batch-01");
    expect((await readdir(path.join(dir, "clips"))).sort()).toEqual(["0001.mp4", "0003.mp4"]);
    expect(existsSync(path.join(dir, "index.html"))).toBe(false);
    expect((await manifest(dir)).failedCuts).toEqual([1]);
    expect((await manifest(dir)).cuts.map((each) => each.effect)).toEqual([0, 2]);
    expect(failureLines(failures, "run the same recut again to cut their batches again").join("\n")).toMatch(/^2 clips couldn't be cut; run the same recut again[^]*batch-01 effect 2: .*stalled[^]*batch-02 effect 2: .*stalled/);

    process.env["FAKE_FFMPEG_FAIL"] = "";
    failures = new Map();
    await recutBatches(tour, out, { from: 1, to: Infinity, jobs: 1, redo: false, ...quiet }, failures);
    expect((await readdir(path.join(dir, "clips"))).sort()).toEqual(["0001.mp4", "0002.mp4", "0003.mp4"]);
    expect(existsSync(path.join(dir, "index.html"))).toBe(true);
    expect(await manifest(dir)).not.toHaveProperty("failedCuts");
    expect(failures.size).toBe(0);
    expect(failureLines(failures, "again")).toEqual([]);
  });

  it("recut leaves a finished batch alone on a re-run", async () => {
    process.env["FAKE_FFMPEG_FAIL"] = "";
    await recutBatches(tour, out, { from: 1, to: Infinity, jobs: 1, redo: false, ...quiet }, new Map());
    process.env["FAKE_FFMPEG_FAIL"] = "0002";
    const failures: RunFailures = new Map();
    await recutBatches(tour, out, { from: 1, to: Infinity, jobs: 1, redo: false, ...quiet }, failures);
    expect(failures.size).toBe(0);
    expect(existsSync(path.join(out, "batch-01", "clips", "0002.mp4"))).toBe(true);
  });

  it("pick lists the clip among the run's failures, and keeps the index that says the batch was filmed", async () => {
    const failures: RunFailures = new Map();
    await pickBatches(tour, { from: 1, to: Infinity, ...quiet }, failures);
    const dir = path.join(tour, "batch-01");
    expect((await readdir(path.join(dir, "clips"))).sort()).toEqual(["0001.mp4", "0003.mp4"]);
    expect((await manifest(dir)).failedCuts).toEqual([1]);
    expect(await readFile(path.join(dir, "index.html"), "utf8")).not.toContain("clips/0002.mp4");
    expect([...failures.get("batch-01")!].map((each) => each.effect)).toEqual([1]);
  });

  it("capture --video that fails part way leaves the manifest its Cues and hold, so a later pick cuts each event", async () => {
    process.env["FAKE_FFMPEG_FAIL"] = "";
    await filmBatch("batch-02", true);
    const dir = path.join(tour, "batch-02");
    for (const file of ["video.mp4", "video-stops.txt"]) tourRun.filmed.set(file, await readFile(path.join(dir, "frames", file), "utf8"));
    // As make left it: no hold, no Cues, not filmed.
    const { cues: _, hold: __, ...made } = JSON.parse(await readFile(path.join(dir, "manifest.json"), "utf8")) as Record<string, unknown>;
    await writeFile(path.join(dir, "manifest.json"), JSON.stringify(made));
    await rm(path.join(dir, "index.html"));

    const settings = { from: 2, to: 2, freeze: false, video: true, redo: false, quitOtherGames: false, ...quiet };
    await expect(captureBatches(tour, undefined as unknown as Parameters<typeof captureBatches>[1], settings, new Map())).rejects.toThrow(/cancelled/);
    expect(await manifest(dir)).toMatchObject({ hold: 1.5, cues: expect.any(Array) });

    await pickBatches(tour, { from: 2, to: 2, ...quiet }, new Map());
    expect((await manifest(dir)).cuts[0]!.spans.map((span) => span.parts)).toEqual([["attach"], ["move"], ["destroy"]]);
  });

  it("capture --video cuts a filmed batch's missing clips again from its recording, without filming it", async () => {
    await pickBatches(tour, { from: 1, to: Infinity, ...quiet }, new Map());
    const settings = { from: 1, to: 1, freeze: false, video: true, redo: false, quitOtherGames: false, ...quiet };
    const noHost = undefined as unknown as Parameters<typeof captureBatches>[1];
    let failures: RunFailures = new Map();
    await captureBatches(tour, noHost, settings, failures);
    expect([...failures.get("batch-01")!].map((each) => each.effect)).toEqual([1]);

    process.env["FAKE_FFMPEG_FAIL"] = "";
    failures = new Map();
    await captureBatches(tour, noHost, settings, failures);
    const dir = path.join(tour, "batch-01");
    expect(failures.size).toBe(0);
    expect((await readdir(path.join(dir, "clips"))).sort()).toEqual(["0001.mp4", "0002.mp4", "0003.mp4"]);
    expect(await manifest(dir)).not.toHaveProperty("failedCuts");
    expect(await readFile(path.join(dir, "frames", "video.mp4"), "utf8")).toBe("recording");
  });
});
