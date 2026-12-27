// The Still Review builder (#124): one round of a set's review, made from capture_shots folders.
// Each version (a change to the map, in order) is one or more capture folders of the set's Shots;
// a later folder, a retake, fills the Shots the earlier ones lack (no frame, or a wrong one),
// matched by place (rect, pitch and yaw), since a retake numbers its own Shots from 1. Every frame
// is checked against a reference capture (frame-check.ts). The round's folder,
// missions/<id>/output/stills/<set>/<round>/ for a Mission, gets:
//
// - review.json: every Shot's frames with their status, the problems, the retakes to make and the summary;
// - frames/: the frames the page shows, at most 1600 px wide, as <version's number>-<shot>.jpg;
// - index.html: the page (still-review-page.ts), published as an artifact with them beside it.
//
// The author's choices on the page are kept in the artifact's db; recordStillFeedback writes the
// rows an agent read from it as feedback.json and feedback.md, which the next round shows. Each
// Shot gets a verdict: good or needs work with one version, else the best version or no change. A
// Shot's Marks, places the author drew round on its frame (a straight or diagonal rectangle, or a
// shape drawn with the pen) with a note each, are recorded with the ground they cover, through the
// camera of the frame they were drawn on, and a copy of each frame drawn on with its own Marks in
// it (marks/<version's number>-<shot>.jpg, named as in frames/), so the agent sees what was marked as well as where.
// What it shares with a Clip Review is review-round.ts's: a Shot is its item kind.
//
// A version can say why it changed what each Shot shows (reasons): the page prints it under that
// version's frame, so the author judges the change against what it was meant to do.
//
// Given the previous round, each frame is also scored for how much it changed since that round's
// frame of the same Shot and version (frame-change.ts), and the page can sort the Shots a
// recapture changed to the top. A version new this round is scored against the previous round's
// last version, the one it most likely grew from.

import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import sharp from "sharp";
import { z } from "zod";

import { frameOutline, goodCorners } from "../edit/paint-region-edit.js";
import { containsPoint, type Point } from "../terrain/polygon.js";
import { frameToGround } from "./area-tour.js";
import { CHANGED, frameChange } from "./frame-change.js";
import { checkFrames } from "./frame-check.js";
import { type DbRow, type Feedback, fillRound, lacksByVersion, NO_CHANGE, ONE_VERSION_VERDICTS, openRound, pageVersions, recordRound, type ReviewTarget, type RoundFeedback, type RoundKind, type RoundVersion, verdictsOf } from "./review-round.js";
import { type CapturedShot, readShotsRecord } from "./shots.js";
import { missionStillsDir, zonePoint } from "./zone-shots.js";
import { stillReviewPage } from "./still-review-page.js";

/** The widest frame the page gets. */
const FRAME_WIDTH = 1600;

export { NO_CHANGE };
/** The verdicts on a Shot with one version. */
export const STILL_VERDICTS = ONE_VERSION_VERDICTS;
/** The quick tags the page offers. */
export const STILL_TAGS = ["too-busy", "too-flat", "seams", "wrong-colour"] as const;

export type FrameStatus = "ok" | "missing" | "late" | "wrong" | "unconfirmed";

/** What a version meant to do at a Shot, by the Shot's number in the set (its first capture's). */
export type ShotReason = { readonly shot: number; readonly why: string };

export type StillVersion = RoundVersion & { readonly reasons?: readonly ShotReason[] };

export type BuildStillReviewOptions = {
  /** A Mission (its round goes in its output/stills/), or a folder of sets for any Map Package. */
  readonly target: ReviewTarget;
  readonly set: string;
  readonly round: string;
  readonly versions: readonly StillVersion[];
  /** The capture the frames are checked against: by default the first version's first. */
  readonly reference?: string;
  /** The previous round's folder, whose feedback the page shows beside each Shot. */
  readonly previous?: string;
  /** The lighting the frames were captured in, for the header. */
  readonly lighting?: string;
};

/** A Shot as capture_shots places it: what matches a retake's Shot to the set's. */
export type StillShotSpec = { readonly rect: readonly number[]; readonly pitch: number; readonly yaw: number; readonly label?: string };

