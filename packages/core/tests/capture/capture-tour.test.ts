// A Capture Tour's watch (capture/capture-tour.ts), driven through a fake TourWorld, so it's tested
// without the game: the Stops it captures, late frames, the Cues it notes on a recording's timeline,
// a bank an earlier run left, a tour that never starts, the game exiting and the Space presses.
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { type TourWorld, VIDEO_STOPS_FILE, watchTour } from "../../src/capture/capture-tour.js";

/** A bank the game saves, with Windows line endings: int keys `stop` and (when given) `cue`, fixed keys x and y. */
const bank = (stop: number, options: { cue?: number; x?: string; y?: string } = {}) =>
  [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<Bank version="1">',
    '    <Section name="tour">',
    ...(options.cue !== undefined ? ['        <Key name="cue">', `            <Value int="${options.cue}"/>`, "        </Key>"] : []),
    '        <Key name="stop">',
    `            <Value int="${stop}"/>`,
    "        </Key>",
    '        <Key name="x">',
    `            <Value fixed="${options.x ?? "40.5"}"/>`,
    "        </Key>",
    '        <Key name="y">',
    `            <Value fixed="${options.y ?? "-3"}"/>`,
    "        </Key>",
    "    </Section>",
    "</Bank>",
  ].join("\r\n");

/** The bank a capture copy's script saves as the map starts, before any Stop. */
const running = ['<?xml version="1.0" encoding="utf-8"?>', '<Bank version="1">', '    <Section name="tour">', '        <Key name="running">', '            <Value int="1"/>', "        </Key>", "    </Section>", "</Bank>"].join("\r\n");

const folders: string[] = [];
afterEach(async () => {
  await Promise.all(folders.splice(0).map((folder) => rm(folder, { recursive: true, force: true })));
});

/** A capture's output folder on disk, where the watch writes video-stops.txt. */
async function outputDir(): Promise<string> {
  const folder = await mkdtemp(path.join(tmpdir(), "sc2-adjutant-tour-"));
  folders.push(folder);
  return folder;
}

type FakeGame = {
  /** Each bank the game saves, from its time in seconds after the watch starts. */
  readonly banks: readonly (readonly [number, string])[];
  readonly exitAt?: number;
  /** When the map has loaded, on a host that can tell; Infinity when it never does. */
  readonly loadedAt?: number;
  /** Frames (by file name) whose first capture fails. */
  readonly captureFails?: readonly string[];
  /** How long each capture takes, in seconds of the clock. */
  readonly captureSeconds?: number;
  /** Records, its first frame at this time (seconds after the watch starts): Cues before then aren't timed. */
  readonly recordingFrom?: number;
  /** A first recording that waits for its first frame (Cues timed 0) until it fails at this time, before the one from recordingFrom. */
  readonly failedTakeUntil?: number;
};

/** A game and machine on a fake clock: what the watch captured, discarded, recorded and pressed, and what the recorder was asked to Cue. */
function fakeGame(game: FakeGame) {
  let now = 0;
  const frames: string[] = [];
  const discarded: string[] = [];
  const lines: string[] = [];
  const log: string[] = [];
  const spaces: number[] = [];
  const polls: number[] = [];
  const cues: string[] = [];
  const failing = new Set(game.captureFails ?? []);
  const world: TourWorld = {
    gameRunning: async () => game.exitAt === undefined || now < game.exitAt * 1000,
    readBank: async () => {
      const saved = game.banks.filter(([at]) => at * 1000 <= now).at(-1);
      return saved ? { text: saved[1], savedAt: saved[0] * 1000 } : { text: "" };
    },
    capture: async (frame) => {
      now += (game.captureSeconds ?? 0) * 1000;
      if (failing.delete(path.basename(frame))) return false;
      frames.push(path.basename(frame));
      return true;
    },
    discard: async (frame) => {
      discarded.push(path.basename(frame));
    },
    pressSpace: async () => {
      spaces.push(now / 1000);
    },
    record: async (line) => {
      lines.push(line);
    },
    wait: async (seconds) => {
      now += seconds * 1000;
    },
    now: () => now,
    log: (line) => log.push(line),
    ...(game.loadedAt !== undefined ? { mapLoaded: async () => now >= game.loadedAt! * 1000 } : {}),
    poll: async () => {
      polls.push(now / 1000);
    },
    ...(game.recordingFrom !== undefined
      ? {
          recorder: {
            cue: (label: string) => {
              cues.push(label);
              if (game.failedTakeUntil !== undefined && now < game.failedTakeUntil * 1000) return 0;
              const into = now / 1000 - game.recordingFrom!;
              return into >= 0 ? into : undefined;
            },
            ...(game.failedTakeUntil !== undefined ? { take: () => (now < game.failedTakeUntil! * 1000 ? 1 : 2) } : {}),
          },
        }
      : {}),
  };
  return { world, frames, discarded, lines, log, spaces, polls, cues };
}

