// The Clip Review builder (#222): one round of a set's review, made from capture_clips folders
// (clips.ts). Each version (a change to the map, in order) is one or more capture folders of a test
// map's Clip Run; a later folder fills the clips the earlier ones lack (no mark seen, a failed cut),
// and clips are matched by label, across a version's folders and across versions, since a Clip Run
// numbers its clips by their place in the spec. The round's folder,
// missions/<id>/output/clips/<set>/<round>/ for a Mission (or <folder>/<set>/<round>/), gets:
//
// - review.json: every clip's videos by version, with their status, the gaps and the summary;
// - clips/: the web copies and their posters, as <version's number>-<clip>.mp4 and .jpg;
// - index.html: the page (clip-review-page.ts), published as an artifact with clips/ beside it.
//
// The author's choices on the page are kept in the artifact's db; recordClipFeedback writes the rows
// an agent read from it as feedback.json and feedback.md, which the next round shows under each
// clip, matched by label.

import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { z } from "zod";

import { clipReviewPage } from "./clip-review-page.js";
import { checkCaptureName } from "./capture-tour-run.js";

/** The verdict that says no version is better than the first, with several versions. */
export const NO_CHANGE = "no-change";
/** The verdicts on a clip with one version. */
export const CLIP_VERDICTS = ["good", "needs-work"] as const;
/** The quick tags the page offers. */
export const CLIP_TAGS = ["no-sound", "wrong-sound", "marker-mismatch", "hit-after-dodge", "too-fast", "too-slow", "hard-to-read"] as const;

/**
 * A version's video of a clip: ok (on the page), missing (the run's mark for it wasn't seen),
 * failed (its cut failed) or absent (none of the version's captures has a clip of that label).
 */
export type ClipStatus = "ok" | "missing" | "failed" | "absent";

export type ClipVersion = {
  readonly label: string;
  readonly note?: string;
  /** capture_clips folders: the first a whole run, the rest filling the clips it lacks. */
  readonly captures: readonly string[];
};

export type BuildClipReviewOptions = {
  /** A Mission (its round goes in its output/clips/), or a folder of sets for any test map. */
  readonly target: { readonly blueprintPath: string } | { readonly folder: string };
  readonly set: string;
  readonly round: string;
  readonly versions: readonly ClipVersion[];
  /** The previous round's folder, whose feedback the page shows under each clip. */
  readonly previous?: string;
};

export type ClipVideo = {
  readonly version: string;
  readonly status: ClipStatus;
  /** The web copy and its poster, relative to the round's folder, or null when there is none. */
  readonly video: string | null;
  readonly poster: string | null;
  /** The video carries the game's sound, so the page plays it unmuted. */
  readonly audio?: true;
  /** The capture folder it came from, or the version's first when none has it. */
  readonly capture: string;
  /** Why a failed cut failed. */
  readonly why?: string;
};

export type ClipFeedbackEntry = { readonly verdict: string; readonly tags: readonly string[]; readonly note: string };

export type ClipReviewClip = {
  /** Its number on the page, from 1: the db's clips/<n>. */
  readonly clip: number;
  readonly label: string;
  readonly description: string;
  readonly seconds: number;
  readonly versions: readonly ClipVideo[];
  /** The previous round's feedback on the clip of its label. */
  readonly previous?: ClipFeedbackEntry;
};

export type ClipGap = { readonly clip: number; readonly label: string; readonly version: string; readonly status: Exclude<ClipStatus, "ok">; readonly why?: string };

export type ClipReview = {
  readonly mission?: string;
  /** The test map's title, from its spec. */
  readonly title: string;
  /** The test map's name. */
  readonly map: string;
  readonly set: string;
  readonly round: string;
  readonly versions: readonly { readonly label: string; readonly note?: string; readonly lighting?: string; readonly captures: readonly string[] }[];
  readonly previous?: { readonly round: string; readonly overall?: string };
  readonly clips: readonly ClipReviewClip[];
  /** The videos the page lacks, by version and clip. */
  readonly gaps: readonly ClipGap[];
  readonly summary: string;
};