export type StillFrame = {
  readonly version: string;
  readonly status: FrameStatus;
  /** The copy the page shows, relative to the round's folder, or null when it is left off. */
  readonly frame: string | null;
  /** The capture folder it came from, or that was found lacking. */
  readonly capture: string;
  /** Its frame check's scores, for a checked frame. */
  readonly own?: number;
  readonly match?: { readonly shot: number; readonly score: number };
  /** How much it changed since the previous round's frame of its Shot and version (0..1), when both have one. */
  readonly change?: number;
  /** For a version new this round: the previous round's version it was scored against, its last. */
  readonly changeFrom?: string;
  /** What its version meant to do there, for the page to print under it. */
  readonly why?: string;
};

/** A rectangle on a frame: [left, top, right, bottom], fractions of its width and height from its top-left corner. */
export type MarkBox = readonly [number, number, number, number];

/**
 * A Mark: a place the author drew round on a Shot's frame, the note on it, and the version whose frame
 * it was drawn on. A straight rectangle is its box. A diagonal one, or a shape drawn with the pen, has
 * its corners, in order round it, as fractions of the frame, and its box is the one round them.
 */
export type ShotMark = { readonly box: MarkBox; readonly corners?: readonly Point[]; readonly note: string; readonly version?: string };

export type ShotFeedback = Feedback & { readonly marks?: readonly ShotMark[] };

export type StillReviewShot = StillShotSpec & {
  readonly shot: number;
  readonly frames: readonly StillFrame[];
  /** The previous round's feedback on it. */
  readonly previous?: ShotFeedback;
  /** Its most changed version's change since the previous round, when any frame has one. */
  readonly change?: number;
};

export type StillProblem = { readonly shot: number; readonly label?: string; readonly version: string; readonly status: "missing" | "late" | "wrong"; readonly shows?: number };

export type StillReview = {
  readonly mission?: string;
  readonly map: string;
  readonly set: string;
  readonly round: string;
  readonly lighting?: string;
  /** The Mission's map size in cells, which a Mark's ground is clipped to. */
  readonly mapSize?: { readonly width: number; readonly height: number };
  readonly versions: readonly { readonly label: string; readonly note?: string; readonly captures: readonly string[] }[];
  readonly reference: string;
  readonly previous?: { readonly round: string; readonly overall?: string };
  readonly shots: readonly StillReviewShot[];
  /** The frames left off the page, by Shot and version. */
  readonly problems: readonly StillProblem[];
  /** The frames shown with a badge: the check couldn't confirm their place. */
  readonly unconfirmed: readonly { readonly shot: number; readonly label?: string; readonly version: string }[];
  /** For each version with problems, the capture_shots call that retakes exactly those Shots: on its map, these Shots. */
  readonly retakes: readonly { readonly version: string; readonly map: string; readonly shots: readonly StillShotSpec[] }[];
  readonly summary: string;
};

export type BuildStillReviewResult = { readonly roundDir: string; readonly review: StillReview; readonly summary: string };

const BoxSchema = z.tuple([z.number(), z.number(), z.number(), z.number()]);
/** A diagonal or pen-drawn Mark's corners, each a point as its ground's polygon has them. */
const CornersSchema = z.array(z.object({ x: z.number(), y: z.number() })).min(3);
const RecordedMarkSchema = z.object({
  mark: z.number().int(),
  box: BoxSchema,
  corners: CornersSchema.optional(),
  note: z.string(),
  version: z.string().optional(),
  /** The ground the Mark covers, in cells, through its frame's camera on flat ground at the camera target's height. */
  ground: z.object({ polygon: z.array(z.object({ x: z.number(), y: z.number() })), centre: z.object({ x: z.number(), y: z.number() }) }).optional(),
  /** Why it has no ground, when it has none. */
  groundProblem: z.string().optional(),
  /** paint_region's frame for the Mark: its capture's shots.json and Shot number there. */
  frame: z.object({ capture: z.string(), shot: z.number().int(), box: BoxSchema.optional(), corners: CornersSchema.optional() }).optional(),
  /** The frame it was drawn on with that frame's Marks drawn in, relative to the round's folder. */
  marked: z.string().optional(),
});
export type RecordedMark = z.infer<typeof RecordedMarkSchema>;

/** What feedback.json holds for a Shot beyond its verdict, tags and note. */
const SHOT_EXTRA = {
  marks: z.array(RecordedMarkSchema).optional(),
};
type ShotExtra = { readonly marks?: readonly RecordedMark[] | undefined };

/** feedback.json, as recordStillFeedback writes it. */
export type StillFeedback = {
  readonly round: string;
  readonly done: boolean;
  readonly overall: string;
  readonly shots: readonly (Feedback & ShotExtra & { readonly shot: number; readonly label?: string })[];
};

