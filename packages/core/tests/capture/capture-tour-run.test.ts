// runCaptureTour (#238): one Capture Tour through the Editor Broker, with the tour's default
// settings, its recording's Stop/Cue timeline, and the game's logs read after it, against the
// `studio` fixture host and a broker in the test's own process.
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import { parseVideoStops, runCaptureTour } from "../../src/capture/capture-tour-run.js";
import { loadHost, type Host } from "../../src/host/host.js";
import { KNOWN_ERRORS_FILE } from "../../src/host/known-errors.js";
import { loadMachineConfig } from "../../src/host/machine-config.js";
import type { CaptureTourRequest } from "../../src/plugins/plugin-api.js";
import { writeMapInfo } from "../../src/terrain/write-map-info.js";
import { tempFolder } from "../mcp/harness.js";
import { closeTestBrokers, startTestBroker } from "../support/editor-broker.js";

const studio = fileURLToPath(new URL("../fixtures/hosts/studio/", import.meta.url));

afterEach(closeTestBrokers);

/** The local time as a GameLogs file name starts: `2026-03-01 10.00.00`. */
const stamp = (date: Date): string => {
  const two = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}.${two(date.getMinutes())}.${two(date.getSeconds())}`;
};

/**
 * A studio host with a broker for its cacheDir and a Map Package to tour. `tour` runs inside each
 * editor.captureTour after the studio's own; with `logs`, the host names a GameLogs folder.
 * `records` is what its editor.recordTour says, sound and all; false, it has none.
 */
async function setup({ logs = false, records = { audio: true }, tour }: { logs?: boolean; records?: { audio: boolean } | false; tour?: (request: CaptureTourRequest, logsFolder: string) => Promise<void> } = {}) {
  const folder = await tempFolder();
  const cacheDir = path.join(folder, "cache");
  const logsFolder = path.join(folder, "GameLogs");
  await mkdir(cacheDir, { recursive: true });
  const file = path.join(folder, "machine.json");
  await writeFile(file, JSON.stringify({ hostAdapter: studio, cacheDir }));
  const loaded = await loadHost(await loadMachineConfig({ file, env: {} }));
  const host: Host = {
    ...loaded,
    has: (name) => (name === "game.logsFolder" ? logs : name === "editor.recordTour" ? records !== false : loaded.has(name)),
    run: (async (name: Parameters<Host["run"]>[0], request: Parameters<Host["run"]>[1]) => {
      if (name === "game.logsFolder") return logsFolder;
      if (name === "editor.recordTour" && records) return records;
      const result = await loaded.run(name, request as never);
      if (name === "editor.captureTour") await tour?.(request as CaptureTourRequest, logsFolder);
      return result;
    }) as Host["run"],
  };
  await startTestBroker(host);
  const source = path.join(folder, "Yard.SC2Map");
  await mkdir(source, { recursive: true });
  await writeFile(path.join(source, "MapInfo"), writeMapInfo({ width: 64, height: 64, tilesetId: "Shakuras", fogType: "Dark", playableBounds: [8, 8, 56, 56], players: [] }));
  const tours = async (): Promise<Record<string, unknown>[]> =>
    (await readFile(path.join(cacheDir, "host.log"), "utf8"))
      .split("\n")
      .filter((line) => line.startsWith("tour "))
      .map((line) => JSON.parse(line.slice(5)) as Record<string, unknown>);
  return { folder, cacheDir, host, source, tours, outputDir: path.join(folder, "frames") };
}

describe("parseVideoStops", () => {
  it("reads Stops and Cues, keeping each one's first time and skipping lines it can't read", () => {
    const timeline = parseVideoStops("c1 2.000\n1 2.700\n2 4.100\n2 4.300\nc2 9.5\nnonsense\n\n");
    expect([...timeline.stops]).toEqual([
      [1, 2.7],
      [2, 4.1],
    ]);
    expect([...timeline.cues]).toEqual([
      [1, 2],
      [2, 9.5],
    ]);
  });

  it("reads an older recording's m<n> lines, from before the bank key was renamed, as Cues", () => {
    expect([...parseVideoStops("m1 2.000\n1 2.700\n").cues]).toEqual([[1, 2]]);
  });
});

describe("runCaptureTour", () => {
  it("runs a generated tour with the default settings, recording each Stop's camera target, and returns its frames, copy and games", async () => {
    const { host, source, tours, outputDir, cacheDir } = await setup();
    const lines: string[] = [];
    const queued: string[] = [];
    const result = await runCaptureTour(host, { source, label: "shots-a", copy: { script: "generated", stops: [[20, 20], [30, 30]] }, outputDir, log: (line) => lines.push(line), onQueued: (id) => queued.push(id) });

    expect(result).toMatchObject({ frames: 2, end: "done", late: [], games: [] });
    expect(path.dirname(result.copy!)).toBe(path.join(cacheDir, "capture", "maps"));
    expect(result.recording).toBeUndefined();
    const [request] = await tours();
    expect(request).toMatchObject({ bank: "ExTour", outputDir, frameDigits: 2, recordKeys: ["x", "y"], width: 1600, quality: 85, startSeconds: 300, pressSpaceAfterSeconds: 30, holdSeconds: 2.5 });
    expect(request!.video).toBeUndefined();
    expect(lines).toContain("stop 2");
    expect(queued).toHaveLength(1);
  });

  it("runs a map's own script with only the settings its caller changes, and no camera keys", async () => {
    const { host, source, tours, outputDir } = await setup();
    await runCaptureTour(host, { source, label: "sheet", copy: { script: "own", bank: "CsSheet" }, settings: { frameDigits: 4, startSeconds: 450, pressSpaceAfterSeconds: 90, quitOtherGames: true }, outputDir });

    const [request] = await tours();
    expect(request).toMatchObject({ bank: "CsSheet", frameDigits: 4, width: 1600, quality: 85, startSeconds: 450, pressSpaceAfterSeconds: 90, quitOtherGames: true });
    expect(request!.recordKeys).toBeUndefined();
    expect(request!.holdSeconds).toBeUndefined();
  });

  it("records when asked, and returns the recording with its Stop/Cue timeline", async () => {
    const { host, source, tours, outputDir } = await setup({
      tour: async (request) => {
        await writeFile(path.join(request.outputDir, "video.mp4"), "");
        await writeFile(path.join(request.outputDir, "video-stops.txt"), "c1 2.000\n1 2.100\nc2 6.000\n2 6.100\n");
      },
    });
    const result = await runCaptureTour(host, { source, label: "clips-a", copy: { script: "own", bank: "ClipRun" }, record: { width: 1600, fps: 30, audio: true }, outputDir });

    expect((await tours())[0]!.video).toEqual({ width: 1600, fps: 30, audio: true });
    expect(result.recording?.video).toBe(path.join(outputDir, "video.mp4"));
    expect([...result.recording!.timeline.cues]).toEqual([
      [1, 2],
      [2, 6],
    ]);
    expect([...result.recording!.timeline.stops]).toEqual([
      [1, 2.1],
      [2, 6.1],
    ]);
  });

  it("asks for the game's sound only when the Host Adapter's editor.recordTour says it records it", async () => {
    const { host, source, tours, outputDir } = await setup({ records: { audio: false } });
    await runCaptureTour(host, { source, label: "clips-a", copy: { script: "own", bank: "ClipRun" }, record: { width: 1600, fps: 30, audio: true }, outputDir });
    expect((await tours())[0]!.video).toEqual({ width: 1600, fps: 30 });
  });

  it("refuses to record on a Host Adapter without editor.recordTour, before queueing the tour", async () => {
    const { host, source, tours, outputDir } = await setup({ records: false });
    await expect(runCaptureTour(host, { source, label: "clips-a", copy: { script: "own", bank: "ClipRun" }, record: { width: 1600, fps: 30 }, outputDir })).rejects.toThrow(
      "Recording a Capture Tour needs the editor.recordTour capability",
    );
    await expect(tours()).rejects.toThrow();
  });

  it("returns no recording when the Host Adapter left none", async () => {
    const { host, source, outputDir } = await setup();
    const result = await runCaptureTour(host, { source, label: "clips-a", copy: { script: "own", bank: "ClipRun" }, record: { width: 1600, fps: 30 }, outputDir });
    expect(result.recording).toBeUndefined();
    expect(result.frames).toBe(2);
  });

  it("reads the logs of the game it started after the tour, against the Workspace's and the Mission's known errors", async () => {
    const { host, source, outputDir, folder } = await setup({
      logs: true,
      tour: async (request, logsFolder) => {
        // The game this tour started crashed: its folder names its pid, and its files the copy it ran.
        request.onGameStarted?.({ pid: 4242, startedAt: new Date().toISOString() });
        const at = stamp(new Date());
        const crash = path.join(logsFolder, `${at} A Computer B98310 P4242 Crash`);
        await mkdir(crash, { recursive: true });
        const parameters = `<Parameters>            -run ${request.mapPath} -displaymode 2`;
        await writeFile(path.join(crash, `${at} ScriptError.txt`), `﻿${"=".repeat(100)}\n${parameters}\n${"=".repeat(100)}\nTrigger Error in 'x': boom\n   Near line 3 in x() in MapScript.galaxy\nCannot load font file [x.ttf].\n`);
        await writeFile(path.join(crash, `${path.basename(crash)}.txt`), "report");
      },
    });
    const workspaceRoot = path.join(folder, "workspace");
    const missionDir = path.join(workspaceRoot, "missions", "yard");
    await mkdir(missionDir, { recursive: true });
    await writeFile(path.join(workspaceRoot, KNOWN_ERRORS_FILE), JSON.stringify({ patterns: [{ match: "Trigger Error in 'x'", reason: "x is a stub", added: "2026-03-01" }] }));
    const result = await runCaptureTour(host, { source, label: "shots-a", copy: { script: "generated" }, outputDir, knownErrors: { workspaceRoot, missionDir } });

    expect(result.games.map((game) => game.pid)).toEqual([4242]);
    expect(result.logs.sessions).toHaveLength(1);
    const [session] = result.logs.sessions;
    expect(session!.crash).toMatchObject({ kind: "Crash" });
    expect(session!.errors.find((error) => error.message.startsWith("Trigger Error"))?.known).toMatchObject({ level: "workspace", reason: "x is a stub" });
  });

  it("says why there are no logs when the Host Adapter names no GameLogs folder", async () => {
    const { host, source, outputDir } = await setup();
    const result = await runCaptureTour(host, { source, label: "shots-a", copy: { script: "generated" }, outputDir });
    expect(result.logs).toMatchObject({ sessions: [], note: expect.stringContaining("doesn't name the game's log folder") });
  });

  it("watches the author's own game with attach, making no copy, and leaves its logs unread while it still runs", async () => {
    const { host, source, outputDir, cacheDir } = await setup({ logs: true });
    const result = await runCaptureTour(host, { source, label: "sheet", copy: { script: "own", bank: "CsSheet" }, attach: true, outputDir });
    expect(result.copy).toBeUndefined();
    expect(result.frames).toBe(2);
    expect(existsSync(path.join(cacheDir, "capture", "maps"))).toBe(false);
    expect(result.logs).toEqual({ folder: "", sessions: [], stale: [], note: "not read: the author's game is still running, so its logs aren't written yet" });
  });
});