export type BuildClipReviewResult = { readonly roundDir: string; readonly review: ClipReview; readonly summary: string };

const CapturedClipSchema = z
  .object({
    mark: z.number().int(),
    label: z.string(),
    description: z.string().default(""),
    seconds: z.number(),
    files: z.object({ master: z.string(), web: z.string(), poster: z.string() }).optional(),
    missing: z.literal(true).optional(),
    failedCut: z.string().optional(),
  })
  .passthrough();
const CapturedSchema = z
  .object({ title: z.string().default(""), map: z.string().default(""), lighting: z.string().optional(), clips: z.array(CapturedClipSchema) })
  .passthrough();
type Captured = z.infer<typeof CapturedSchema>;
type CapturedClip = z.infer<typeof CapturedClipSchema>;

const FeedbackSchema = z.object({
  round: z.string(),
  done: z.boolean(),
  overall: z.string(),
  clips: z.array(z.object({ clip: z.number().int(), label: z.string(), verdict: z.string(), tags: z.array(z.string()), note: z.string() })),
});
export type ClipFeedback = z.infer<typeof FeedbackSchema>;

/** The folder a Mission's Clip Review sets go in. */
export const missionClipsDir = (blueprintPath: string): string => path.join(path.dirname(blueprintPath), "output", "clips");
const clipsDirOf = (target: BuildClipReviewOptions["target"]): string => ("blueprintPath" in target ? missionClipsDir(target.blueprintPath) : path.resolve(target.folder));

const named = (clip: { clip: number; label: string }): string => `clip ${clip.clip} (${clip.label})`;
const issues = (error: z.ZodError): string => error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ");

async function readCapture(folder: string): Promise<Captured> {
  const file = path.join(folder, "clips.json");
  if (!existsSync(file)) throw new Error(`${folder} has no clips.json: give a capture_clips folder`);
  const parsed = CapturedSchema.safeParse(JSON.parse(await readFile(file, "utf8")));
  if (!parsed.success) throw new Error(`${file} isn't a capture_clips record: ${issues(parsed.error)}`);
  const labels = new Set<string>();
  for (const clip of parsed.data.clips) {
    if (labels.has(clip.label)) throw new Error(`${file} has two clips labelled ${clip.label}, so they can't be matched across versions: give each clip its own label in the test map's spec`);
    labels.add(clip.label);
  }
  return parsed.data;
}

async function readFeedback(roundDir: string): Promise<ClipFeedback> {
  const file = path.join(roundDir, "feedback.json");
  if (!existsSync(file)) throw new Error(`${roundDir} has no feedback.json: record that round's feedback (record_clip_feedback) first`);
  return FeedbackSchema.parse(JSON.parse(await readFile(file, "utf8")));
}

/** The verdicts a round's page offers: good or needs work with one version, else the best version or no change. */
const verdictsOf = (versions: readonly { label: string }[]): string[] => (versions.length === 1 ? [...CLIP_VERDICTS] : [...versions.map((version) => version.label), NO_CHANGE]);