/** A Shot as a Review Round's item: its feedback carried to the next round by its number. */
const SHOTS: RoundKind<typeof SHOT_EXTRA> = {
  review: "Still Review",
  noun: "Shot",
  collection: "shots",
  key: "shot",
  builder: "build_still_review",
  recorder: "record_still_feedback",
  tags: STILL_TAGS,
  oldTags: ["good"],
  missionDir: missionStillsDir,
  feedbackKey: (item) => String(item.number),
  extra: SHOT_EXTRA,
};

const placeKey = (shot: Pick<StillShotSpec, "rect" | "pitch" | "yaw">): string => JSON.stringify([shot.rect, shot.pitch, shot.yaw]);
const named = (shot: { shot: number; label?: string | undefined }): string => (shot.label ? `Shot ${shot.shot} (${shot.label})` : `Shot ${shot.shot}`);

/**
 * A round's frames, by Shot place and then version label: their files, for scoring the next
 * round's against. Nothing when the round has no review.json or no frames.
 */
async function readPreviousFrames(roundDir: string): Promise<Map<string, Map<string, string>>> {
  const file = path.join(roundDir, "review.json");
  const byPlace = new Map<string, Map<string, string>>();
  if (!existsSync(file)) return byPlace;
  const review = JSON.parse(await readFile(file, "utf8")) as { shots?: (StillShotSpec & { frames?: { version: string; frame: string | null }[] })[] };
  for (const shot of review.shots ?? []) {
    const versions = new Map<string, string>();
    for (const entry of shot.frames ?? []) if (entry.frame && existsSync(path.join(roundDir, entry.frame))) versions.set(entry.version, path.join(roundDir, entry.frame));
    byPlace.set(placeKey(shot), versions);
  }
  return byPlace;
}

/** A version's reasons by Shot number, refusing one for a Shot the set doesn't have, or a second for the same Shot. */
function reasonsByShot(version: StillVersion, shots: ReadonlySet<number>): ReadonlyMap<number, string> {
  const reasons = new Map<number, string>();
  for (const { shot, why } of version.reasons ?? []) {
    if (!shots.has(shot)) throw new Error(`${version.label} gives a reason for Shot ${shot}, but the set's Shots are ${[...shots].join(", ")}`);
    if (reasons.has(shot)) throw new Error(`${version.label} gives two reasons for Shot ${shot}: put them in one`);
    if (why.trim()) reasons.set(shot, why.trim());
  }
  return reasons;
}

