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
// Every clip is cut by phase (effectCut in capture/effect-video.ts): the attach and Birth, a bit of
// Stand, the move, the Destroy and the Death, joined without the holds between; its manifest.json
// records each clip's kept spans under `cuts`.

import { constants as fsConstants, existsSync, realpathSync } from "node:fs";
import { cp, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { parseVideoStops, runCaptureTour } from "../capture/capture-tour-run.js";
import { cutEffect, effectCut, effectSegments, type ClipSpan, type CutOptions, type EffectVideoResult } from "../capture/effect-video.js";
import { batchRange, DEFAULT_HOLD, effectModelData, effectTourScript, batchSeconds, EFFECT_TOUR_BANK, EFFECT_TOUR_INIT, EFFECT_TOUR_SCRIPT_ID, planEffectBatch, type EffectPlacement, type EffectShot, type EffectTourOptions, type HostSites, type TourEffect } from "../capture/effect-tour.js";
import { VIDEO_STOPS_FILE } from "../capture/capture-tour.js";
import { cutEach } from "../capture/video-cut.js";
import { readM3Footprint } from "../catalog/m3-footprint.js";
import { readM3Sequences } from "../catalog/m3-sequences.js";
import { readM3TexturePaths } from "../catalog/m3-textures.js";
import { formatRunLogReport } from "../host/game-run-report.js";
import { loadHost, requireCapability } from "../host/host.js";
import { loadMachineConfig } from "../host/machine-config.js";
import { compileMission } from "../map/compile-mission.js";
import { missionMapPackage } from "../map/mission-package.js";
import { workspaceFor } from "../plugins/workspace.js";
import { withCustomScript } from "../triggers/custom-script.js";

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

/** Every file under `folder`, by its storage path from Assets/ on, lower-cased. */
/** A file's storage path, from its last Assets/ folder on (a folder above can be called assets too), with forward slashes; undefined outside one. */
function storagePath(full: string): string | undefined {
  const slashed = full.replace(/\\/g, "/");
  const at = slashed.toLowerCase().lastIndexOf("/assets/");
  return at >= 0 ? slashed.slice(at + 1) : undefined;
}

/** A positive whole number option, or the usage message. */
function count(value: string | undefined, fallback: number | undefined, name: string): number | undefined {
  if (value === undefined) return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) throw new Error(`--${name} takes a whole number above 0, not ${JSON.stringify(value)}\n${USAGE}`);
  return n;
}

async function storageFiles(folder: string): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  for (const entry of await readdir(folder, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const full = path.join(entry.parentPath, entry.name);
    const storage = storagePath(full);
    if (storage && !files.has(storage.toLowerCase())) files.set(storage.toLowerCase(), full);
  }
  return files;
}

/** Core's data/effect-sites.json: where the game attaches each effect, and the hosts' attachment points. */
type EffectSites = { readonly hosts: Readonly<Record<string, { readonly model: string; readonly sites: HostSites }>>; readonly effects: Readonly<Record<string, EffectPlacement>> };
const effectSites = async (): Promise<EffectSites> => JSON.parse(await readFile(new URL("../../data/effect-sites.json", import.meta.url), "utf8")) as EffectSites;
/** A --placements file's placements by lower-cased path; throws on one whose model isn't among `models`. */
export function folderPlacements(text: string, models: readonly string[]): Map<string, EffectPlacement> {
  const { effects } = JSON.parse(text) as Partial<Pick<EffectSites, "effects">>;
  if (!effects) throw new Error('A placements file holds {"effects": {<path>: {site, missile?, ribbons?}}}');
  const known = new Set(models.map((file) => file.toLowerCase()));
  const strangers = Object.keys(effects).filter((file) => !known.has(file.toLowerCase()));
  if (strangers.length) throw new Error(`Placed models not in the folder (${strangers.length}): ${strangers.slice(0, 12).join(", ")}${strangers.length > 12 ? ", …" : ""}`);
  return new Map(Object.entries(effects).map(([file, placement]) => [file.toLowerCase(), placement]));
}
/** The tour's host, a Marine: its attachment points, which each effect's site is checked against. */
const hostSites = async (): Promise<HostSites> => (await effectSites()).hosts["Marine"]!.sites;

