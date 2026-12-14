// What a capture of planned stops shares, edited areas (edit-capture.ts) and Shots (shots.ts)
// alike: its folder's name, the refusal to reuse a folder, the one editor.captureTour run, through
// the Editor Broker, on a capture copy whose stops each get a planned frame name, and the
// summary's tail.

import { existsSync } from "node:fs";
import { readdir, rename } from "node:fs/promises";
import path from "node:path";

import type { Host } from "../host/host.js";
import type { CaptureTourResult, GameProcess } from "../plugins/plugin-api.js";
import type { CopyRecipe } from "./capture-copy.js";
import { runBrokeredCapture } from "./editor-broker-client.js";

/** A prefix (`capture-` by default) and the time in UTC, as the renders' folders are named. */
export function defaultName(now = new Date(), prefix = "capture-"): string {
  return `${prefix}${now.toISOString().replace(/[-:]/g, "").replace(/\..*$/, "").replace("T", "-")}`;
}

/** Refuses a capture name that isn't a plain folder name. */
export function checkCaptureName(name: string): void {
  if (!/^[\w.-]+$/.test(name) || name.startsWith(".")) throw new Error(`A capture name is letters, digits, dots, dashes and underscores, not ${JSON.stringify(name)}`);
}

/**
 * Refuses a folder that holds an earlier capture: frames, its record (`record`), or stops.txt,
 * which is appended to, so a folder from a run that captured nothing isn't reused either.
 */
export async function refuseUsedFolder(outputDir: string, record: string, holds: string): Promise<void> {
  if (existsSync(outputDir) && (await readdir(outputDir)).some((file) => file.endsWith(".jpg") || file === "stops.txt" || file === record)) {
    throw new Error(`${outputDir} already holds ${holds}: name this capture something else, or move it first`);
  }
}

/**
 * Runs a camera tour of the copy's stops on a capture copy of `source`, through the Editor Broker:
 * the broker names the copy for `label` and the job, writes it, and removes it once the tour is
 * done. The result's `copy` is that copy. The copy's tour holds each stop for TOUR_HOLD_SECONDS,
 * and the host drops a frame taken after it: such stops come back in `late`, with no frame.
 */
export async function runStopTour(
  host: Host,
  request: { readonly source: string; readonly label: string; readonly copy: Omit<Extract<CopyRecipe, { script: "generated" }>, "script">; readonly outputDir: string; readonly log: (line: string) => void; readonly onQueued?: (id: string) => void; readonly signal?: AbortSignal },
): Promise<CaptureTourResult & { readonly copy: string; readonly games: readonly GameProcess[]; readonly startedAt?: string }> {
  const result = await runBrokeredCapture(
    host,
    {
      kind: "capture",
      source: request.source,
      label: request.label,
      copy: { script: "generated", ...request.copy },
      settings: { frameDigits: 2, recordKeys: ["x", "y"], width: 1600, quality: 85, startSeconds: 300, pressSpaceAfterSeconds: 30 },
      outputDir: request.outputDir,
    },
    { log: request.log, ...(request.onQueued ? { onQueued: request.onQueued } : {}), ...(request.signal ? { signal: request.signal } : {}) },
  );
  return { frames: result.frames, end: result.end, late: result.late ?? [], copy: result.copy!, games: result.games ?? [], ...(result.startedAt ? { startedAt: result.startedAt } : {}) };
}

/** Gives each stop's frame (the host names them by stop) its planned name: the frames' paths, null for a stop with none. */
export async function nameFrames(outputDir: string, stops: readonly { readonly stop: number; readonly frame: string }[]): Promise<(string | null)[]> {
  const frames: (string | null)[] = [];
  for (const { stop, frame } of stops) {
    const raw = path.join(outputDir, `${String(stop).padStart(2, "0")}.jpg`);
    if (!existsSync(raw)) {
      frames.push(null);
      continue;
    }
    if (path.basename(raw) !== frame) await rename(raw, path.join(outputDir, frame));
    frames.push(path.join(outputDir, frame));
  }
  return frames;
}

/**
 * A capture's summary: `head`, then how the tour ended early, the stops with no frame, those
 * captured late (`late.names`, each a `late.noun`: "Shot") and those that show only part of what
 * they frame.
 */
export function tourSummary(
  head: string,
  end: CaptureTourResult["end"],
  missing: readonly string[],
  partial: readonly string[],
  partialWhat: { readonly its: string; readonly why: string },
  late: { readonly names: readonly string[]; readonly noun: string } = { names: [], noun: "stop" },
): string {
  const one = late.names.length === 1;
  return [
    head,
    ...(end === "done" ? [] : [`: the tour ended early (${end})`]),
    ...(missing.length ? [`; no frame for ${missing.join(", ")}`] : []),
    ...(late.names.length ? [`; ${late.noun}${one ? "" : "s"} ${late.names.join(", ")} ${one ? "was" : "were"} captured late, after the camera moved on: retake ${one ? "it" : "them"}`] : []),
    ...(partial.length ? [`; ${partial.join(", ")} show${partial.length === 1 ? "s" : ""} only part of ${partial.length === 1 ? "its" : "their"} ${partialWhat.its} (${partialWhat.why})`] : []),
  ].join("");
}
