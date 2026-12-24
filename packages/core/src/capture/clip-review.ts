// The Clip Review builder (#222): one round of a set's review, made from capture_clips folders
// (clips.ts). Each version (a change to the map, in order) is one or more capture folders of a test
// map's Clip Run; a later folder fills the clips the earlier ones lack (no mark seen, a failed cut),
// and clips are matched by label, across a version's folders and across versions, since a Clip Run
// numbers its clips by their place in the spec. The clips expected to change come first; the rest,
// which a later version's capture may have skipped, go below them. The round's folder,
// missions/<id>/output/clips/<set>/<round>/ for a Mission (or <folder>/<set>/<round>/), gets:
//
// - review.json: every clip's videos by version, with their status, the gaps and the summary;
// - clips/: the web copies and their posters, as <version's number>-<clip>.mp4 and .jpg;
// - index.html: the page (clip-review-page.ts), published as an artifact with clips/ beside it.
//
// The author's choices on the page are kept in the artifact's db; recordClipFeedback writes the rows
// an agent read from it as feedback.json and feedback.md, which the next round shows under each
// clip, matched by label. What it shares with a Still Review is review-round.ts's: a clip is its
// item kind.

import { existsSync } from "node:fs";
import { copyFile, mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { clipReviewPage } from "./clip-review-page.js";
import { type ReadClip, type ReadClipCapture, readClipCapture } from "./clips.js";
import {
  type DbRow,
  type Feedback,
  fillRound,
  lacksByVersion,
  NO_CHANGE,
  ONE_VERSION_VERDICTS,
  openRound,
  pageVersions,
  recordRound,
  type ReviewTarget,
  type RoundFeedback,
  type RoundKind,
  type RoundVersion,
  verdictsOf,
} from "./review-round.js";

export { NO_CHANGE };
/** The verdicts on a clip with one version. */
export const CLIP_VERDICTS = ONE_VERSION_VERDICTS;
/** The quick tags the page offers. */
export const CLIP_TAGS = ["no-sound", "wrong-sound", "marker-mismatch", "hit-after-dodge", "too-fast", "too-slow", "hard-to-read"] as const;

/**
 * A version's video of a clip: ok (on the page), missing (the run's mark for it wasn't seen),
 * failed (its cut failed), absent (none of the version's captures has a clip of that label) or
 * skipped (left out of the version's captures on purpose, as not expected to change: not a gap).
 */
export type ClipStatus = "ok" | "missing" | "failed" | "absent" | "skipped";

export type ClipVersion = RoundVersion;

export type BuildClipReviewOptions = {
  /** A Mission (its round goes in its output/clips/), or a folder of sets for any test map. */
  readonly target: ReviewTarget;
  readonly set: string;
  readonly round: string;
  readonly versions: readonly ClipVersion[];
  /** The previous round's folder, whose feedback the page shows under each clip. */
  readonly previous?: string;
  /**
   * The labels of the clips expected to change, which come first on the page. Left out, they are
   * the clips the later versions filmed, when one of those skipped any.
   */
  readonly changed?: readonly string[];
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

export type ClipFeedbackEntry = Feedback;

export type ClipReviewClip = {
  /** Its number on the page, from 1: the db's clips/<n>. */
  readonly clip: number;
  readonly label: string;
  readonly description: string;
  readonly seconds: number;
  readonly versions: readonly ClipVideo[];
  /** Not expected to change, in a round that says which are: on the page, below those, collapsed. */
  readonly notExpected?: true;
  /** The previous round's feedback on the clip of its label. */
  readonly previous?: ClipFeedbackEntry;
};

export type ClipGap = { readonly clip: number; readonly label: string; readonly version: string; readonly status: Exclude<ClipStatus, "ok" | "skipped">; readonly why?: string };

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

/** feedback.json, as recordClipFeedback writes it. */
export type ClipFeedback = { readonly round: string; readonly done: boolean; readonly overall: string; readonly clips: readonly (Feedback & { readonly clip: number; readonly label: string })[] };

/** The folder a Mission's Clip Review sets go in. */
export const missionClipsDir = (blueprintPath: string): string => path.join(path.dirname(blueprintPath), "output", "clips");

/** A clip as a Review Round's item: matched by label, its feedback carried to the next round by label. */
const CLIPS: RoundKind = {
  review: "Clip Review",
  noun: "clip",
  collection: "clips",
  key: "clip",
  builder: "build_clip_review",
  recorder: "record_clip_feedback",
  tags: CLIP_TAGS,
  missionDir: missionClipsDir,
  feedbackKey: (item) => item.label ?? String(item.number),
};

const named = (clip: { clip: number; label: string }): string => `clip ${clip.clip} (${clip.label})`;

async function readCapture(folder: string): Promise<ReadClipCapture> {
  const capture = await readClipCapture(folder);
  const labels = new Set<string>();
  for (const clip of capture.clips) {
    if (labels.has(clip.label)) throw new Error(`${path.join(folder, "clips.json")} has two clips labelled ${clip.label}, so they can't be matched across versions: give each clip its own label in the test map's spec`);
    labels.add(clip.label);
  }
  return capture;
}

/** Which lack a version's clip shows when its captures lack it in different ways: the worst. */
const RANK: Record<Exclude<ClipStatus, "ok">, number> = { failed: 3, missing: 2, absent: 1, skipped: 0 };

/**
 * The labels of the clips expected to change, as given, or as the later versions' captures show by
 * skipping the rest; undefined when nothing says. Throws on a label no capture has, and on one that
 * every later version skipped, which has nothing new to judge.
 */
function expectedToChange(options: BuildClipReviewOptions, known: readonly string[], capture: (folder: string) => ReadClipCapture): ReadonlySet<string> | undefined {
  const { versions, changed } = options;
  const later = (versions.length > 1 ? versions.slice(1) : versions).flatMap((version) => version.captures.map(capture));
  const filmed = new Set(later.flatMap(({ clips }) => clips.map((clip) => clip.label)));
  const skipped = new Set(later.flatMap((each) => each.skipped));
  if (changed === undefined) return skipped.size > 0 ? filmed : undefined;
  const unknown = changed.filter((label) => !known.includes(label) && !skipped.has(label));
  if (unknown.length > 0) throw new Error(`changed names ${unknown.join(", ")}, which no capture has: the clips are ${known.join(", ")}`);
  const unfilmed = changed.filter((label) => skipped.has(label) && !filmed.has(label));
  if (unfilmed.length > 0) throw new Error(`changed names ${unfilmed.join(", ")}, which the new captures skipped: build the test map with film naming them, and film it again`);
  return new Set(changed);
}

/** Builds a round's folder, as above. */
export async function buildClipReview(options: BuildClipReviewOptions): Promise<BuildClipReviewResult> {
  const { versions } = options;
  const { roundDir, capture, previous } = await openRound(CLIPS, options, readCapture);

  // The clips: the first version's first capture's in its order, then each label new to a later capture.
  const listed: ReadClip[] = [];
  for (const folder of versions.flatMap((version) => version.captures)) {
    for (const clip of capture(folder).clips) if (!listed.some((known) => known.label === clip.label)) listed.push(clip);
  }
  // Those expected to change go first, each part in that order.
  const expected = expectedToChange(options, listed.map((clip) => clip.label), capture);
  const order = expected ? [...listed.filter((clip) => expected.has(clip.label)), ...listed.filter((clip) => !expected.has(clip.label))] : listed;
  const number = new Map(order.map((clip, i) => [clip.label, i + 1]));
  // The latest wording of a clip's description and length, from the last capture that has it.
  const described = new Map<string, ReadClip>();

  await rm(path.join(roundDir, "clips"), { recursive: true, force: true });
  await mkdir(path.join(roundDir, "clips"), { recursive: true });

  const videos = await fillRound<ClipVideo>(
    versions,
    order.map((clip) => clip.label),
    {
      look: async (given, version, wanted) => {
        const folder = path.resolve(given);
        const found = new Map<string, ClipVideo>();
        for (const clip of capture(folder).clips) {
          if (!wanted.has(clip.label)) continue;
          described.set(clip.label, clip);
          const web = clip.files ? path.join(folder, clip.files.web) : undefined;
          if (clip.files && web && existsSync(web)) {
            const base = `clips/${version.index + 1}-${String(number.get(clip.label)).padStart(2, "0")}`;
            await copyFile(web, path.join(roundDir, `${base}.mp4`));
            const poster = path.join(folder, clip.files.poster);
            const hasPoster = existsSync(poster);
            if (hasPoster) await copyFile(poster, path.join(roundDir, `${base}.jpg`));
            found.set(clip.label, { version: version.label, status: "ok", video: `${base}.mp4`, poster: hasPoster ? `${base}.jpg` : null, ...(clip.audio ? { audio: true as const } : {}), capture: folder });
          } else if (clip.failedCut !== undefined || clip.files) {
            found.set(clip.label, { version: version.label, status: "failed", video: null, poster: null, capture: folder, why: clip.failedCut ?? `its web copy ${web} is gone` });
          } else found.set(clip.label, { version: version.label, status: "missing", video: null, poster: null, capture: folder });
        }
        for (const label of capture(folder).skipped) {
          if (wanted.has(label) && !found.has(label)) found.set(label, { version: version.label, status: "skipped", video: null, poster: null, capture: folder });
        }
        return found;
      },
      shown: (entry) => entry.status === "ok",
      rank: RANK,
      absent: (version) => ({ version: version.label, status: "absent", video: null, poster: null, capture: path.resolve(version.captures[0]!) }),
    },
  );

  const clips: ClipReviewClip[] = order.map((listed, i) => {
    const latest = described.get(listed.label) ?? listed;
    const before = previous?.byKey.get(listed.label);
    return { clip: i + 1, label: listed.label, description: latest.description, seconds: latest.seconds, versions: videos[i]!, ...(expected && !expected.has(listed.label) ? { notExpected: true as const } : {}), ...(before ? { previous: before } : {}) };
  });
  const gaps: ClipGap[] = lacksByVersion(versions, videos, (entry) => entry.status === "ok" || entry.status === "skipped").map(({ version, item, entry }) => ({
    clip: item,
    label: clips[item - 1]!.label,
    version,
    status: entry.status as ClipGap["status"],
    ...(entry.why !== undefined ? { why: entry.why } : {}),
  }));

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
    versions: pageVersions(versions).map((version, i) => ({ ...version, ...(versions[i]!.lighting ? { lighting: versions[i]!.lighting } : {}) })),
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
  const rest = review.clips.filter((clip) => clip.notExpected).length;
  if (rest) lines.push(`${review.clips.length - rest} expected to change, first on the page; ${rest} not, collapsed below them.`);
  const skips = review.versions.flatMap((version, v) => {
    const labels = review.clips.filter((clip) => clip.versions[v]!.status === "skipped").map((clip) => clip.label);
    return labels.length ? [`${version.label}: ${labels.length} clip(s) not filmed, as not expected to change: ${labels.join(", ")}`] : [];
  });
  lines.push(...skips);
  if (review.gaps.length) {
    lines.push("Shown as gaps on the page:");
    for (const gap of review.gaps) lines.push(`- ${gap.version}: ${named(gap)}: ${WHY[gap.status]}${gap.why ? ` (${gap.why})` : ""}`);
    lines.push("To fill a version's gaps, film its test map again with capture_clips and build the round again with the new folder after that version's.");
  } else lines.push(skips.length ? "Every clip that was to be filmed has its video." : "Every version has a video of every clip.");
  return lines.join("\n");
}

/** A row the agent read from the page's db: its document path and body. */
export type ClipDbRow = DbRow;

/**
 * Writes the author's feedback for a round, from the page's db rows: clips/<n> { verdict, tags,
 * note }, review/overall { note } and review/status { done }. A clip with no row has no feedback.
 */
export async function recordClipFeedback(roundDir: string, rows: readonly ClipDbRow[]): Promise<ClipFeedback & { readonly files: readonly string[] }> {
  const feedback = await recordRound<ClipReview, object>(roundDir, rows, CLIPS, { items: (review) => review.clips.map(({ clip, label }) => ({ number: clip, label })) });
  return { ...asClipFeedback(feedback), files: feedback.files };
}

const asClipFeedback = (feedback: RoundFeedback): ClipFeedback => ({
  round: feedback.round,
  done: feedback.done,
  overall: feedback.overall,
  clips: feedback.items.map(({ number, label, verdict, tags, note }) => ({ clip: number, label: label!, verdict, tags, note })),
});