/** One effect's clip as the manifest records it: the clip, its length, and the spans of frames/video.mp4 it keeps, joined in order. */
type ManifestCut = { readonly effect: number; readonly clip: string; readonly seconds: number; readonly spans: readonly ClipSpan[] };

type Manifest = { readonly batch: number; readonly map: string; readonly effects: readonly TourEffect[]; readonly shots: readonly EffectShot[]; readonly seconds: number; readonly cuts?: readonly ManifestCut[]; readonly failedCuts?: readonly number[] };

/** An effect whose clip couldn't be cut, and why. `effect` counts from 0, as the manifest does. */
export type FailedCut = { readonly effect: number; readonly reason: string };
/** What cutting a batch came to: each clip cut, and each that couldn't be. */
type BatchCuts = { readonly videos: ReadonlyMap<number, EffectVideoResult>; readonly failed: readonly FailedCut[] };
/** The clips a run couldn't cut, by batch name. */
export type RunFailures = Map<string, readonly FailedCut[]>;

/** Says which clips a run couldn't cut, and makes it exit 1; nothing when it cut them all. */
function reportFailures(failures: RunFailures, again: string): void {
  if (failures.size === 0) return;
  const count = [...failures.values()].reduce((sum, each) => sum + each.length, 0);
  console.error(`${count} ${count === 1 ? "clip" : "clips"} couldn't be cut; ${again}:`);
  for (const [name, failed] of failures) for (const each of failed) console.error(`  ${name} effect ${each.effect + 1}: ${each.reason}`);
  process.exitCode = 1;
}