/** Builds a round's folder, as above. */
export async function buildStillReview(options: BuildStillReviewOptions): Promise<BuildStillReviewResult> {
  const { versions } = options;
  const { roundDir, capture, previous } = await openRound(SHOTS, { ...options, also: options.reference ? [options.reference] : [] }, readShotsRecord);

  // The set's Shots are the first capture's: every other capture's Shots must be among them.
  const first = capture(versions[0]!.captures[0]!);
  const setShots = first.shots.map(({ shot, rect, pitch, yaw, label }) => ({ shot, rect, pitch, yaw, ...(label !== undefined ? { label } : {}) }));
  const byPlace = new Map<string, number>();
  for (const shot of setShots) {
    const twin = byPlace.get(placeKey(shot));
    if (twin !== undefined) throw new Error(`${versions[0]!.captures[0]}'s Shots ${twin} and ${shot.shot} frame the same place, so a retake can't tell them apart: give each Shot its own rect`);
    byPlace.set(placeKey(shot), shot.shot);
  }
  const shotNumbers = new Set(setShots.map((shot) => shot.shot));
  const reasons = new Map(versions.map((version) => [version.label, reasonsByShot(version, shotNumbers)]));
  /** A capture's frames by set Shot: its file, or why it has none. */
  const framesOf = (folder: string): Map<number, { file: string } | { lacks: "missing" | "late" }> => {
    const frames = new Map<number, { file: string } | { lacks: "missing" | "late" }>();
    for (const shot of capture(folder).shots) {
      const setShot = byPlace.get(placeKey(shot));
      if (setShot === undefined) throw new Error(`${folder}'s ${named(shot)} isn't one of the set's Shots (those of ${versions[0]!.captures[0]}): a retake must frame the same places`);
      frames.set(setShot, shot.frame ? { file: path.join(path.resolve(folder), shot.frame) } : { lacks: shot.late ? "late" : "missing" });
    }
    return frames;
  };

  const referenceFolder = path.resolve(options.reference ?? versions[0]!.captures[0]!);
  const reference = new Map([...framesOf(referenceFolder)].flatMap(([shot, entry]) => ("file" in entry ? [[shot, entry.file] as const] : [])));
  const previousFrames = options.previous ? await readPreviousFrames(path.resolve(options.previous)) : new Map<string, Map<string, string>>();

  await rm(path.join(roundDir, "frames"), { recursive: true, force: true });
  await mkdir(path.join(roundDir, "frames"), { recursive: true });

  // Each version's frame for each Shot: the first capture's that the check passes, else its worst lack.
  const shown = (entry: StillFrame): boolean => entry.status === "ok" || entry.status === "unconfirmed";
  const chosen = await fillRound<StillFrame>(
    versions,
    setShots.map((shot) => String(shot.shot)),
    {
      look: async (given, version, wanted) => {
        const folder = path.resolve(given);
        const frames = [...framesOf(folder)].filter(([shot]) => wanted.has(String(shot)));
        const toCheck = frames.flatMap(([shot, entry]) => ("file" in entry ? [{ shot, file: entry.file }] : []));
        const checks = new Map((await checkFrames(reference, toCheck)).map((check) => [check.shot, check]));
        const found = new Map<string, StillFrame>();
        for (const [shot, entry] of frames) {
          const check = checks.get(shot);
          if ("file" in entry && !check) throw new Error(`${folder}'s frame of Shot ${shot} wasn't checked`);
          const status: FrameStatus = check ? check.status : (entry as { lacks: "missing" | "late" }).lacks;
          const scores = check ? { ...(check.own !== undefined ? { own: check.own } : {}), ...(check.match ? { match: check.match } : {}) } : {};
          let frame: string | null = null;
          if (status === "ok" || status === "unconfirmed") {
            frame = `frames/${version.index + 1}-${String(shot).padStart(2, "0")}.jpg`;
            await sharp((entry as { file: string }).file).resize({ width: FRAME_WIDTH, withoutEnlargement: true }).jpeg({ quality: 88 }).toFile(path.join(roundDir, frame));
          }
          found.set(String(shot), { version: version.label, status, frame, capture: folder, ...scores });
        }
        return found;
      },
      shown,
      rank: { wrong: 3, late: 2, missing: 1 },
      absent: (version) => ({ version: version.label, status: "missing", frame: null, capture: path.resolve(version.captures[0]!) }),
    },
  );

  const shots: StillReviewShot[] = [];
  for (const [i, shot] of setShots.entries()) {
    const before = previous?.byKey.get(String(shot.shot));
    const earlier = previousFrames.get(placeKey(shot));
    const frames: StillFrame[] = [];
    for (const entry of chosen[i]!) {
      // A version the previous round didn't have is scored against that round's last.
      const from = earlier && !earlier.has(entry.version) ? [...earlier.keys()].at(-1) : undefined;
      const then = entry.frame ? earlier?.get(from ?? entry.version) : undefined;
      const why = reasons.get(entry.version)?.get(shot.shot);
      frames.push({
        ...entry,
        ...(then ? { change: await frameChange(then, path.join(roundDir, entry.frame!)), ...(from ? { changeFrom: from } : {}) } : {}),
        ...(why ? { why } : {}),
      });
    }
    const changes = frames.flatMap((entry) => (entry.change !== undefined ? [entry.change] : []));
    shots.push({ ...shot, frames, ...(before ? { previous: shotFeedback(before) } : {}), ...(changes.length ? { change: Math.max(...changes) } : {}) });
  }
  const problems: StillProblem[] = [];
  const unconfirmed: StillReview["unconfirmed"][number][] = [];
  for (const { version, item, entry } of lacksByVersion(versions, shots.map((shot) => shot.frames), (entry) => entry.status === "ok")) {
    const shot = shots[item - 1]!;
    const label = shot.label !== undefined ? { label: shot.label } : {};
    if (entry.status === "unconfirmed") unconfirmed.push({ shot: shot.shot, ...label, version });
    else problems.push({ shot: shot.shot, ...label, version, status: entry.status as StillProblem["status"], ...(entry.status === "wrong" && entry.match ? { shows: entry.match.shot } : {}) });
  }
  const retakes = versions.flatMap((version) => {
    const lacking = new Set(problems.filter((problem) => problem.version === version.label).map((problem) => problem.shot));
    if (lacking.size === 0) return [];
    const map = capture(version.captures[0]!).map ?? "";
    return [{ version: version.label, map, shots: setShots.filter((shot) => lacking.has(shot.shot)).map(({ rect, pitch, yaw, label }) => ({ rect, pitch, yaw, ...(label !== undefined ? { label } : {}) })) }];
  });

  const mapName = path.basename(first.map ?? "map", ".SC2Map");
  const mapSize = "blueprintPath" in options.target ? await blueprintMapSize(options.target.blueprintPath) : undefined;
  const summary = summarise({ set: options.set, round: options.round, roundDir, shots, versions, problems, unconfirmed, retakes });
  const review: StillReview = {
    ...("blueprintPath" in options.target ? { mission: path.basename(path.dirname(options.target.blueprintPath)) } : {}),
    map: mapName,
    set: options.set,
    round: options.round,
    ...(options.lighting ? { lighting: options.lighting } : {}),
    ...(mapSize ? { mapSize } : {}),
    versions: versions.map((version) => ({ label: version.label, ...(version.note ? { note: version.note } : {}), captures: version.captures.map((folder) => path.resolve(folder)) })),
    reference: referenceFolder,
    ...(previous ? { previous: { round: previous.round, ...(previous.overall ? { overall: previous.overall } : {}) } } : {}),
    shots,
    problems,
    unconfirmed,
    retakes,
    summary,
  };
  await writeFile(path.join(roundDir, "review.json"), `${JSON.stringify(review, null, 2)}\n`);
  await writeFile(path.join(roundDir, "index.html"), stillReviewPage(pageDataOf(review)));
  return { roundDir, review, summary };
}

