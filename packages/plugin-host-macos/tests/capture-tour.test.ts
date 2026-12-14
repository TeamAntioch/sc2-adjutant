// The Mac's TourWorld (macWorld in capture-tour.ts): the parts of it that run without the game.
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import type { CaptureTourRequest, HostContext } from "@team-antioch/sc2-adjutant/plugin-sdk";
import { afterEach, describe, expect, it } from "vitest";

import { finishRecording, macWorld } from "../capture-tour.ts";

const folders: string[] = [];
afterEach(async () => {
  await Promise.all(folders.splice(0).map((folder) => rm(folder, { recursive: true, force: true })));
});

describe("the Mac's TourWorld", () => {
  it("drops a late frame once its crop is done, without holding up the watch", async () => {
    const folder = await mkdtemp(path.join(tmpdir(), "sc2-adjutant-mac-world-"));
    folders.push(folder);
    const frame = path.join(folder, "001.jpg");
    await writeFile(frame, "");
    let cropped!: () => void;
    const shrinking = new Map<string, Promise<unknown>>([[frame, new Promise<void>((resolve) => (cropped = resolve))]]);
    const request = { outputDir: folder } as CaptureTourRequest;
    const world = macWorld(request, {} as HostContext, { bankFile: path.join(folder, "bank.SC2Bank"), crop: "crop", gameUp: async () => true, shrinking, live: {}, log: () => undefined });

    // The crop is still writing the frame: discard returns at once, and the frame goes once it's done.
    const returned = await Promise.race([world.discard(frame).then(() => true), new Promise((resolve) => setTimeout(() => resolve(false), 100))]);
    expect(returned).toBe(true);
    expect(existsSync(frame)).toBe(true);
    cropped();
    await Promise.all(shrinking.values());
    expect(existsSync(frame)).toBe(false);
  });
});

describe("finishing a tour's recording", () => {
  const recording = (framed: boolean) => ({ into: () => (framed ? 1 : 0), stop: async () => undefined, failed: () => !framed, framed: () => framed });

  it("drops the timeline a recorder that never reached its first frame left, so the tour reads as unrecorded", async () => {
    const folder = await mkdtemp(path.join(tmpdir(), "sc2-adjutant-mac-finish-"));
    folders.push(folder);
    // Cues noted while the helper waited for its first frame are timed at 0.
    await writeFile(path.join(folder, "video-stops.txt"), "c1 0.000\n1 0.000\n");
    await writeFile(path.join(folder, "video.mp4"), "");
    await finishRecording({ recording: recording(false) }, folder, () => undefined);
    expect(existsSync(path.join(folder, "video-stops.txt"))).toBe(false);
  });

  it("drops it too when the recorder failed for good and none is left", async () => {
    const folder = await mkdtemp(path.join(tmpdir(), "sc2-adjutant-mac-finish-"));
    folders.push(folder);
    await writeFile(path.join(folder, "video-stops.txt"), "c1 0.000\n");
    await finishRecording({}, folder, () => undefined);
    expect(existsSync(path.join(folder, "video-stops.txt"))).toBe(false);
  });

  it("keeps the timeline of a recording that has frames", async () => {
    const folder = await mkdtemp(path.join(tmpdir(), "sc2-adjutant-mac-finish-"));
    folders.push(folder);
    await writeFile(path.join(folder, "video-stops.txt"), "c1 2.500\n");
    await finishRecording({ recording: recording(true) }, folder, () => undefined);
    expect(await readFile(path.join(folder, "video-stops.txt"), "utf8")).toBe("c1 2.500\n");
  });
});
