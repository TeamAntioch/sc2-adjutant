// capture_clips (#221): where each clip of a filmed Clip Run is in the recording, and cutting them.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import { hideErrorsDuringTest } from "../../src/capture/capture-copy.js";
import { captureClips, clipSpans, cutClips, readClipCapture } from "../../src/capture/clips.js";
import { parseVideoStops } from "../../src/capture/capture-tour-run.js";
import { loadHost } from "../../src/host/host.js";
import { loadMachineConfig } from "../../src/host/machine-config.js";
import { clipFiles } from "../../src/map/build-test-map.js";
import type { CaptureTourRequest, CaptureTourResult } from "../../src/plugins/plugin-api.js";
import { writeMapInfo } from "../../src/terrain/write-map-info.js";
import { withCustomScript } from "../../src/triggers/custom-script.js";
import { closeTestBrokers, startTestBroker } from "../support/editor-broker.js";

const clip = (mark: number, seconds: number) => ({ mark, label: `Clip ${mark}`, description: "", seconds });

describe("clipSpans", () => {
  it("opens each clip half a second before its Cue and runs it to the next Cue", () => {
    const timeline = parseVideoStops("c1 14.0\n1 14.1\nc2 20.0\n2 20.2\nc3 31.5\n");
    expect(clipSpans([clip(1, 8), clip(2, 10), clip(3, 4)], timeline, 40)).toEqual([
      { mark: 1, from: 13.5, to: 20 },
      { mark: 2, from: 19.5, to: 31 },
      { mark: 3, from: 31, to: 36.5 },
    ]);
  });

  it("caps a clip at its seconds plus one after its Cue, and ends the last at the tour's end", () => {
    const timeline = parseVideoStops("c1 14.0\nc2 40.0\n");
    expect(clipSpans([clip(1, 5), clip(2, 30)], timeline, 52)).toEqual([
      { mark: 1, from: 13.5, to: 20 },
      { mark: 2, from: 39.5, to: 52 },
    ]);
  });

  it("marks a clip whose Cue wasn't seen missing, and runs the one before it to the next Cue seen", () => {
    const timeline = parseVideoStops("c1 14.0\nc3 30.0\n");
    expect(clipSpans([clip(1, 20), clip(2, 5), clip(3, 5)], timeline, 40)).toEqual([
      { mark: 1, from: 13.5, to: 30 },
      { mark: 2, missing: true },
      { mark: 3, from: 29.5, to: 36 },
    ]);
  });

  it("starts a clip marked in the first half second at the recording's start", () => {
    expect(clipSpans([clip(1, 2)], parseVideoStops("c1 0.2\n"), 10)).toEqual([{ mark: 1, from: 0, to: 3.2 }]);
  });
});

// The master is encoded with VideoToolbox where ffmpeg has it (a Mac), else libx265; the web copy
// with libx264. CI's ffmpeg has them on every platform, so there the cuts always run: a missing
// encoder fails rather than skips them.
const canCut = (() => {
  if (process.env["CI"]) return true;
  try {
    const encoders = execFileSync("ffmpeg", ["-hide_banner", "-encoders"], { encoding: "utf8" });
    return (encoders.includes("hevc_videotoolbox") || encoders.includes("libx265")) && encoders.includes("libx264");
  } catch {
    return false;
  }
})();

// Each clip is three encodes, one of them libx264's slow preset: far past the default on a busy machine.
const FFMPEG_TIMEOUT = 120_000;

// ffprobe ends its lines in CRLF on Windows: the probes read them as LF.
const probe = (file: string) => execFileSync("ffprobe", ["-v", "error", "-select_streams", "v", "-show_entries", "stream=codec_name,width,height,pix_fmt:format=duration", "-of", "default=nw=1", file], { encoding: "utf8" }).replace(/\r\n/g, "\n");
const seconds = (probed: string) => Number(/duration=([0-9.]+)/.exec(probed)![1]);