/** The previous round's feedback on a Shot as the page shows it: each Mark's box, corners, note and version. */
const shotFeedback = ({ verdict, tags, note, marks }: Feedback & ShotExtra): ShotFeedback => ({
  verdict,
  tags,
  note,
  ...(marks?.length ? { marks: marks.map(({ box, corners, note: said, version }) => ({ box, ...(corners ? { corners } : {}), note: said, ...(version !== undefined ? { version } : {}) })) } : {}),
});

/** A Blueprint's mapSize, if it has one. */
async function blueprintMapSize(blueprintPath: string): Promise<{ width: number; height: number } | undefined> {
  try {
    const raw = JSON.parse(await readFile(blueprintPath, "utf8")) as { mapSize?: { width?: unknown; height?: unknown } };
    const { width, height } = raw.mapSize ?? {};
    return typeof width === "number" && typeof height === "number" ? { width, height } : undefined;
  } catch {
    return undefined;
  }
}

/** What the page carries: the review without this machine's paths, which a published page mustn't show. */
export type StillPageData = Omit<StillReview, "versions" | "reference" | "shots" | "retakes" | "summary" | "mapSize"> & {
  readonly versions: readonly { readonly label: string; readonly note?: string }[];
  readonly shots: readonly (Omit<StillReviewShot, "frames"> & { readonly frames: readonly Omit<StillFrame, "capture">[] })[];
  /** The verdicts each Shot offers. */
  readonly verdicts: readonly string[];
  readonly tags: readonly string[];
  /** The verdict that says no version is better. */
  readonly noChange: string;
  /** A Shot's change since the previous round is shown as one from this share of its cells. */
  readonly changed: number;
};

function pageDataOf(review: StillReview): StillPageData {
  const { versions, reference: _reference, shots, retakes: _retakes, summary: _summary, mapSize: _mapSize, ...rest } = review;
  return {
    ...rest,
    versions: pageVersions(versions),
    shots: shots.map((shot) => ({ ...shot, frames: shot.frames.map(({ capture: _capture, ...entry }) => entry) })),
    verdicts: verdictsOf(versions),
    tags: STILL_TAGS,
    noChange: NO_CHANGE,
    changed: CHANGED,
  };
}

