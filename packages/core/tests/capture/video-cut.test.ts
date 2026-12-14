// Which HEVC encoder the clip cutter (capture/video-cut.ts) picks for a master, from what this
// machine's ffmpeg lists (#236, ADR-0031): VideoToolbox where ffmpeg has it (a Mac), else libx265,
// so a clip can be cut on any platform, not only the one that records.
import { describe, expect, it } from "vitest";

import { CLIP_QUALITY, hevcCodec } from "../../src/capture/video-cut.js";

/** `ffmpeg -encoders` lines for these encoders, as ffmpeg prints them. */
const listing = (...encoders: string[]) => [" V....D libx264              libx264 H.264 / AVC / MPEG-4 AVC / MPEG-4 part 10 (codec h264)", ...encoders.map((name) => ` V....D ${name.padEnd(20)} ${name} (codec hevc)`)].join("\n");

describe("hevcCodec", () => {
  it("takes VideoToolbox when ffmpeg has it, at CLIP_QUALITY, tagged hvc1 for QuickTime", () => {
    expect(hevcCodec(listing("libx265", "hevc_videotoolbox"))).toEqual(["-c:v", "hevc_videotoolbox", "-q:v", String(CLIP_QUALITY), "-tag:v", "hvc1"]);
  });

  it("takes libx265 otherwise, at a constant rate factor near CLIP_QUALITY's look, tagged hvc1", () => {
    const codec = hevcCodec(listing("libx265"));
    expect(codec.slice(0, 2)).toEqual(["-c:v", "libx265"]);
    const crf = Number(codec[codec.indexOf("-crf") + 1]);
    // x265's default is 28; a master as good as VideoToolbox's 90 is near the visually lossless 18.
    expect(crf).toBeGreaterThanOrEqual(16);
    expect(crf).toBeLessThanOrEqual(20);
    expect(codec.slice(-2)).toEqual(["-tag:v", "hvc1"]);
  });

  it("refuses an ffmpeg with neither, naming both", () => {
    expect(() => hevcCodec(listing())).toThrow(/ffmpeg has neither hevc_videotoolbox nor libx265/);
  });

  it("doesn't take an encoder named only in another's description", () => {
    expect(hevcCodec(" V....D hevc_nvenc           NVIDIA NVENC hevc encoder, unlike libx265 (codec hevc)\n V....D libx265              libx265 H.265 / HEVC (codec hevc)")[1]).toBe("libx265");
    expect(() => hevcCodec(" V....D hevc_nvenc           NVIDIA NVENC hevc encoder, unlike libx265 (codec hevc)")).toThrow();
  });
});