/** Builds a round's folder, as above. */
export async function buildClipReview(options: BuildClipReviewOptions): Promise<BuildClipReviewResult> {
  checkCaptureName(options.set);
  checkCaptureName(options.round);
  const { versions } = options;
  if (versions.length === 0) throw new Error("A round needs at least one version");
  const labels = new Set<string>();
  for (const version of versions) {
    if (!version.label.trim()) throw new Error("Each version needs a label");
    if (version.label === NO_CHANGE || (CLIP_VERDICTS as readonly string[]).includes(version.label)) throw new Error(`${version.label} is one of the page's verdicts, so it can't be a version's label`);
    if (labels.has(version.label)) throw new Error(`Two versions are labelled ${version.label}: each needs its own`);
    labels.add(version.label);
    if (version.captures.length === 0) throw new Error(`Version ${version.label} has no capture folders`);
  }
  const roundDir = path.join(clipsDirOf(options.target), options.set, options.round);
  if (existsSync(path.join(roundDir, "feedback.json"))) throw new Error(`${roundDir} already has the author's feedback: build the next round in a new folder`);

  const captures = new Map<string, Captured>();
  for (const folder of versions.flatMap((version) => version.captures)) {
    const resolved = path.resolve(folder);
    if (!captures.has(resolved)) captures.set(resolved, await readCapture(resolved));
  }
  const capture = (folder: string): Captured => captures.get(path.resolve(folder))!;

  // The clips: the first version's first capture's in its order, then each label new to a later capture.
  const order: CapturedClip[] = [];
  for (const folder of versions.flatMap((version) => version.captures)) {
    for (const clip of capture(folder).clips) if (!order.some((known) => known.label === clip.label)) order.push(clip);
  }

  const previous = options.previous ? await readFeedback(path.resolve(options.previous)) : undefined;
  const previousByLabel = new Map(previous?.clips.map(({ label, verdict, tags, note }) => [label, { verdict, tags, note }]));

  await rm(path.join(roundDir, "clips"), { recursive: true, force: true });
  await mkdir(path.join(roundDir, "clips"), { recursive: true });

  /** Which lack a version's clip shows when its captures lack it in different ways: the worst. */
  const RANK: Record<ClipGap["status"], number> = { failed: 3, missing: 2, absent: 1 };
  const clips: ClipReviewClip[] = [];
  for (const [c, listed] of order.entries()) {
    const number = c + 1;
    const videos: ClipVideo[] = [];
    // The latest wording of a clip's description and length, from the last version that has it.
    let described = listed;
    for (const [v, version] of versions.entries()) {
      let found: ClipVideo | undefined;
      for (const folder of version.captures) {
        const resolved = path.resolve(folder);
        const clip = capture(folder).clips.find((candidate) => candidate.label === listed.label);
        if (!clip) continue;
        described = clip;
        const web = clip.files ? path.join(resolved, clip.files.web) : undefined;
        if (clip.files && web && existsSync(web)) {
          const base = `clips/${v + 1}-${String(number).padStart(2, "0")}`;
          await copyFile(web, path.join(roundDir, `${base}.mp4`));
          const poster = path.join(resolved, clip.files.poster);
          const hasPoster = existsSync(poster);
          if (hasPoster) await copyFile(poster, path.join(roundDir, `${base}.jpg`));
          found = { version: version.label, status: "ok", video: `${base}.mp4`, poster: hasPoster ? `${base}.jpg` : null, ...(clip.audio ? { audio: true as const } : {}), capture: resolved };
          break;
        }
        const lack: ClipVideo = clip.failedCut !== undefined || clip.files
          ? { version: version.label, status: "failed", video: null, poster: null, capture: resolved, why: clip.failedCut ?? `its web copy ${web} is gone` }
          : { version: version.label, status: "missing", video: null, poster: null, capture: resolved };
        if (!found || RANK[lack.status as ClipGap["status"]] > RANK[found.status as ClipGap["status"]]) found = lack;
      }
      videos.push(found ?? { version: version.label, status: "absent", video: null, poster: null, capture: path.resolve(version.captures[0]!) });
    }
    const before = previousByLabel.get(listed.label);
    clips.push({ clip: number, label: listed.label, description: described.description, seconds: described.seconds, versions: videos, ...(before ? { previous: before } : {}) });
  }

  const gaps: ClipGap[] = [];
  for (const version of versions) {
    for (const clip of clips) {
      const entry = clip.versions.find((candidate) => candidate.version === version.label)!;
      if (entry.status !== "ok") gaps.push({ clip: clip.clip, label: clip.label, version: version.label, status: entry.status, ...(entry.why !== undefined ? { why: entry.why } : {}) });
    }
  }

  const last = capture(versions.at(-1)!.captures[0]!);
  const map = path.basename(last.map || "map", ".SC2Map").replace(/-clips$/, "");
  const summary = summarise({ set: options.set, round: options.round, roundDir, clips, versions, gaps });
  const review: ClipReview = {
    ...("blueprintPath" in options.target ? { mission: path.basename(path.dirname(options.target.blueprintPath)) } : {}),
    title: last.title || map,
    map,
    set: options.set,
    round: options.round,
    versions: versions.map((version) => {
      const lighting = capture(version.captures[0]!).lighting;
      return { label: version.label, ...(version.note ? { note: version.note } : {}), ...(lighting ? { lighting } : {}), captures: version.captures.map((folder) => path.resolve(folder)) };
    }),
    ...(previous ? { previous: { round: previous.round, ...(previous.overall ? { overall: previous.overall } : {}) } } : {}),
    clips,
    gaps,
    summary,
  };
  await writeFile(path.join(roundDir, "review.json"), `${JSON.stringify(review, null, 2)}\n`);
  await writeFile(path.join(roundDir, "index.html"), clipReviewPage(pageDataOf(review)));
  return { roundDir, review, summary };
}

