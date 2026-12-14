// The Mac's TourWorld (macWorld in capture-tour.ts): the parts of it that run without the game.
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import type { CaptureTourRequest, HostContext } from "@team-antioch/sc2-adjutant/plugin-sdk";
import { afterEach, describe, expect, it } from "vitest";

import { macWorld } from "../capture-tour.ts";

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