function summarise(review: Pick<StillReview, "set" | "round" | "shots" | "problems" | "unconfirmed" | "retakes"> & { roundDir: string; versions: readonly StillVersion[] }): string {
  const lines = [`Built round ${review.round} of set ${review.set} in ${review.roundDir}: ${review.shots.length} Shot(s), ${review.versions.length} version(s).`];
  const byShot = new Map(review.shots.map((shot) => [shot.shot, shot]));
  const why = (problem: StillProblem): string =>
    problem.status === "wrong" ? `shows ${problem.shows !== undefined ? `${named(byShot.get(problem.shows)!)}'s place` : "another Shot's place"}` : problem.status === "late" ? "was captured late" : "has no frame";
  if (review.problems.length) {
    lines.push("Left off the page:");
    for (const problem of review.problems) lines.push(`- ${problem.version}: ${named(problem)} ${why(problem)}`);
  }
  if (review.unconfirmed.length) lines.push(`Shown with a badge, since nothing in the reference matches them well (a big repaint does that; look before trusting them): ${review.unconfirmed.map((entry) => `${entry.version} ${named(entry)}`).join(", ")}.`);
  for (const retake of review.retakes) {
    const numbers = review.problems.filter((problem) => problem.version === retake.version).map((problem) => problem.shot);
    lines.push(`Retake for ${retake.version}: Shots ${numbers.join(", ")}, with capture_shots on ${retake.map || "its map"} (review.json's retakes has them), then build the round again with the new folder after that version's.`);
  }
  if (!review.problems.length) lines.push("Every frame is on the page.");
  const changed = review.shots.filter((shot) => (shot.change ?? 0) >= CHANGED).sort((a, b) => b.change! - a.change! || a.shot - b.shot);
  if (review.shots.some((shot) => shot.change !== undefined)) {
    lines.push(
      changed.length
        ? `Changed since the previous round, most first (an animated effect, such as sunrays or water, counts too): ${changed.map((shot) => `${named(shot)} ${Math.round(shot.change! * 100)}%`).join(", ")}.`
        : "No Shot changed since the previous round.",
    );
  }
  return lines.join("\n");
}

/** A row the agent read from the page's db: its document path and body. */
export type StillDbRow = DbRow;

const MarksRowSchema = z.object({ marks: z.array(z.object({ box: BoxSchema, corners: CornersSchema.optional(), note: z.string().default(""), version: z.string().optional() }).passthrough()).default([]) }).passthrough();

/** Whether a box is [left, top, right, bottom] inside the frame, with right past left and bottom below top. */
const goodBox = ([left, top, right, bottom]: MarkBox): boolean => right > left && bottom > top && [left, top, right, bottom].every((value) => value >= 0 && value <= 1);

/** The box round a Mark's corners. */
const boxRound = (corners: readonly Point[]): MarkBox => {
  const [xs, ys] = [corners.map(({ x }) => x), corners.map(({ y }) => y)];
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
};

/** The middle of a shape by its area, which for a rectangle is where its diagonals meet. */
const centroid = (corners: readonly Point[]): Point => {
  let [area, x, y] = [0, 0, 0];
  corners.forEach((a, i) => {
    const b = corners[(i + 1) % corners.length]!;
    const cross = a.x * b.y - b.x * a.y;
    area += cross;
    x += (a.x + b.x) * cross;
    y += (a.y + b.y) * cross;
  });
  return { x: x / (3 * area), y: y / (3 * area) };
};

/**
 * Writes the author's feedback for a round, from the page's db rows: shots/<n> { verdict, tags,
 * note, marks }, review/overall { note } and review/status { done }. A Shot with no row has no
 * feedback. Each Mark is recorded with the ground it covers, paint_region's frame for it and marked, a
 * copy in marks/ of the frame it was drawn on, with that frame's Marks drawn in.
 */