const SETTINGS = { frameDigits: 3, startSeconds: 60, pressSpaceAfterSeconds: 30 } as const;

describe("watching a Capture Tour's Stops", () => {
  it("captures each new Stop once, records it with its keys when asked, and ends done at -1", async () => {
    const game = fakeGame({
      banks: [
        [1, bank(1, { x: "10", y: "20" })],
        [4, bank(2, { x: "11", y: "21" })],
        [7, bank(3, { x: "12", y: "22" })],
        [10, bank(-1)],
      ],
    });
    const dir = await outputDir();
    expect(await watchTour({ ...SETTINGS, outputDir: dir, recordKeys: ["x", "y"] }, game.world)).toEqual({ frames: 3, end: "done", late: [] });
    expect(game.frames).toEqual(["001.jpg", "002.jpg", "003.jpg"]);
    expect(game.lines).toEqual(["1 10 20\n", "2 11 21\n", "3 12 22\n"]);
    expect(game.spaces).toEqual([]);
  });

  it("reads a bank the Mac's game saves, with Unix line endings", async () => {
    const game = fakeGame({ banks: [[1, bank(1, { x: "10", y: "20" }).replaceAll("\r\n", "\n")], [2, bank(-1).replaceAll("\r\n", "\n")]] });
    expect(await watchTour({ ...SETTINGS, outputDir: await outputDir(), recordKeys: ["x", "y", "z"] }, game.world)).toEqual({ frames: 1, end: "done", late: [] });
    expect(game.lines).toEqual(["1 10 20 \n"]);
  });

  it("writes no stops.txt lines without recordKeys", async () => {
    const game = fakeGame({ banks: [[1, bank(1)], [2, bank(-1)]] });
    expect(await watchTour({ ...SETTINGS, outputDir: await outputDir() }, game.world)).toEqual({ frames: 1, end: "done", late: [] });
    expect(game.lines).toEqual([]);
  });

  it("tries a Stop again when its capture fails, and counts it once", async () => {
    const game = fakeGame({ banks: [[1, bank(1)], [5, bank(-1)]], captureFails: ["001.jpg"] });
    expect(await watchTour({ ...SETTINGS, outputDir: await outputDir() }, game.world)).toEqual({ frames: 1, end: "done", late: [] });
    expect(game.frames).toEqual(["001.jpg"]);
  });

  it("ignores what an earlier run left in the bank until the game saves it again, when attached", async () => {
    const left = bank(-1);
    const game = fakeGame({ banks: [[0, left], [3, bank(1)], [6, bank(-1)]] });
    expect(await watchTour({ ...SETTINGS, outputDir: await outputDir(), leftover: left }, game.world)).toEqual({ frames: 1, end: "done", late: [] });
    expect(game.frames).toEqual(["001.jpg"]);
  });
});

