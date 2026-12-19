// The effect tour (capture/effect-tour.ts): films the game's effect models in the game, for an
// effects gallery.
//
//   npm run effect-tour -- base [<folder>]
//     writes a flat test map's Blueprint into <folder> (by default missions/effect-tour, which git
//     ignores) and compiles it there. Every batch map is a copy of it.
//   npm run effect-tour -- make --models <folder> --base <map> --out <folder> [--batch <n>] [--only <regex>] [--limit <n>]
//     reads each Assets/Effects model core's game-models.json names from <folder> (the files
//     extracted from the install with a CASC extractor, as stormex -I 'assets\\effects\\.*\.m3$' -x
//     writes them), plans its frames from its animations and bounds, and writes batch maps of <n>
//     effects each (120 by default) into <out>/batch-NN/, with a manifest of their frames.
//     Glazes are left out: a glaze is a material laid on another model, and draws nothing alone.
//   npm run effect-tour -- make --folder <folder> --base <map> --out <folder> [--placements <json>] [--batch <n>] [--only <regex>] [--limit <n>]
//     films every .m3 under <folder>/Assets/Effects instead, models not in the game (Heroes of the
//     Storm's, converted for StarCraft II): each batch map imports its models, at their paths under
//     <folder>, and the textures they name, from <folder>/Assets/Textures. --placements names a file
//     shaped like data/effect-sites.json ({"effects": {<path>: {site, missile?, ribbons?}}}), so
//     missiles and ribbon models are moved fast as the game's are; a model it doesn't name is
//     attached at Ref_Origin and moved slowly. A path in it that isn't in <folder> is an error.
//   npm run effect-tour -- capture <out> [--batches <a>-<b>] [--freeze] [--video] [--redo] [--quit-other-games]
//     films each batch through the Editor Broker (Test Document; the game's window is
//     screenshotted at each frame), into <out>/batch-NN/frames/, and writes its index.html. A
//     batch with its index.html is skipped unless --redo, so a stopped run carries on where it was.
//     With --video the game window is recorded too (frames/video.mp4, 1600x900, about 18 MB a minute): each
//     effect gets a clip (clips/<n>.mp4) and the frames where most is on screen (peaks/), for
//     what's over before a screenshot is taken, such as an impact's burst of particles. --video
//     needs a Host Adapter that records (editor.recordTour, the macOS one), and is refused at once without it.
//     A game already running that the tool didn't start stops the capture, since it may be the
//     author's. With --quit-other-games, for an unattended run, each batch quits any such game
//     first (the quit request, Yes, then a kill after 20 s), logging its pid and command; the
//     Editor Broker quits a Test Document game it holds its queue for, and a broker of another
//     protocol is waited out (asked again every minute) rather than failing the run.
//   npm run effect-tour -- pick <out> [--batches <a>-<b>]
//     cuts the clips and picks the frames again from each batch's recording, and rewrites the index
//     of each batch filmed to its end.
//   npm run effect-tour -- recut <tour> <out> [--batches <a>-<b>] [--jobs <n>] [--redo]
//     cuts the clips and picks the frames of an existing tour folder again, without the game, into
//     a new folder <out> with the same layout (batch-NN/clips, peaks, frames, manifest.json,
//     index.html). <tour> is only read: each batch's frames/ is cloned (copy on write on APFS).
//     Encodes run niced, <n> at a time (2 by default). A batch already in <out> with its index.html
//     is skipped unless --redo.
//
// A clip that couldn't be cut (its encode failed, or was stopped at its time limit) leaves no file,
// is listed under its batch's manifest's `failedCuts` and again at the end of the run, and makes the
// run exit 1. recut gives such a batch no index.html, so a re-run cuts it again. capture's and pick's
// index.html marks a batch filmed to its end, which it still is, so it's written: a re-run of
// capture --video cuts such a batch again from its recording rather than filming it again.
//
// Every clip is cut by phase (effectCut in capture/effect-video.ts), each from the Cue the tour saved
// just before it: the attach and Birth, a bit of Stand, the move, the Destroy and the Death, joined
// without the holds between; its manifest.json records each clip's kept spans under `cuts`. The
// batches' lifecycle is capture/effect-tour.ts's; this parses the command's arguments.

import { realpathSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { batchRange, captureBatches, failureLines, makeBatches, pickBatches, recutBatches, type RunFailures } from "../capture/effect-tour.js";
import { loadHost, requireCapability } from "../host/host.js";
import { loadMachineConfig } from "../host/machine-config.js";
import { compileMission } from "../map/compile-mission.js";
import { missionMapPackage } from "../map/mission-package.js";
import { workspaceFor } from "../plugins/workspace.js";

const USAGE = [
  "Usage: effect-tour base [<folder>]",
  "       effect-tour make --models <folder> --base <map> --out <folder> [--batch <n>] [--only <regex>] [--limit <n>]",
  "       effect-tour make --folder <folder> --base <map> --out <folder> [--placements <json>] [--batch <n>] [--only <regex>] [--limit <n>]",
  "       effect-tour capture <out> [--batches <a>-<b>] [--freeze] [--video] [--redo] [--quit-other-games]",
  "       effect-tour pick <out> [--batches <a>-<b>]",
  "       effect-tour recut <tour> <out> [--batches <a>-<b>] [--jobs <n>] [--redo]",
].join("\n");

/** Void (Campaign): a few effect files are only in the campaign's own assets, and it brings in Liberty's. */
const VOID_CAMPAIGN = "bnet:Void (Campaign)/0.0/999,file:Campaigns/Void.SC2Campaign";

function option(args: string[], name: string): string | undefined {
  const index = args.indexOf(`--${name}`);
  if (index < 0) return undefined;
  const [value] = args.splice(index, 2).slice(1);
  return value;
}

function flag(args: string[], name: string): boolean {
  const index = args.indexOf(`--${name}`);
  if (index >= 0) args.splice(index, 1);
  return index >= 0;
}

const rect = (x0: number, y0: number, x1: number, y1: number) => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 },
];