export async function recordStillFeedback(roundDir: string, rows: readonly StillDbRow[]): Promise<StillFeedback & { readonly files: readonly string[] }> {
  const feedback = await recordRound<StillReview, ShotExtra>(roundDir, rows, SHOTS, {
    items: (review) => review.shots.map(({ shot, label }) => ({ number: shot, ...(label !== undefined ? { label } : {}) })),
    extra: async (data, item, review, row) => {
      const parsed = MarksRowSchema.safeParse(data);
      if (!parsed.success) throw new Error(`Row ${row} isn't a Shot's feedback: ${parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ")}`);
      const marks: ShotMark[] = parsed.data.marks.map(({ box, corners, note: said, version }) => ({ box: corners ? boxRound(corners) : box, ...(corners ? { corners } : {}), note: said, ...(version !== undefined ? { version } : {}) }));
      marks.forEach((mark, i) => {
        if (mark.corners && !goodCorners(mark.corners)) throw new Error(`Row ${row}: mark ${i + 1}'s corners ${mark.corners.map(({ x, y }) => `(${x}, ${y})`).join(", ")} aren't a shape's corners in order round it, each as fractions of the frame (0..1), with sides that don't cross`);
        if (!goodBox(mark.box)) throw new Error(`Row ${row}: mark ${i + 1}'s box [${mark.box.join(", ")}] isn't [left, top, right, bottom] fractions of the frame (0..1), with right past left and bottom below top`);
        if (mark.version !== undefined && !review.versions.some((version) => version.label === mark.version)) throw new Error(`Row ${row}: mark ${i + 1} was drawn on version ${mark.version}, which round ${review.round} doesn't have`);
      });
      if (!marks.length) return {};
      return { marks: await recordMarks(roundDir, review, review.shots.find((shot) => shot.shot === item.number)!, marks) };
    },
    parts: (entry) => (entry.marks?.length ? [`${entry.marks.length} Mark(s)`] : []),
    lines: (entry) =>
      (entry.marks ?? []).map((mark) => {
        const said = mark.note ? `"${mark.note}"` : "no note";
        const on = mark.version ? ` (drawn on ${mark.version})` : "";
        const place = mark.corners ? `corners: [${mark.corners.map(({ x, y }) => `{ x: ${x}, y: ${y} }`).join(", ")}]` : `box: [${mark.box.join(", ")}]`;
        const where = mark.ground
          ? `around cell (${mark.ground.centre.x}, ${mark.ground.centre.y}), outline ${mark.ground.polygon.map(({ x, y }) => `(${x}, ${y})`).join(", ")}; paint_region frame { capture: "${mark.frame!.capture}", shot: ${mark.frame!.shot}, ${place} }`
          : `${place.replace(":", "")} on the frame; no ground: ${mark.groundProblem}`;
        const marked = mark.marked ? `; marked frame ${mark.marked}` : "";
        return `  - Mark ${mark.mark}${on}: ${said}${/[.!?]$/.test(mark.note) ? "" : "."} ${where}${marked}`;
      }),
    // A Marked frame from an earlier recording that has no Marks now goes.
    written: async ({ items }) => {
      const keep = new Set(items.flatMap((shot) => (shot.marks ?? []).flatMap((mark) => (mark.marked ? [path.basename(mark.marked)] : []))));
      const marksDir = path.join(roundDir, "marks");
      if (existsSync(marksDir)) for (const file of await readdir(marksDir)) if (!keep.has(file)) await rm(path.join(marksDir, file), { force: true });
    },
  });
  return { ...asStillFeedback(feedback), files: feedback.files };
}

const asStillFeedback = (feedback: RoundFeedback<ShotExtra>): StillFeedback => ({
  round: feedback.round,
  done: feedback.done,
  overall: feedback.overall,
  shots: feedback.items.map(({ number, ...rest }) => ({ shot: number, ...rest })),
});

/**
 * A Shot's Marks, recorded: each one's ground through the camera of the frame it was drawn on (the
 * version it names, or the first version with a frame of the Shot; every version frames the Shot
 * through the same camera), and that frame with the Marks on it drawn in: only those, since a note on
 * one version says nothing of the others.
 */