async function make(args: string[]): Promise<void> {
  const models = option(args, "models");
  const folder = option(args, "folder");
  const baseMap = option(args, "base");
  const out = option(args, "out");
  const placementsFile = option(args, "placements");
  if ((!models && !folder) || !baseMap || !out || (placementsFile && !folder)) throw new Error(USAGE);
  const size = count(option(args, "batch"), 120, "batch")!;
  const only = option(args, "only");
  const limit = count(option(args, "limit"), undefined, "limit");
  // A folder's models are imported into the maps; the game's are named by their storage path.
  const files = await storageFiles(folder ?? models!);
  const gameModels = folder
    ? [...files.entries()].filter(([key]) => key.startsWith("assets/effects/") && key.endsWith(".m3")).map(([, full]) => storagePath(full)!).sort()
    : (JSON.parse(await readFile(new URL("../../data/game-models.json", import.meta.url), "utf8")) as string[]);
  // A folder's models aren't the game's: no actor says where to attach them, so they go at Ref_Origin
  // unless a --placements file says otherwise.
  const placements = placementsFile
    ? folderPlacements(await readFile(placementsFile, "utf8"), gameModels)
    : new Map(folder ? [] : Object.entries((await effectSites()).effects).map(([file, placement]) => [file.toLowerCase(), placement]));
  const host = await hostSites();
  const effects: TourEffect[] = [];
  const missing: string[] = [];
  const unreadable: string[] = [];
  for (const file of gameModels) {
    // A folder's own spelling of the path is kept, so compared in lower case.
    if (!file.toLowerCase().startsWith("assets/effects/") || file.toLowerCase().startsWith("assets/effects/glaze/")) continue;
    if (only && !new RegExp(only, "i").test(file)) continue;
    const found = files.get(file.toLowerCase());
    if (!found) {
      missing.push(file);
      continue;
    }
    try {
      const data = new Uint8Array(await readFile(found));
      const { min, max } = readM3Footprint(data);
      const placement = placements.get(file.toLowerCase());
      effects.push({ file, sequences: readM3Sequences(data), min, max, ...(placement ? { placement } : {}) });
    } catch (error) {
      unreadable.push(`${file} (${(error as Error).message})`);
    }
  }
  const taken = limit ? effects.slice(0, limit) : effects;
  await mkdir(out, { recursive: true });
  let total = 0;
  let frames = 0;
  const missingTextures = new Set<string>();
  for (let b = 0; b * size < taken.length; b++) {
    const batch = planEffectBatch(taken.slice(b * size, (b + 1) * size), host);
    const name = `batch-${String(b + 1).padStart(2, "0")}`;
    const dir = path.join(out, name);
    const map = path.join(dir, `effect-tour-${String(b + 1).padStart(2, "0")}.SC2Map`);
    await rm(map, { recursive: true, force: true });
    await mkdir(dir, { recursive: true });
    await cp(baseMap, map, { recursive: true });
    await rm(path.join(map, "MapScript.galaxy"), { force: true });
    await writeFile(path.join(map, "Triggers"), withCustomScript(undefined, EFFECT_TOUR_SCRIPT_ID, effectTourScript(batch), EFFECT_TOUR_INIT));
    await mkdir(path.join(map, "Base.SC2Data", "GameData"), { recursive: true });
    await writeFile(path.join(map, "Base.SC2Data", "GameData", "ModelData.xml"), effectModelData(batch));
    if (folder) {
      // Imported at the paths they're named by: the model's own, and each texture's as the model names it.
      for (const effect of batch.effects) {
        const source = files.get(effect.file.toLowerCase())!;
        await mkdir(path.dirname(path.join(map, effect.file)), { recursive: true });
        await cp(source, path.join(map, effect.file));
        for (const texture of readM3TexturePaths(new Uint8Array(await readFile(source)))) {
          const found = files.get(texture.replace(/\\/g, "/").toLowerCase());
          if (!found) {
            missingTextures.add(texture);
            continue;
          }
          const to = path.join(map, texture.replace(/\\/g, "/"));
          await mkdir(path.dirname(to), { recursive: true });
          await cp(found, to);
        }
      }
    }
    const seconds = batchSeconds(batch);
    const manifest: Manifest = { batch: b + 1, map, effects: batch.effects, shots: batch.shots, seconds };
    await writeFile(path.join(dir, "manifest.json"), `${JSON.stringify(manifest, null, 1)}\n`);
    total += seconds;
    frames += batch.shots.length;
    console.log(`${name}: ${batch.effects.length} effects, ${batch.shots.length} frames, about ${Math.ceil(seconds / 60)} min in game`);
  }
  if (folder && missingTextures.size) console.log(`Textures not in ${folder} (${missingTextures.size}): ${[...missingTextures].slice(0, 12).join(", ")}${missingTextures.size > 12 ? ", …" : ""}`);
  console.log(`${taken.length} effects, ${frames} frames in ${Math.ceil(taken.length / size)} batches, about ${Math.round(total / 60)} min in game plus 1–2 min to start each batch`);
  if (missing.length) console.log(`Not in ${models} (${missing.length}): ${missing.slice(0, 12).join(", ")}${missing.length > 12 ? ", …" : ""}`);
  if (unreadable.length) console.log(`Unreadable (${unreadable.length}): ${unreadable.join("; ")}`);
}

