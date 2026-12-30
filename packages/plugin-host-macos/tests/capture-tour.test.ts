// The Mac's TourWorld (macWorld in capture-tour.ts): the parts of it that run without the game.
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import type { CaptureTourRequest, HostContext } from "@team-antioch/sc2-adjutant/plugin-sdk";
import { afterEach, describe, expect, it } from "vitest";

import { finishRecording, macWorld, mapLoadedSince, retryingSignIn, SignInAsked } from "../capture-tour.ts";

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

describe("whether the game has loaded the map", () => {
  it("is told by the newest Text log, made since the run began", async () => {
    const folder = await mkdtemp(path.join(tmpdir(), "sc2-adjutant-game-logs-"));
    folders.push(folder);
    expect(await mapLoadedSince(0, folder)).toBe(false);
    await writeFile(path.join(folder, "2026-12-29 15.12.05 Text.txt"), "");
    // The game's other logs come before the map has loaded.
    await writeFile(path.join(folder, "2026-12-29 15.13.48 SystemInfo.txt"), "");
    const { birthtimeMs } = await stat(path.join(folder, "2026-12-29 15.12.05 Text.txt"));
    expect(await mapLoadedSince(birthtimeMs - 1, folder)).toBe(true);
    // An earlier game's log says nothing of this one.
    expect(await mapLoadedSince(birthtimeMs + 1, folder)).toBe(false);
    expect(await mapLoadedSince(0, path.join(folder, "none"))).toBe(false);
  });
});

describe("a game that asks for a Battle.net sign-in", () => {
  const worldAsking = (signIn?: () => Promise<boolean>) =>
    macWorld({ outputDir: tmpdir() } as CaptureTourRequest, {} as HostContext, { bankFile: "", crop: "crop", gameUp: async () => true, shrinking: new Map(), live: {}, ...(signIn ? { signIn } : {}), log: () => undefined });

  it("ends the watch while the map is still loading", async () => {
    await expect(worldAsking(async () => true).poll!()).rejects.toThrow(SignInAsked);
  });

  it("tries once more with a new game, and keeps that result", async () => {
    const log: string[] = [];
    let tries = 0;
    const result = await retryingSignIn(async () => {
      if (++tries === 1) throw new SignInAsked();
      return "filmed";
    }, (line) => log.push(line));
    expect(result).toBe("filmed");
    expect(tries).toBe(2);
    expect(log).toEqual(["Battle.net asked the game to sign in, so it never loaded the map; trying once more with a new game"]);
  });

  it("gives up after the second time, saying what to do", async () => {
    let tries = 0;
    const attempt = async () => {
      tries++;
      throw new SignInAsked();
    };
    await expect(retryingSignIn(attempt, () => undefined)).rejects.toThrow(/twice in a row.*sign in, then capture again/);
    expect(tries).toBe(2);
  });

  it("doesn't retry any other failure", async () => {
    let tries = 0;
    const attempt = async () => {
      tries++;
      throw new Error("the game never started");
    };
    await expect(retryingSignIn(attempt, () => undefined)).rejects.toThrow("the game never started");
    expect(tries).toBe(1);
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