/** What the page carries: the review without this machine's paths, which a published page mustn't show. */
export type ClipPageData = Omit<ClipReview, "versions" | "clips" | "summary"> & {
  readonly versions: readonly { readonly label: string; readonly note?: string; readonly lighting?: string }[];
  readonly clips: readonly (Omit<ClipReviewClip, "versions"> & { readonly versions: readonly Omit<ClipVideo, "capture">[] })[];
  readonly gaps: readonly ClipGap[];
  /** The verdicts each card offers. */
  readonly verdicts: readonly string[];
  readonly tags: readonly string[];
  readonly noChange: string;
};

function pageDataOf(review: ClipReview): ClipPageData {
  const { versions, clips, summary: _summary, gaps, ...rest } = review;
  // A failed cut's reason can name a path on this machine, so the page says only that it failed.
  return {
    ...rest,
    versions: versions.map(({ captures: _captures, ...version }) => version),
    clips: clips.map((clip) => ({ ...clip, versions: clip.versions.map(({ capture: _capture, why: _why, ...entry }) => entry) })),
    gaps: gaps.map(({ why: _why, ...gap }) => gap),
    verdicts: verdictsOf(versions),
    tags: CLIP_TAGS,
    noChange: NO_CHANGE,
  };
}

const WHY: Record<ClipGap["status"], string> = {
  missing: "has no video: the run's mark for it wasn't seen",
  failed: "its cut failed",
  absent: "isn't in its captures",
};

function summarise(review: Pick<ClipReview, "set" | "round" | "clips" | "gaps"> & { roundDir: string; versions: readonly ClipVersion[] }): string {
  const lines = [`Built round ${review.round} of set ${review.set} in ${review.roundDir}: ${review.clips.length} clip(s), ${review.versions.length} version(s).`];
  if (review.gaps.length) {
    lines.push("Shown as gaps on the page:");
    for (const gap of review.gaps) lines.push(`- ${gap.version}: ${named(gap)}: ${WHY[gap.status]}${gap.why ? ` (${gap.why})` : ""}`);
    lines.push("To fill a version's gaps, film its test map again with capture_clips and build the round again with the new folder after that version's.");
  } else lines.push("Every version has a video of every clip.");
  return lines.join("\n");
}

/** A row the agent read from the page's db: its document path and body. */
export type ClipDbRow = { readonly path: string; readonly data: Record<string, unknown> };

const ClipRowSchema = z.object({ verdict: z.string().default(""), tags: z.array(z.string()).default([]), note: z.string().default("") }).passthrough();

/**
 * Writes the author's feedback for a round, from the page's db rows: clips/<n> { verdict, tags,
 * note }, review/overall { note } and review/status { done }. A clip with no row has no feedback.
 */