const html = (text: string): string => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** A batch's contact sheet: one row per effect, its frames in order, each labelled, then its clip and picked frames when it was recorded. */
function batchIndex(manifest: Manifest, framesDir: string, present: ReadonlySet<string>, videos: ReadonlyMap<number, EffectVideoResult> = new Map()): string {
  const dir = path.dirname(framesDir);
  const rel = (file: string) => html(path.relative(dir, file).split(path.sep).join("/"));
  const rows = manifest.effects.map((effect, n) => {
    const shots = manifest.shots.filter((shot) => shot.effect === n);
    const cells = shots.map((shot) => {
      const frame = `${String(shot.stop).padStart(4, "0")}.jpg`;
      return present.has(frame)
        ? `<figure><img loading="lazy" src="${html(path.basename(framesDir))}/${frame}"><figcaption>${shot.label}</figcaption></figure>`
        : `<figure class="missing"><div>no frame</div><figcaption>${shot.label}</figcaption></figure>`;
    });
    const anims = effect.sequences.map((sequence) => `${sequence.name} ${sequence.durationMs / 1000}s${sequence.looping ? "" : " once"}`).join(", ") || "no animations";
    const video = videos.get(n);
    const recorded = video
      ? `<div class="row"><figure><video src="${rel(video.clip)}" controls loop muted playsinline preload="none"></video><figcaption>clip</figcaption></figure>${video.peaks
          .map((peak) => `<figure><img loading="lazy" src="${rel(peak.file)}"><figcaption>+${peak.seconds.toFixed(2)} s</figcaption></figure>`)
          .join("")}${video.peaks.length ? "" : `<figure class="missing"><div>nothing new on screen</div><figcaption>video</figcaption></figure>`}</div>`
      : "";
    return `<section><h2>${html(effect.file.replace(/^Assets\/Effects\//, ""))}</h2><p>${html(anims)}</p><div class="row">${cells.join("")}</div>${recorded}</section>`;
  });
  return `<!doctype html><meta charset="utf-8"><title>Effect tour, batch ${manifest.batch}</title>
<style>body{font:14px system-ui;background:#222;color:#ddd;margin:16px}h2{font-size:14px;margin:16px 0 2px}p{margin:0 0 6px;color:#999}.row{display:flex;gap:6px;flex-wrap:wrap}figure{margin:0}img,video{width:320px;display:block}.row+.row{margin-top:6px}figcaption{font-size:12px;color:#aaa}.missing div{width:320px;height:180px;background:#400;display:grid;place-items:center}</style>
<h1>Effect tour, batch ${manifest.batch}</h1>
${rows.join("\n")}
`;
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
    await captureBatches(out, host, { from, to, freeze, video, redo, quitOtherGames }, failures);
  } finally {
    reportFailures(failures, "run the same capture again, or pick, to cut them again from the recording");
  }
}

export type CaptureSettings = { readonly from: number; readonly to: number; readonly freeze: boolean; readonly video: boolean; readonly redo: boolean; readonly quitOtherGames: boolean };