describe("how a Capture Tour ends", () => {
  it("ends 'game exited' when the game quits before -1", async () => {
    const game = fakeGame({ banks: [[1, bank(1)]], exitAt: 5 });
    expect(await watchTour({ ...SETTINGS, outputDir: await outputDir() }, game.world)).toEqual({ frames: 1, end: "game exited", late: [] });
    expect(game.log).toContain("game exited at stop 1");
  });

  it("presses Space every 10 s after pressSpaceAfterSeconds with no Stop, and ends 'never started' after startSeconds", async () => {
    const game = fakeGame({ banks: [] });
    expect(await watchTour({ ...SETTINGS, outputDir: await outputDir() }, game.world)).toEqual({ frames: 0, end: "never started", late: [] });
    expect(game.spaces).toEqual([30, 40, 50, 60]);
    expect(game.log).toContain("the tour never started");
  });

  describe("whose copy says when its script runs", () => {
    const COPY = { ...SETTINGS, startSeconds: 300, runningSeconds: 30, pressSpaceAfterSeconds: 90 } as const;

    it("ends soon after the map loaded when its script never ran, having pressed Space from halfway", async () => {
      const game = fakeGame({ banks: [], loadedAt: 28 });
      expect(await watchTour({ ...COPY, outputDir: await outputDir() }, game.world)).toEqual({ frames: 0, end: "never started", late: [], scriptRan: false });
      expect(game.world.now() / 1000).toBeCloseTo(58, 0);
      expect(game.spaces).toEqual([43, 53]);
      expect(game.log.at(-1)).toContain("its script never ran");
    });

    it("waits for the first Stop of a script that runs, however long its setup takes, without pressing Space", async () => {
      const game = fakeGame({ banks: [[29, running], [140, bank(1)], [150, bank(-1)]], loadedAt: 28 });
      expect(await watchTour({ ...COPY, outputDir: await outputDir() }, game.world)).toEqual({ frames: 1, end: "done", late: [] });
      expect(game.spaces).toEqual([]);
    });

    it("films a script that only starts once Space is pressed at its loading screen", async () => {
      const game = fakeGame({ banks: [[45, running], [60, bank(1)], [70, bank(-1)]], loadedAt: 28 });
      expect(await watchTour({ ...COPY, outputDir: await outputDir() }, game.world)).toEqual({ frames: 1, end: "done", late: [] });
      expect(game.spaces).toEqual([43]);
    });

    it("says the script ran when no Stop follows within startSeconds", async () => {
      const game = fakeGame({ banks: [[29, running]], loadedAt: 28 });
      expect(await watchTour({ ...COPY, outputDir: await outputDir() }, game.world)).toEqual({ frames: 0, end: "never started", late: [], scriptRan: true });
      expect(game.world.now() / 1000).toBeGreaterThan(300);
    });

    it.each([
      ["while the map is still loading", { banks: [[200, running], [210, bank(1)], [220, bank(-1)]], loadedAt: 199 }],
      ["on a host that can't tell when the map has loaded", { banks: [[200, running], [210, bank(1)], [220, bank(-1)]] }],
    ] as const)("doesn't give up early %s", async (_, played) => {
      const game = fakeGame(played);
      expect(await watchTour({ ...COPY, outputDir: await outputDir() }, game.world)).toEqual({ frames: 1, end: "done", late: [] });
    });
  });

  it("stops pressing Space once a Stop comes", async () => {
    const game = fakeGame({ banks: [[35, bank(1)], [80, bank(-1)]] });
    expect(await watchTour({ ...SETTINGS, outputDir: await outputDir() }, game.world)).toEqual({ frames: 1, end: "done", late: [] });
    expect(game.spaces).toEqual([30]);
  });

  it("neither times out nor presses Space once the first Stop has come, through a bank it can't read", async () => {
    // A bank read empty for far longer than startSeconds, as a long tour's bank caught mid-save.
    const game = fakeGame({ banks: [[1, bank(1)], [2, ""], [500, bank(2)], [501, bank(-1)]] });
    expect(await watchTour({ ...SETTINGS, outputDir: await outputDir() }, game.world)).toEqual({ frames: 2, end: "done", late: [] });
    expect(game.spaces).toEqual([]);
  });

  it("rejects once the capture is cancelled", async () => {
    const cancel = new AbortController();
    const game = fakeGame({ banks: [[1, bank(1)]] });
    const watching = watchTour({ ...SETTINGS, outputDir: await outputDir(), signal: cancel.signal }, { ...game.world, capture: async (frame) => (cancel.abort(), game.world.capture(frame)) });
    await expect(watching).rejects.toThrow("the capture was cancelled");
  });
});