export async function recordClipFeedback(roundDir: string, rows: readonly ClipDbRow[]): Promise<ClipFeedback & { readonly files: readonly string[] }> {
  const reviewFile = path.join(roundDir, "review.json");
  if (!existsSync(reviewFile)) throw new Error(`${roundDir} has no review.json: give a round's folder from build_clip_review`);
  const review = JSON.parse(await readFile(reviewFile, "utf8")) as ClipReview;
  const byNumber = new Map(review.clips.map((clip) => [clip.clip, clip]));
  const verdicts = verdictsOf(review.versions);
  let overall = "";
  let done = false;
  const clips = new Map<number, ClipFeedback["clips"][number]>();
  for (const row of rows) {
    const clipPath = /^clips\/(\d+)$/.exec(row.path);
    if (clipPath) {
      const number = Number(clipPath[1]);
      const clip = byNumber.get(number);
      if (!clip) throw new Error(`Row ${row.path}: round ${review.round} has no clip ${number}`);
      const parsed = ClipRowSchema.safeParse(row.data);
      if (!parsed.success) throw new Error(`Row ${row.path} isn't a clip's feedback: ${issues(parsed.error)}`);
      const { verdict, tags, note } = parsed.data;
      if (verdict && !verdicts.includes(verdict)) throw new Error(`Row ${row.path}: verdict is ${verdict}, not one of ${verdicts.join(", ")}`);
      const unknown = tags.filter((tag) => !(CLIP_TAGS as readonly string[]).includes(tag));
      if (unknown.length) throw new Error(`Row ${row.path}: tags ${unknown.join(", ")} aren't the page's (${CLIP_TAGS.join(", ")})`);
      clips.set(number, { clip: number, label: clip.label, verdict, tags, note });
    } else if (row.path === "review/overall") {
      overall = typeof row.data.note === "string" ? row.data.note : "";
    } else if (row.path === "review/status") {
      done = row.data.done === true;
    } else {
      throw new Error(`Row ${row.path} isn't one of the page's: clips/<n>, review/overall or review/status`);
    }
  }
  const feedback: ClipFeedback = { round: review.round, done, overall, clips: [...clips.values()].sort((a, b) => a.clip - b.clip) };
  const json = path.join(roundDir, "feedback.json");
  const markdown = path.join(roundDir, "feedback.md");
  await writeFile(json, `${JSON.stringify(feedback, null, 2)}\n`);
  await writeFile(markdown, feedbackMarkdown(review, feedback));
  return { ...feedback, files: [json, markdown] };
}

const verdictText = (verdict: string): string => (verdict === NO_CHANGE ? "no change" : verdict === "needs-work" ? "needs work" : verdict);

function feedbackMarkdown(review: ClipReview, feedback: ClipFeedback): string {
  const lines = [`# Clip Review: ${review.map}, set ${review.set}, round ${review.round}`, "", feedback.done ? "The author marked the round done." : "The author hasn't marked the round done.", ""];
  lines.push(`Versions: ${review.versions.map((version) => (version.note ? `${version.label} (${version.note})` : version.label)).join("; ")}.`, "");
  if (feedback.overall) lines.push("## Overall", "", feedback.overall, "");
  lines.push("## Clips", "");
  for (const clip of review.clips) {
    const entry = feedback.clips.find((candidate) => candidate.clip === clip.clip);
    const name = `Clip ${clip.clip} (${clip.label})`;
    if (!entry) {
      lines.push(`- ${name}: no feedback`);
      continue;
    }
    const best = review.versions.length > 1 && entry.verdict ? `best: ${verdictText(entry.verdict)}` : verdictText(entry.verdict);
    const parts = [entry.verdict ? best : "", entry.tags.length ? `tags: ${entry.tags.join(", ")}` : "", entry.note ? `note: ${entry.note}` : ""].filter(Boolean);
    lines.push(`- ${name}: ${parts.join("; ") || "no feedback"}`);
  }
  return `${lines.join("\n")}\n`;
}