export async function captureBatches(out: string, host: Awaited<ReturnType<typeof loadHost>>, { from, to, freeze, video, redo, quitOtherGames }: CaptureSettings, failures: RunFailures): Promise<void> {
  const batches = (await readdir(out)).filter((name) => /^batch-\d+$/.test(name)).sort();
  for (const name of batches) {
    const number = Number(name.slice(6));
    if (number < from || number > to) continue;
    const dir = path.join(out, name);
    const manifest = JSON.parse(await readFile(path.join(dir, "manifest.json"), "utf8")) as Manifest;
    const framesDir = path.join(dir, "frames");
    const have = existsSync(framesDir) ? new Set((await readdir(framesDir)).filter((file) => file.endsWith(".jpg"))) : new Set<string>();
    // A batch filmed to its end has its index; a frame or two the capture missed doesn't refilm it.
    if (!redo && existsSync(path.join(dir, "index.html"))) {
      if (video && manifest.failedCuts?.length) {
        // Filmed, but some of its clips couldn't be cut: the recording is there to cut them from.
        console.log(`${name}: already filmed, with ${manifest.failedCuts.length} clips not cut; cutting it again`);
        const { failed } = await pickBatch(dir, manifest);
        if (failed.length) failures.set(name, failed);
        continue;
      }
      console.log(`${name}: already filmed (${have.size} of ${manifest.shots.length} frames), skipped`);
      continue;
    }
    // The batch's own map, wherever the folder now is.
    const map = path.join(dir, path.basename(manifest.map));
    // The broker's copy gets this run's script, in place of the one the batch was made with, so it
    // matches this run's options (--freeze, and --video's Cue before each attach); the batch's map is left as it was made.
    const options: EffectTourOptions = { freeze, video };
    const customScript = { id: EFFECT_TOUR_SCRIPT_ID, script: effectTourScript(planEffectBatch(manifest.effects, await hostSites()), options), init: EFFECT_TOUR_INIT };
    await rm(framesDir, { recursive: true, force: true });
    const started = Date.now();
    console.log(`${name}: filming ${manifest.effects.length} effects, ${manifest.shots.length} frames (about ${Math.ceil(manifest.seconds / 60)} min once the game is up)`);
    const { frames, end, logs } = await runCaptureTour(host, {
      source: map,
      label: name,
      copy: { script: "own", bank: EFFECT_TOUR_BANK, customScript },
      ...(video ? { record: VIDEO_SETTINGS } : {}),
      settings: { frameDigits: 4, startSeconds: 450, pressSpaceAfterSeconds: 90, ...(quitOtherGames ? { quitOtherGames: true } : {}) },
      outputDir: framesDir,
      log: (line) => console.log(`  ${line}`),
    });
    // Outside any Workspace, so with no known-error list: every error is new.
    for (const line of formatRunLogReport(logs, `${name}: game logs`)) console.log(`  ${line}`);
    const present = new Set(existsSync(framesDir) ? (await readdir(framesDir)).filter((file) => file.endsWith(".jpg")) : []);
    const { videos, failed }: BatchCuts = video ? await cutBatch(dir, manifest) : { videos: new Map(), failed: [] };
    if (video) await writeManifest(dir, manifest, { videos, failed });
    if (failed.length) failures.set(name, failed);
    // Only a batch filmed to its end gets its index, which marks it done: one that ended early is filmed again.
    if (end === "done") await writeFile(path.join(dir, "index.html"), batchIndex(manifest, framesDir, present, videos));
    const missed = manifest.shots.filter((shot) => !present.has(`${String(shot.stop).padStart(4, "0")}.jpg`));
    console.log(`${name}: ${frames} frames, ${end}, ${Math.round((Date.now() - started) / 60000)} min${missed.length ? `; ${missed.length} missing` : ""}; ${path.join(dir, "index.html")}`);
  }
}

/**
 * The recording's size, rate and HEVC quality: the stills' 1600x900, at 30 fps, at a quality that
 * keeps sparks and particles (at 0.5 they smeared away). Sizes: docs/reference/effect-tour.md.
 */
const VIDEO_SETTINGS = { width: 1600, fps: 30, quality: 0.9 } as const;

/** The hold the batch's map was filmed with (its script's fxHold), else the default: the segments are placed by it. */
async function batchHold(dir: string, manifest: Manifest): Promise<number> {
  for (const map of [path.join(dir, path.basename(manifest.map)), manifest.map]) {
    const triggers = path.join(map, "Triggers");
    if (!existsSync(triggers)) continue;
    const hold = /fxHold = ([0-9.]+);/.exec(await readFile(triggers, "utf8"))?.[1];
    if (hold) return Number(hold);
  }
  return DEFAULT_HOLD;
}

/**
 * Cuts a batch's recording into each effect's clip and picked frames, going on past a clip that
 * can't be cut; nothing when it has no recording. The recording is read from `dir`'s frames/ and
 * the hold from its map; the clips and peaks are written into `outDir` (`dir` by default), `jobs`
 * effects at a time.
 */