describe("late frames", () => {
  it("keeps a frame whose capture ends inside its Stop's hold, timed from the bank's save", async () => {
    // Saved at 1 s and held 2.5 s: the pass at 1 s captures until 2.5 s, inside the hold (to 3.5 s).
    const game = fakeGame({ banks: [[1, bank(1)], [6, bank(-1)]], captureSeconds: 1.5 });
    expect(await watchTour({ ...SETTINGS, outputDir: await outputDir(), holdSeconds: 2.5, recordKeys: ["x"] }, game.world)).toEqual({ frames: 1, end: "done", late: [] });
    expect(game.discarded).toEqual([]);
    expect(game.lines).toEqual(["1 40.5\n"]);
  });

  it("drops a frame whose capture ends after its Stop's hold, lists the Stop as late and doesn't take it again", async () => {
    // Saved at 1 s and held 2.5 s: the pass at 1 s captures until 4 s, after the camera moved on at 3.5 s.
    const game = fakeGame({ banks: [[1, bank(1)], [5, bank(2)], [12, bank(-1)]], captureSeconds: 3 });
    expect(await watchTour({ ...SETTINGS, outputDir: await outputDir(), holdSeconds: 2.5, recordKeys: ["x"] }, game.world)).toEqual({ frames: 0, end: "done", late: [1, 2] });
    expect(game.frames).toEqual(["001.jpg", "002.jpg"]);
    expect(game.discarded).toEqual(game.frames);
    expect(game.lines).toEqual([]);
    expect(game.log).toContain("stop 1: captured 0.5 s after its hold ended, so the camera may have moved on: dropped as late");
  });

  it("drops a Stop as late when its capture failed until after the hold", async () => {
    const game = fakeGame({ banks: [[1, bank(1)], [9, bank(-1)]], captureSeconds: 1.5, captureFails: ["001.jpg"] });
    expect(await watchTour({ ...SETTINGS, outputDir: await outputDir(), holdSeconds: 2.5 }, game.world)).toEqual({ frames: 0, end: "done", late: [1] });
  });

  it("keeps every frame when the request gives no hold", async () => {
    const game = fakeGame({ banks: [[1, bank(1)], [9, bank(-1)]], captureSeconds: 5 });
    expect(await watchTour({ ...SETTINGS, outputDir: await outputDir() }, game.world)).toEqual({ frames: 1, end: "done", late: [] });
    expect(game.discarded).toEqual([]);
  });
});