/** The base map: 256 × 256 of flat built floor, so a far camera still sees only floor, the pad at its centre. */
export function effectTourBlueprint(campaignId: string): Record<string, unknown> {
  return {
    id: "effect-tour",
    campaignId,
    title: "Effect Tour",
    summary: "A flat floor with a pad at its centre, where npm run effect-tour films each effect model in turn.",
    setting: "test floor",
    mapSize: { width: 256, height: 256 },
    raggedCliffs: 0,
    tilesetId: "KorhalCityEx2",
    dependencies: [VOID_CAMPAIGN],
    zones: [{ id: "floor", name: "Floor", elevation: 1, landform: "flat", role: "base", surface: "built", polygon: rect(0, 0, 256, 256) }],
    anchors: [{ id: "pad", name: "Pad", zoneId: "floor", kind: "point", position: { x: 128, y: 128, z: 0 } }],
    beats: [{ id: "film", title: "Film", summary: "The tour films each effect on the pad." }],
    placements: [],
    screenplay: { title: "Effect Tour" },
  };
}

async function base(folder: string): Promise<void> {
  const blueprintPath = path.join(folder, "blueprint.json");
  const workspace = await workspaceFor(blueprintPath);
  await mkdir(folder, { recursive: true });
  await writeFile(blueprintPath, `${JSON.stringify(effectTourBlueprint(workspace.campaign.id), null, 2)}\n`);
  const compiled = await compileMission(workspace, blueprintPath, undefined, { host: await loadHost(await loadMachineConfig()) });
  for (const warning of compiled.warnings) console.warn(`Warning: ${warning}`);
  console.log(`Effect tour base map compiled: ${await missionMapPackage(blueprintPath)}`);
}

/** A positive whole number option, or the usage message. */
function count(value: string | undefined, fallback: number | undefined, name: string): number | undefined {
  if (value === undefined) return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) throw new Error(`--${name} takes a whole number above 0, not ${JSON.stringify(value)}\n${USAGE}`);
  return n;
}

/** Prints which clips a run couldn't cut, and makes it exit 1; nothing when it cut them all. */
function reportFailures(failures: RunFailures, again: string): void {
  const lines = failureLines(failures, again);
  for (const line of lines) console.error(line);
  if (lines.length) process.exitCode = 1;
}

const log = (line: string): void => console.log(line);

async function make(args: string[]): Promise<void> {
  const models = option(args, "models");
  const folder = option(args, "folder");
  const base = option(args, "base");
  const out = option(args, "out");
  const placements = option(args, "placements");
  if ((!models && !folder) || !base || !out || (placements && !folder)) throw new Error(USAGE);
  const size = count(option(args, "batch"), 120, "batch")!;
  const only = option(args, "only");
  const limit = count(option(args, "limit"), undefined, "limit");
  await makeBatches({ ...(models ? { models } : {}), ...(folder ? { folder } : {}), ...(placements ? { placements } : {}), base, out, size, ...(only ? { only } : {}), ...(limit ? { limit } : {}), log });
}

async function capture(out: string, args: string[]): Promise<void> {
  const range = option(args, "batches");
  const freeze = flag(args, "freeze");
  const video = flag(args, "video");
  const redo = flag(args, "redo");
  const quitOtherGames = flag(args, "quit-other-games");
  const [from, to] = batchRange(range);
  const host = await loadHost(await loadMachineConfig());
  requireCapability(host, "editor.captureTour", "Filming effects");
  // Up front, rather than film a whole batch and find nothing recorded (ADR-0031).
  if (video) requireCapability(host, "editor.recordTour", "Filming effects with --video");
  const failures: RunFailures = new Map();
  try {
    await captureBatches(out, host, { from, to, freeze, video, redo, quitOtherGames, log }, failures);
  } finally {
    reportFailures(failures, "run the same capture again, or pick, to cut them again from the recording");
  }
}

async function pick(out: string, args: string[]): Promise<void> {
  const [from, to] = batchRange(option(args, "batches"));
  const failures: RunFailures = new Map();
  try {
    await pickBatches(out, { from, to, log }, failures);
  } finally {
    reportFailures(failures, "run pick again to cut them again");
  }
}

async function recut(tour: string, out: string, args: string[]): Promise<void> {
  const [from, to] = batchRange(option(args, "batches"));
  const jobs = Number(option(args, "jobs") ?? 2);
  const redo = flag(args, "redo");
  if (!Number.isInteger(jobs) || jobs < 1) throw new Error("--jobs takes a whole number from 1");
  const failures: RunFailures = new Map();
  try {
    await recutBatches(tour, out, { from, to, jobs, redo, log }, failures);
  } finally {
    reportFailures(failures, "run the same recut again to cut their batches again");
  }
}

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
  if (command === "base") return base(args[0] ?? path.resolve("missions", "effect-tour"));
  if (command === "make") return make(args);
  if (command === "capture" && args[0]) return capture(args[0], args.slice(1));
  if (command === "pick" && args[0]) return pick(args[0], args.slice(1));
  if (command === "recut" && args[0] && args[1] && !args[1].startsWith("--")) return recut(args[0], args[1], args.slice(2));
  console.error(USAGE);
  process.exitCode = 1;
}

// Only when run as the command, so its tests can import it.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