async function cutBatch(dir: string, manifest: Manifest, outDir = dir, options: CutOptions & { readonly jobs?: number } = {}): Promise<BatchCuts> {
  const framesDir = path.join(dir, "frames");
  const video = path.join(framesDir, "video.mp4");
  const stopsFile = path.join(framesDir, VIDEO_STOPS_FILE);
  const results = new Map<number, EffectVideoResult>();
  const failed: FailedCut[] = [];
  if (!existsSync(video) || !existsSync(stopsFile)) {
    console.log(`  no recording in ${framesDir}`);
    return { videos: results, failed };
  }
  const timeline = parseVideoStops(await readFile(stopsFile, "utf8"));
  const hold = await batchHold(dir, manifest);
  const segments = effectSegments(manifest.shots, timeline, hold);
  // Planned again from the manifest, as the batch was filmed: the plan gives each part's waits.
  const plans = planEffectBatch(manifest.effects, await hostSites()).plans;
  await rm(path.join(outDir, "clips"), { recursive: true, force: true });
  await rm(path.join(outDir, "peaks"), { recursive: true, force: true });
  const cuts = await cutEach(
    segments,
    async (segment) => {
      const cut = effectCut(segment, manifest.shots, plans[segment.effect]!, timeline, hold);
      results.set(segment.effect, await cutEffect(video, segment, outDir, String(segment.effect + 1).padStart(4, "0"), cut, options));
    },
    { jobs: options.jobs ?? 1, onFailed: ({ cut: segment, reason }) => console.log(`  effect ${segment.effect + 1}: couldn't cut its clip: ${reason}`) },
  );
  failed.push(...cuts.failed.map(({ cut: segment, reason }) => ({ effect: segment.effect, reason })));
  const unplaced = manifest.effects.length - segments.length;
  console.log(`  ${results.size} clips, ${[...results.values()].reduce((sum, each) => sum + each.peaks.length, 0)} picked frames${failed.length ? `; ${failed.length} couldn't be cut` : ""}${unplaced ? `; ${unplaced} effects not found in the recording` : ""}`);
  return { videos: results, failed: failed.sort((a, b) => a.effect - b.effect) };
}

const clipSeconds = (spans: readonly ClipSpan[]): number => spans.reduce((sum, span) => sum + span.to - span.from, 0);
const round3 = (value: number): number => Math.round(value * 1000) / 1000;

/** Writes `dir`'s manifest.json with each clip's kept spans (`cuts`) and the effects whose clips couldn't be cut (`failedCuts`), in effect order. */
async function writeManifest(dir: string, manifest: Manifest, { videos, failed }: BatchCuts): Promise<void> {
  const cuts: ManifestCut[] = [...videos.values()]
    .sort((a, b) => a.effect - b.effect)
    .map((each) => ({
      effect: each.effect,
      clip: path.relative(dir, each.clip).split(path.sep).join("/"),
      seconds: round3(clipSeconds(each.spans)),
      spans: each.spans.map((span) => ({ parts: span.parts, from: round3(span.from), to: round3(span.to) })),
    }));
  await writeFile(path.join(dir, "manifest.json"), `${JSON.stringify({ ...manifest, cuts, failedCuts: failed.length ? failed.map((each) => each.effect) : undefined }, null, 1)}\n`);
}

/**
 * Cuts a batch's recording again in place, and writes its manifest. Only an index capture wrote is
 * rewritten: an index marks a batch filmed to its end, and one that ended early, or never started,
 * has to stay unmarked so capture films it again. A clip that couldn't be cut doesn't take the index
 * away, or capture would film the batch again and lose the recording.
 */
async function pickBatch(dir: string, manifest: Manifest): Promise<BatchCuts> {
  const name = path.basename(dir);
  const framesDir = path.join(dir, "frames");
  const cut = await cutBatch(dir, manifest);
  await writeManifest(dir, manifest, cut);
  const index = path.join(dir, "index.html");
  if (!existsSync(index)) {
    console.log(`${name}: not filmed to its end; clips cut, no index written`);
    return cut;
  }
  const present = new Set(existsSync(framesDir) ? (await readdir(framesDir)).filter((file) => file.endsWith(".jpg")) : []);
  await writeFile(index, batchIndex(manifest, framesDir, present, cut.videos));
  console.log(`${name}: ${index}`);
  return cut;
}

export async function pick(out: string, args: string[]): Promise<void> {
  const [from, to] = batchRange(option(args, "batches"));
  const failures: RunFailures = new Map();
  for (const name of (await readdir(out)).filter((each) => /^batch-\d+$/.test(each)).sort()) {
    const number = Number(name.slice(6));
    if (number < from || number > to) continue;
    const dir = path.join(out, name);
    if (!existsSync(path.join(dir, "manifest.json"))) {
      console.log(`${name}: no manifest.json, skipped`);
      continue;
    }
    const manifest = JSON.parse(await readFile(path.join(dir, "manifest.json"), "utf8")) as Manifest;
    console.log(`${name}:`);
    const { failed } = await pickBatch(dir, manifest);
    if (failed.length) failures.set(name, failed);
  }
  reportFailures(failures, "run pick again to cut them again");
}

/**
 * Re-cuts a tour folder into `out` without the game: for each batch, its frames/ cloned, its clips
 * and peaks cut again from the recording there, and its manifest (with each clip's spans) and index
 * written. Nothing in `tour` is written. A batch not filmed to its end (no index.html) gets clips
 * but no index, as `pick` leaves it. Neither does one with a clip that couldn't be cut, so a re-run
 * cuts it again.
 */
export async function recut(tour: string, out: string, args: string[]): Promise<void> {
  const [from, to] = batchRange(option(args, "batches"));
  const jobs = Number(option(args, "jobs") ?? 2);
  const redo = flag(args, "redo");
  if (!Number.isInteger(jobs) || jobs < 1) throw new Error("--jobs takes a whole number from 1");
  const source = path.resolve(tour);
  const target = path.resolve(out);
  if (target === source || target.startsWith(`${source}${path.sep}`) || source.startsWith(`${target}${path.sep}`)) throw new Error("recut writes to a folder of its own, not in or around the tour it reads");
  let bytes = 0;
  let seconds = 0;
  let clips = 0;
  const failures: RunFailures = new Map();
  for (const name of (await readdir(source)).filter((each) => /^batch-\d+$/.test(each)).sort()) {
    const number = Number(name.slice(6));
    if (number < from || number > to) continue;
    const dir = path.join(source, name);
    const outDir = path.join(target, name);
    if (!existsSync(path.join(dir, "manifest.json"))) {
      console.log(`${name}: no manifest.json, skipped`);
      continue;
    }
    if (!redo && existsSync(path.join(outDir, "index.html"))) {
      console.log(`${name}: already cut, skipped`);
      continue;
    }
    const manifest = JSON.parse(await readFile(path.join(dir, "manifest.json"), "utf8")) as Manifest;
    console.log(`${name}:`);
    await rm(outDir, { recursive: true, force: true });
    await mkdir(outDir, { recursive: true });
    const framesDir = path.join(outDir, "frames");
    if (existsSync(path.join(dir, "frames"))) await cp(path.join(dir, "frames"), framesDir, { recursive: true, mode: fsConstants.COPYFILE_FICLONE });
    const { videos, failed } = await cutBatch(dir, manifest, outDir, { nice: true, jobs });
    await writeManifest(outDir, manifest, { videos, failed });
    for (const each of videos.values()) {
      bytes += (await stat(each.clip)).size;
      seconds += clipSeconds(each.spans);
      clips++;
    }
    if (failed.length) {
      failures.set(name, failed);
      console.log(`${name}: ${failed.length} of its clips couldn't be cut; no index written, so a re-run cuts it again`);
      continue;
    }
    if (!existsSync(path.join(dir, "index.html"))) {
      console.log(`${name}: not filmed to its end; clips cut, no index written`);
      continue;
    }
    const present = new Set(existsSync(framesDir) ? (await readdir(framesDir)).filter((file) => file.endsWith(".jpg")) : []);
    await writeFile(path.join(outDir, "index.html"), batchIndex(manifest, framesDir, present, videos));
    console.log(`${name}: ${path.join(outDir, "index.html")}`);
  }
  if (clips) console.log(`${clips} clips cut this run, ${(bytes / 1024 ** 3).toFixed(2)} GB, ${(seconds / clips).toFixed(1)} s on average`);
  reportFailures(failures, "run the same recut again to cut their batches again");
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
