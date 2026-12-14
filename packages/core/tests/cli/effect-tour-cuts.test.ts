// What the effect tour leaves when a clip can't be cut (cli/effect-tour.ts and cutEffect): no partial
// file, a batch a re-run cuts again, the clip named at the end and a failing exit code. ffmpeg is a
// stand-in that stops part way through the clips named in FAKE_FFMPEG_FAIL.
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { planEffectBatch, type TourEffect } from "../../src/capture/effect-tour.js";
import { cutEffect } from "../../src/capture/effect-video.js";
import { captureBatches, pick, recut, type RunFailures } from "../../src/cli/effect-tour.js";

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

describe.skipIf(process.platform === "win32")("an effect tour with a clip that can't be cut", () => {
  let root: string;
  let tour: string;
  let out: string;
  let errors: string[];
  const oldPath = process.env["PATH"];

  /** A filmed batch of three effects. */
  const filmBatch = async (name: string) => {
    const dir = path.join(tour, name);
    const batch = planEffectBatch(["A", "B", "C"].map((each) => effect(`Assets/Effects/${each}.m3`)));
    await mkdir(path.join(dir, "frames"), { recursive: true });
    await writeFile(path.join(dir, "frames", "video.mp4"), "recording");
    const cues = [0, 1, 2].map((n) => `c${n + 1} ${n * 30 + 1}`);
    await writeFile(path.join(dir, "frames", "video-stops.txt"), [...cues, ...batch.shots.map((shot, n) => `${shot.stop} ${shot.effect * 30 + 4 + (n % 5)}`)].join("\n"));
    await writeFile(path.join(dir, "manifest.json"), JSON.stringify({ batch: Number(name.slice(6)), map: "none.SC2Map", effects: batch.effects, shots: batch.shots, seconds: 90 }));
    await writeFile(path.join(dir, "index.html"), "filmed");
  };
  const manifest = async (dir: string) => JSON.parse(await readFile(path.join(dir, "manifest.json"), "utf8")) as { cuts: { effect: number }[]; failedCuts?: number[] };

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
    errors = [];
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation((line: unknown) => void errors.push(String(line)));
    await filmBatch("batch-01");
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    process.env["PATH"] = oldPath;
    delete process.env["FAKE_FFMPEG_FAIL"];
    process.exitCode = undefined;
    await rm(root, { recursive: true, force: true });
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

  it("recut gives the batch no index, names the clip, exits 1, and cuts the batch again on a re-run", async () => {
    await filmBatch("batch-02");
    process.env["FAKE_FFMPEG_FAIL"] = "0002";
    await recut(tour, out, ["--jobs", "2"]);
    const dir = path.join(out, "batch-01");
    expect((await readdir(path.join(dir, "clips"))).sort()).toEqual(["0001.mp4", "0003.mp4"]);
    expect(existsSync(path.join(dir, "index.html"))).toBe(false);
    expect((await manifest(dir)).failedCuts).toEqual([1]);
    expect((await manifest(dir)).cuts.map((each) => each.effect)).toEqual([0, 2]);
    expect(errors.join("\n")).toMatch(/2 clips couldn't be cut; run the same recut again[^]*batch-01 effect 2: .*stalled[^]*batch-02 effect 2: .*stalled/);
    expect(process.exitCode).toBe(1);

    process.exitCode = undefined;
    process.env["FAKE_FFMPEG_FAIL"] = "";
    await recut(tour, out, []);
    expect((await readdir(path.join(dir, "clips"))).sort()).toEqual(["0001.mp4", "0002.mp4", "0003.mp4"]);
    expect(existsSync(path.join(dir, "index.html"))).toBe(true);
    expect(await manifest(dir)).not.toHaveProperty("failedCuts");
    expect(process.exitCode).toBeUndefined();
  });

  it("recut leaves a finished batch alone on a re-run", async () => {
    process.env["FAKE_FFMPEG_FAIL"] = "";
    await recut(tour, out, []);
    process.env["FAKE_FFMPEG_FAIL"] = "0002";
    await recut(tour, out, []);
    expect(process.exitCode).toBeUndefined();
    expect(existsSync(path.join(out, "batch-01", "clips", "0002.mp4"))).toBe(true);
  });

  it("pick names the clip and exits 1, and keeps the index that says the batch was filmed", async () => {
    await pick(tour, []);
    const dir = path.join(tour, "batch-01");
    expect((await readdir(path.join(dir, "clips"))).sort()).toEqual(["0001.mp4", "0003.mp4"]);
    expect((await manifest(dir)).failedCuts).toEqual([1]);
    expect(await readFile(path.join(dir, "index.html"), "utf8")).not.toContain("clips/0002.mp4");
    expect(errors.join("\n")).toContain("batch-01 effect 2:");
    expect(process.exitCode).toBe(1);
  });

  it("capture --video cuts a filmed batch's missing clips again from its recording, without filming it", async () => {
    await pick(tour, []);
    const settings = { from: 1, to: 1, freeze: false, video: true, redo: false, quitOtherGames: false };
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