describe("cutClips", () => {
  it.skipIf(!canCut)("writes each clip as an HEVC master, an H.264 web copy and a poster, and lists a clip it couldn't cut", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "cut-clips-"));
    try {
      const video = path.join(dir, "video.mp4");
      execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=1600x900:rate=30", "-t", "8", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", video]);
      const { made, failed, audio } = await cutClips(
        video,
        [
          { mark: 1, from: 0.5, to: 3 },
          { mark: 2, from: 3, to: 6.5 },
          // An empty span: nothing to encode.
          { mark: 3, from: 7, to: 7 },
        ],
        dir,
      );
      // A recording with no sound track still cuts, into clips with none.
      expect(audio).toBe(false);
      expect(probeAudio(path.join(dir, "web", "01.mp4"))).toBe("");
      expect(made.map((each) => [each.mark, each.master, each.web, each.poster])).toEqual([
        [1, "clips/01.mp4", "web/01.mp4", "web/01.jpg"],
        [2, "clips/02.mp4", "web/02.mp4", "web/02.jpg"],
      ]);
      expect(failed.map((each) => each.mark)).toEqual([3]);
      const master = probe(path.join(dir, "clips", "02.mp4"));
      expect(master).toMatch(/codec_name=hevc\nwidth=1600\nheight=900/);
      expect(seconds(master)).toBeCloseTo(3.5, 1);
      const web = probe(path.join(dir, "web", "01.mp4"));
      expect(web).toMatch(/codec_name=h264\nwidth=960\nheight=540\npix_fmt=yuv420p/);
      expect(seconds(web)).toBeCloseTo(2.5, 1);
      expect(probe(path.join(dir, "web", "02.jpg"))).toMatch(/codec_name=mjpeg\nwidth=960/);
      // Nothing half-written, and nothing of the clip that failed.
      const files = [...(await readdir(path.join(dir, "clips"))), ...(await readdir(path.join(dir, "web")))];
      expect(files.filter((file) => file.endsWith(".partial") || file.startsWith("03"))).toEqual([]);
      expect(existsSync(path.join(dir, "web", "03.jpg"))).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, FFMPEG_TIMEOUT);

  it.skipIf(!canCut)("keeps the recording's sound in the master and the web copy, as AAC, in step with the picture", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "cut-clips-audio-"));
    try {
      const video = path.join(dir, "video.mp4");
      // Silence but for a 1 kHz beep from 4.0 s to 4.2 s, as the recorder writes it: AAC 48 kHz
      // stereo, ending at 6 s, 2 s before the picture.
      execFileSync("ffmpeg", [
        ...["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=1600x900:rate=30", "-t", "6", "-f", "lavfi", "-i", "aevalsrc=if(between(t\\,4\\,4.2)\\,0.5*sin(2*PI*1000*t)\\,0):s=48000:c=stereo"],
        ...["-t", "8", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "128k", video],
      ]);
      const { made, audio } = await cutClips(
        video,
        [
          { mark: 1, from: 3, to: 6.5 },
          // Past the sound's end: cut whole, padded with silence.
          { mark: 2, from: 5, to: 7.5 },
        ],
        dir,
      );
      expect(audio).toBe(true);
      expect(made.map((each) => each.mark)).toEqual([1, 2]);
      expect(Number(execFileSync("ffprobe", ["-v", "error", "-select_streams", "a", "-show_entries", "stream=duration", "-of", "csv=p=0", path.join(dir, "web", "02.mp4")], { encoding: "utf8" }))).toBeCloseTo(2.5, 1);
      for (const file of ["clips/01.mp4", "web/01.mp4"]) {
        expect(probeAudio(path.join(dir, file))).toMatch(/codec_name=aac\nsample_rate=48000\nchannels=2/);
        // The beep was 4.0 s into the recording, so 1.0 s into a clip cut from 3 s.
        expect(beepAt(path.join(dir, file))).toBeCloseTo(1, 1);
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, FFMPEG_TIMEOUT);
});

const probeAudio = (file: string) => execFileSync("ffprobe", ["-v", "error", "-select_streams", "a", "-show_entries", "stream=codec_name,sample_rate,channels", "-of", "default=nw=1", file], { encoding: "utf8" }).replace(/\r\n/g, "\n").trim();

/** When the first sound after silence starts in `file`, in seconds, by ffmpeg's silencedetect. */
function beepAt(file: string): number {
  const result = spawnSync("ffmpeg", ["-hide_banner", "-nostats", "-i", file, "-vn", "-af", "silencedetect=noise=-40dB:d=0.3", "-f", "null", "-"], { encoding: "utf8" });
  return Number(/silence_end: ([0-9.]+)/.exec(result.stderr)![1]);
}

const studio = fileURLToPath(new URL("../fixtures/hosts/studio/", import.meta.url));
const MAP_SCRIPT = ["void InitLibs () {", "}", "", "//--------------------------------------------------------------------------------------------------", "// Map Initialization", "//--------------------------------------------------------------------------------------------------", "void InitMap () {", "    InitLibs();", "}", ""].join("\n");