describe("Cues on a recording's timeline", () => {
  const timeline = async (dir: string) => readFile(path.join(dir, VIDEO_STOPS_FILE), "utf8");

  it("notes a Cue at each new Stop and at each change of the bank's cue key, timed into the video", async () => {
    // Recording from 0.5 s; each clip's bank saves its cue and stop together, as the Clip Run does.
    const game = fakeGame({
      banks: [
        [2, bank(1, { cue: 1 })],
        [5, bank(2, { cue: 2 })],
        [6, bank(2, { cue: 3 })],
        [9, bank(-1, { cue: 3 })],
      ],
      recordingFrom: 0.5,
    });
    const dir = await outputDir();
    expect(await watchTour({ ...SETTINGS, outputDir: dir }, game.world)).toEqual({ frames: 2, end: "done", late: [] });
    expect(game.cues).toEqual(["c1", "1", "c2", "2", "c3"]);
    expect(await timeline(dir)).toBe("c1 1.500\n1 1.500\nc2 4.500\n2 4.500\nc3 5.500\n");
  });

  it("notes nothing, and writes no timeline, without a recorder", async () => {
    const game = fakeGame({ banks: [[2, bank(1, { cue: 1 })], [5, bank(-1, { cue: 1 })]] });
    const dir = await outputDir();
    expect(await watchTour({ ...SETTINGS, outputDir: dir }, game.world)).toEqual({ frames: 1, end: "done", late: [] });
    expect(game.cues).toEqual([]);
    expect(existsSync(path.join(dir, VIDEO_STOPS_FILE))).toBe(false);
  });

  it("notes a cue key seen with no recording under way once the recording starts, saying so once", async () => {
    // Recording from 3 s: the cue key saved at 1 s is noted at the recording's start.
    const game = fakeGame({ banks: [[1, bank(1, { cue: 1 })], [5, bank(2, { cue: 2 })], [8, bank(-1, { cue: 2 })]], recordingFrom: 3 });
    const dir = await outputDir();
    await watchTour({ ...SETTINGS, outputDir: dir }, game.world);
    expect(await timeline(dir)).toBe("c1 0.000\nc2 2.000\n2 2.000\n");
    expect(game.log.filter((line) => line.startsWith("cue c1: no recording under way"))).toEqual(["cue c1: no recording under way to time it yet"]);
  });

  it("drops the Cues noted against a recording that failed before its first frame, and notes the bank's cue key again against the next", async () => {
    // The first recorder waits for its first frame until it fails at 2 s, timing c1, Stop 1 and c2 at
    // 0; the one started again records from 3 s. Only c2, which the bank still holds, is noted again.
    const game = fakeGame({
      banks: [
        [1, bank(1, { cue: 1 })],
        [1.5, bank(1, { cue: 2 })],
        [5, bank(2, { cue: 3 })],
        [8, bank(-1, { cue: 3 })],
      ],
      failedTakeUntil: 2,
      recordingFrom: 3,
    });
    const dir = await outputDir();
    await watchTour({ ...SETTINGS, outputDir: dir }, game.world);
    expect(await timeline(dir)).toBe("c2 0.000\nc3 2.000\n2 2.000\n");
  });

  it("reads an older map's cue key, `mark`, as its cue", async () => {
    const old = (stop: number, cue: number) => bank(stop, { cue }).replace('name="cue"', 'name="mark"');
    const game = fakeGame({ banks: [[1, old(1, 1)], [3, old(-1, 1)]], recordingFrom: 0 });
    const dir = await outputDir();
    await watchTour({ ...SETTINGS, outputDir: dir }, game.world);
    expect(await timeline(dir)).toBe("c1 1.000\n1 1.000\n");
  });

  it("Cues a Stop once though its capture is tried again", async () => {
    const game = fakeGame({ banks: [[1, bank(1)], [5, bank(-1)]], captureFails: ["001.jpg"], recordingFrom: 0 });
    const dir = await outputDir();
    await watchTour({ ...SETTINGS, outputDir: dir }, game.world);
    expect(game.frames).toEqual(["001.jpg"]);
    expect(await timeline(dir)).toBe("1 1.000\n");
  });

  it("ignores a cue an earlier run left in the bank, when attached", async () => {
    const left = bank(-1, { cue: 4 });
    const game = fakeGame({ banks: [[0, left], [3, bank(1, { cue: 5 })], [6, bank(-1, { cue: 5 })]], recordingFrom: 0 });
    const dir = await outputDir();
    await watchTour({ ...SETTINGS, outputDir: dir, leftover: left }, game.world);
    expect(await timeline(dir)).toBe("c5 3.000\n1 3.000\n");
  });

  it("starts the timeline afresh, over one an earlier capture left in the folder", async () => {
    const dir = await outputDir();
    await writeFile(path.join(dir, VIDEO_STOPS_FILE), "c9 1.000\n");
    const game = fakeGame({ banks: [[1, bank(1)], [2, bank(-1)]], recordingFrom: 0 });
    await watchTour({ ...SETTINGS, outputDir: dir }, game.world);
    expect(await timeline(dir)).toBe("1 1.000\n");
  });
});

describe("the adapter's own work each pass", () => {
  it("runs poll() every half second, before it reads the game", async () => {
    const game = fakeGame({ banks: [[1, bank(-1)]] });
    await watchTour({ ...SETTINGS, outputDir: await outputDir() }, game.world);
    expect(game.polls).toEqual([0.5, 1]);
  });

  it("polls every tenth of a second while recording", async () => {
    const game = fakeGame({ banks: [[0.5, bank(-1)]], recordingFrom: 0 });
    await watchTour({ ...SETTINGS, outputDir: await outputDir() }, game.world);
    expect(game.polls).toEqual([0.1, 0.2, 0.3, 0.4, 0.5]);
  });

  it("says when a pass ran slow, as a lead for missed Stops", async () => {
    const game = fakeGame({ banks: [[1, bank(1)], [2, bank(2)], [9, bank(-1)]], captureSeconds: 2 });
    await watchTour({ ...SETTINGS, outputDir: await outputDir() }, game.world);
    expect(game.log).toContain("slow watch loop: 2.5 s since the last poll");
  });
});