async function recordMarks(roundDir: string, review: StillReview, shot: StillReviewShot, marks: readonly ShotMark[]): Promise<RecordedMark[]> {
  const framed = shot.frames.filter((entry) => entry.frame);
  const frameFor = (version: string | undefined) => framed.find((entry) => entry.version === version) ?? framed[0];
  type Camera = { file: string; captured: Pick<CapturedShot, "shot" | "label" | "camera"> };
  const cameras = new Map<string, Camera | string>();
  const cameraOf = async (entry: StillFrame): Promise<Camera | string> => {
    const known = cameras.get(entry.capture);
    if (known) return known;
    const file = path.join(entry.capture, "shots.json");
    let found: Camera | string;
    if (!existsSync(file)) found = `its capture's shots.json (${file}) is gone`;
    else {
      try {
        const captured = (await readShotsRecord(entry.capture)).shots.find((candidate) => placeKey(candidate) === placeKey(shot));
        found = !captured ? `${file} has no Shot framing ${named(shot)}'s place` : !captured.camera ? `${file}'s Shot ${captured.shot} has no camera` : { file, captured: { shot: captured.shot, ...(captured.label !== undefined ? { label: captured.label } : {}), camera: captured.camera } };
      } catch (error) {
        found = (error as Error).message;
      }
    }
    cameras.set(entry.capture, found);
    return found;
  };
  const clip = review.mapSize ?? { width: Number.POSITIVE_INFINITY, height: Number.POSITIVE_INFINITY };
  const round = (value: number) => Math.round(value * 10) / 10;
  const recorded: RecordedMark[] = [];
  for (const [i, mark] of marks.entries()) {
    const fraction = (value: number) => Math.round(value * 10000) / 10000;
    const box = mark.box.map(fraction) as unknown as [number, number, number, number];
    const corners = mark.corners?.map(({ x, y }) => ({ x: fraction(x), y: fraction(y) }));
    const place = corners ? { corners } : { box };
    const base = { mark: i + 1, box, ...(corners ? { corners } : {}), note: mark.note, ...(mark.version !== undefined ? { version: mark.version } : {}) };
    const entry = frameFor(mark.version);
    const camera = entry ? await cameraOf(entry) : `no version has a frame of ${named(shot)}`;
    if (typeof camera === "string") {
      recorded.push({ ...base, groundProblem: camera });
      continue;
    }
    try {
      const outline = frameOutline(camera.captured, place, clip);
      if ("zone" in outline) throw new Error("a place on a frame gave a Zone");
      const middle = corners ? centroid(corners) : { x: (box[0] + box[2]) / 2, y: (box[1] + box[3]) / 2 };
      // A bent shape's middle can fall outside it: then the point of its ground farthest from its outline.
      const centre = corners && !containsPoint(corners, middle) ? zonePoint(outline.polygon) : frameToGround(camera.captured.camera, middle.x, middle.y);
      recorded.push({
        ...base,
        ground: { polygon: outline.polygon.map(({ x, y }: Point) => ({ x, y })), centre: { x: round(centre.x), y: round(centre.y) } },
        frame: { capture: camera.file, shot: camera.captured.shot, ...place },
      });
    } catch (error) {
      recorded.push({ ...base, groundProblem: (error as Error).message });
    }
  }
  const markedFrame = (mark: RecordedMark) => {
    const frame = frameFor(mark.version)?.frame;
    return frame ? `marks/${path.basename(frame)}` : undefined;
  };
  for (const entry of framed) {
    const marked = `marks/${path.basename(entry.frame!)}`;
    const on = recorded.filter((mark) => markedFrame(mark) === marked);
    if (!on.length) continue;
    await mkdir(path.join(roundDir, "marks"), { recursive: true });
    await drawMarks(path.join(roundDir, entry.frame!), on, path.join(roundDir, marked));
  }
  return recorded.map((mark) => {
    const marked = markedFrame(mark);
    return marked ? { ...mark, marked } : mark;
  });
}

/** A copy of a frame with its Marks drawn in, each a numbered outline: the number in a straight one's top-left corner, or under the top corner of a diagonal or pen-drawn one. */
async function drawMarks(frameFile: string, marks: readonly RecordedMark[], out: string): Promise<void> {
  const { width = 1600, height = 900 } = await sharp(frameFile).metadata();
  const stroke = Math.max(2, Math.round(width / 400));
  const size = Math.max(14, Math.round(width / 45));
  const shapes = marks.map(({ mark, box: [left, top, right, bottom], corners }) => {
    const outline = corners ?? [{ x: left, y: top }, { x: right, y: top }, { x: right, y: bottom }, { x: left, y: bottom }];
    const points = outline.map((corner) => `${corner.x * width},${corner.y * height}`).join(" ");
    const apex = outline.reduce((highest, corner) => (corner.y < highest.y ? corner : highest));
    // Kept on the frame, where the top corner is near its side.
    const x = corners ? Math.min(width - size * 1.4, Math.max(0, apex.x * width - size * 0.7)) : left * width;
    const y = top * height;
    const label = `<rect x="${x}" y="${y}" width="${size * 1.4}" height="${size * 1.3}" fill="#ffd400"/><text x="${x + size * 0.7}" y="${y + size}" font-family="sans-serif" font-weight="700" font-size="${size}" text-anchor="middle" fill="#111">${mark}</text>`;
    return `<polygon points="${points}" fill="none" stroke="#111" stroke-width="${stroke * 2.5}"/><polygon points="${points}" fill="none" stroke="#ffd400" stroke-width="${stroke}"/>${label}`;
  });
  const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${shapes.join("")}</svg>`);
  await sharp(frameFile).composite([{ input: svg }]).jpeg({ quality: 88 }).toFile(out);
}