describe("captureClips", () => {
  const folders: string[] = [];
  afterEach(async () => {
    await closeTestBrokers();
    await Promise.all(folders.splice(0).map((folder) => rm(folder, { recursive: true, force: true })));
  });

  /**
   * A test map's clip copy and list in an output/ folder, and a host whose game "films" a run in
   * which clip 2's Cue is never seen, or one that went as `ran` says, and records its sound (editor.recordTour) unless `records` is false.
   */
  async function setup({ records = true, ran }: { records?: boolean; ran?: { end: CaptureTourResult["end"]; stops: string; scriptRan?: boolean } } = {}) {
    const folder = await mkdtemp(path.join(os.tmpdir(), "sc2-adjutant-clips-"));
    folders.push(folder);
    const cacheDir = path.join(folder, "cache");
    await mkdir(cacheDir, { recursive: true });
    const file = path.join(folder, "machine.json");
    await writeFile(file, JSON.stringify({ hostAdapter: studio, cacheDir }));
    const loaded = await loadHost(await loadMachineConfig({ file, env: {} }));
    const seen: { mapPath?: string; triggers?: string; mapScript?: string; mapInfo?: Buffer; bank?: string; video?: unknown; startSeconds?: number } = {};
    const host: typeof loaded = {
      ...loaded,
      has: (name) => (name === "editor.recordTour" ? records : loaded.has(name)),
      run: (async (name: Parameters<typeof loaded.run>[0], request: Parameters<typeof loaded.run>[1]) => {
        if (name === "editor.recordTour") return { audio: true };
        if (name !== "editor.captureTour") return loaded.run(name, request as never);
        const tour = request as CaptureTourRequest;
        // As a Host Adapter does, once any copy of it the Editor has open is closed.
        await tour.writeMap?.();
        Object.assign(seen, {
          mapPath: tour.mapPath,
          triggers: await readFile(path.join(tour.mapPath, "Triggers"), "utf8"),
          mapScript: await readFile(path.join(tour.mapPath, "MapScript.galaxy"), "utf8"),
          mapInfo: await readFile(path.join(tour.mapPath, "MapInfo")),
          bank: tour.bank,
          video: tour.video,
          startSeconds: tour.startSeconds,
        });
        await mkdir(tour.outputDir, { recursive: true });
        execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=1600x900:rate=30", "-t", "10", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", path.join(tour.outputDir, "video.mp4")]);
        await writeFile(path.join(tour.outputDir, "video-stops.txt"), ran?.stops ?? "c1 2.000\n1 2.100\nc3 6.000\n3 6.100\n");
        return { frames: 2, end: ran?.end ?? ("done" as const), ...(ran?.scriptRan !== undefined ? { scriptRan: ran.scriptRan } : {}) };
      }) as typeof loaded.run,
    };
    await startTestBroker(host);
    const output = path.join(folder, "workspace", "missions", "yard", "tests", "output");
    const testMap = path.join(output, "Bots.SC2Map");
    const { map, list } = clipFiles(testMap);
    await mkdir(map, { recursive: true });
    await writeFile(path.join(map, "MapInfo"), writeMapInfo({ width: 64, height: 64, tilesetId: "Shakuras", fogType: "Dark", playableBounds: [8, 8, 56, 56], players: [] }));
    await writeFile(path.join(map, "Triggers"), withCustomScript(undefined, "Test", "void Test_Init () {\n}", "Test_Init"));
    await writeFile(path.join(map, "MapScript.galaxy"), MAP_SCRIPT);
    const clips = [1, 2, 3].map((mark) => ({ mark, label: `Clip ${mark}`, description: `What clip ${mark} shows`, seconds: 2 }));
    await writeFile(list, JSON.stringify({ title: "Bots", map: path.basename(map), bank: "ClipRun", leadSeconds: 12, clips, skipped: ["Clip 4"] }));
    return { host, cacheDir, testMap, map, output, seen };
  }

  it.skipIf(!canCut)("films the clip copy in the capture maps folder, cuts each clip whose Cue was seen, and writes clips.json", async () => {
    const { host, cacheDir, testMap, map, output, seen } = await setup();
    const result = await captureClips({ mapPath: testMap }, { host, name: "first", lighting: "UlnarInterior" });

    expect(path.dirname(seen.mapPath!)).toBe(path.join(cacheDir, "capture", "maps"));
    expect(existsSync(seen.mapPath!)).toBe(false);
    expect(seen.bank).toBe("ClipRun");
    expect(seen.video).toEqual({ width: 1600, fps: 30, quality: 0.9, audio: true });
    expect(seen.startSeconds).toBeGreaterThan(12 + 2);
    expect(seen.triggers).toContain("GameSetLighting(&quot;UlnarInterior&quot;, 0.0);");
    expect(seen.mapScript).toContain('GameSetLighting("UlnarInterior", 0.0);');
    expect(seen.mapInfo!.equals(hideErrorsDuringTest(await readFile(path.join(map, "MapInfo"))))).toBe(true);

    const outputDir = path.join(output, "clip-captures", "first");
    expect(result.outputDir).toBe(outputDir);
    expect(result.missing).toEqual(["2 (Clip 2)"]);
    expect(result.failed).toEqual([]);
    expect(result.summary).toContain("Cut 2 clips of 3");
    // A clip the copy was built without is recorded, for the Clip Review, and isn't missing.
    expect(result.capture.skipped).toEqual(["Clip 4"]);
    expect((await readClipCapture(outputDir)).skipped).toEqual(["Clip 4"]);
    expect(result.summary).toContain("no Cue seen for 2 (Clip 2)");
    const written = JSON.parse(await readFile(path.join(outputDir, "clips.json"), "utf8"));
    expect(written).toMatchObject({ title: "Bots", map, name: "first", lighting: "UlnarInterior", end: "done", recording: "recording/video.mp4" });
    expect(written.clips).toEqual([
      { mark: 1, label: "Clip 1", description: "What clip 1 shows", seconds: 2, span: { from: 1.5, to: 5 }, files: { master: "clips/01.mp4", web: "web/01.mp4", poster: "web/01.jpg" } },
      { mark: 2, label: "Clip 2", description: "What clip 2 shows", seconds: 2, missing: true },
      { mark: 3, label: "Clip 3", description: "What clip 3 shows", seconds: 2, span: { from: 5.5, to: 9 }, files: { master: "clips/03.mp4", web: "web/03.mp4", poster: "web/03.jpg" } },
    ]);
    for (const file of ["clips/01.mp4", "web/01.mp4", "web/01.jpg", "clips/03.mp4", "web/03.mp4", "web/03.jpg", "recording/video.mp4"]) expect(existsSync(path.join(outputDir, file))).toBe(true);

    await expect(captureClips({ mapPath: map }, { host, name: "first" })).rejects.toThrow(/already holds a clip capture/);
  }, FFMPEG_TIMEOUT);
  it.skipIf(!canCut)("says the map script most likely didn't compile when the run never started, and only then", async () => {
    const summary = async (end: CaptureTourResult["end"], scriptRan?: boolean) => {
      const { host, testMap } = await setup({ ran: { end, stops: "", ...(scriptRan !== undefined ? { scriptRan } : {}) } });
      const result = await captureClips({ mapPath: testMap }, { host, name: "none" });
      expect(result.missing).toHaveLength(3);
      return result.summary;
    };
    expect(await summary("never started")).toContain("most likely the game couldn't compile the map script");
    expect(await summary("never started", false)).toContain("most likely the game couldn't compile the map script");
    // The script ran, so it's the first clip that never began.
    const ran = await summary("never started", true);
    expect(ran).toContain("look at the first clip's setup");
    expect(ran).not.toContain("compile");
    expect(await summary("game exited")).not.toContain("compile");
    expect(await summary("done")).not.toContain("compile");
  }, FFMPEG_TIMEOUT);

  it("refuses a host that can't record, before it copies or films anything", async () => {
    const { host, cacheDir, testMap, output } = await setup({ records: false });
    await expect(captureClips({ mapPath: testMap }, { host, name: "first" })).rejects.toThrow("Filming clips needs the editor.recordTour capability");
    expect(existsSync(path.join(cacheDir, "capture", "maps"))).toBe(false);
    expect(existsSync(path.join(output, "clip-captures"))).toBe(false);
  });

  it("refuses a test map built without clips", async () => {
    const { host, output } = await setup();
    await expect(captureClips({ mapPath: path.join(output, "Other.SC2Map") }, { host })).rejects.toThrow(/No clip copy at .*Other-clips\.SC2Map/);
  });

  it("refuses a clip list with no clips, leaving no copy in the capture maps folder", async () => {
    const { host, cacheDir, map } = await setup();
    const list = map.replace(/\.SC2Map$/, ".json");
    await writeFile(list, JSON.stringify({ ...JSON.parse(await readFile(list, "utf8")), clips: [] }));
    await expect(captureClips({ mapPath: map }, { host, name: "empty" })).rejects.toThrow(/lists no clips/);
    expect(existsSync(path.join(cacheDir, "capture", "maps"))).toBe(false);
  });
});
