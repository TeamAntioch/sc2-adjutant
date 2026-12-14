// A Review Round (#239): one page of a Still Review (still-review.ts) or a Clip Review
// (clip-review.ts), what the two share, parameterised by their item kind (a Shot, or a clip):
//
// - the round's folder for a target (a Mission, or a folder of sets), and the refusal to rebuild one
//   that has the author's feedback;
// - its versions' labels, which can't be a verdict the page offers;
// - reading each capture folder once;
// - each version's entry for each item: the first of its captures that shows the item, else the
//   worst lack among them, so a later capture fills an earlier one's gaps;
// - the previous round's feedback, by the kind's item key;
// - the page's verdicts and versions, without this machine's paths, which a published page mustn't show;
// - the page's db rows (<collection>/<n>, review/overall, review/status) as feedback.json and the
//   shared parts of feedback.md.
//
// Feedback on an item is { verdict, tags, note }, plus what the kind adds (a Shot's Marks). The
// verdict is good or needs-work with one version, else the best version's label or no-change. A
// round recorded before verdicts (a Still Review's) called it best, and is read as verdict.

import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { z } from "zod";

import { checkCaptureName } from "./capture-tour-run.js";

/** The verdict that says no version is better than the first, with several versions. */
export const NO_CHANGE = "no-change";
/** The verdicts on an item with one version. */
export const ONE_VERSION_VERDICTS = ["good", "needs-work"] as const;

/** Where a round goes: a Mission's output folder for the kind, or a folder of sets for any map. */
export type ReviewTarget = { readonly blueprintPath: string } | { readonly folder: string };

export type RoundVersion = {
  readonly label: string;
  readonly note?: string;
  /** Capture folders: the first a whole capture, the rest filling the items it lacks. */
  readonly captures: readonly string[];
};

/** The author's feedback on one item. */
export type Feedback = { readonly verdict: string; readonly tags: readonly string[]; readonly note: string };

/** An item's feedback as feedback.json holds it, by the item's number on the page and its label. */
export type FeedbackItem = Feedback & { readonly number: number; readonly label?: string };

/** What a Review Round needs to know of its item kind. */
export type RoundKind<Extra extends z.ZodRawShape = z.ZodRawShape> = {
  /** "Still Review", for feedback.md's heading. */
  readonly review: string;
  /** "Shot" or "clip", in messages. */
  readonly noun: string;
  /** The db collection and feedback.json's list: "shots" or "clips". */
  readonly collection: string;
  /** feedback.json's field for an item's number: "shot" or "clip". */
  readonly key: string;
  /** The tools that build a round and record its feedback, named in messages. */
  readonly builder: string;
  readonly recorder: string;
  /** The quick tags the page offers. */
  readonly tags: readonly string[];
  /** The tags a page from before verdicts offered beyond those (a Still Review's good), taken from its rows. */
  readonly oldTags?: readonly string[];
  /** The folder a Mission's sets of this kind go in. */
  readonly missionDir: (blueprintPath: string) => string;
  /** What carries an item's feedback to the next round: its number, or its label. */
  readonly feedbackKey: (item: FeedbackItem) => string;
  /** What feedback.json holds for an item beyond { verdict, tags, note }. */
  readonly extra?: Extra;
};

/** What every round's review.json holds. */
export type RoundReview = {
  readonly map: string;
  readonly set: string;
  readonly round: string;
  readonly versions: readonly { readonly label: string; readonly note?: string; readonly captures: readonly string[] }[];
};

export type RoundFeedback<T = object> = { readonly round: string; readonly done: boolean; readonly overall: string; readonly items: readonly (FeedbackItem & T)[] };

const issues = (error: z.ZodError): string => error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ");
const capital = (word: string): string => word.charAt(0).toUpperCase() + word.slice(1);

/** The verdicts a round's page offers: good or needs work with one version, else the best version or no change. */
export const verdictsOf = (versions: readonly { readonly label: string }[]): string[] => (versions.length === 1 ? [...ONE_VERSION_VERDICTS] : [...versions.map((version) => version.label), NO_CHANGE]);

/** The round's versions as its page shows them: without their capture folders. */
export const pageVersions = (versions: RoundReview["versions"]): { readonly label: string; readonly note?: string }[] =>
  versions.map(({ label, note }) => ({ label, ...(note ? { note } : {}) }));

/** A verdict in words: "no change", "needs work", or a version's label. */
export const verdictText = (verdict: string): string => (verdict === NO_CHANGE ? "no change" : verdict === "needs-work" ? "needs work" : verdict);

function checkVersions(versions: readonly RoundVersion[]): void {
  if (versions.length === 0) throw new Error("A round needs at least one version");
  const reserved = [...ONE_VERSION_VERDICTS, NO_CHANGE] as readonly string[];
  const labels = new Set<string>();
  for (const version of versions) {
    if (!version.label.trim()) throw new Error("Each version needs a label");
    if (reserved.includes(version.label)) throw new Error(`${version.label} is one of the page's verdicts, so it can't be a version's label`);
    if (labels.has(version.label)) throw new Error(`Two versions are labelled ${version.label}: each needs its own`);
    labels.add(version.label);
    if (version.captures.length === 0) throw new Error(`Version ${version.label} has no capture folders`);
  }
}

function feedbackSchema(kind: RoundKind) {
  // A round recorded before verdicts (a Still Review's) called its verdict best.
  const item = z.preprocess(
    (raw) => (raw && typeof raw === "object" && !("verdict" in raw) && "best" in raw ? { ...(raw as Record<string, unknown>), verdict: (raw as { best: unknown }).best } : raw),
    z.object({ [kind.key]: z.number().int(), label: z.string().optional(), verdict: z.string(), tags: z.array(z.string()), note: z.string(), ...kind.extra }),
  );
  return z.object({ round: z.string(), done: z.boolean(), overall: z.string(), [kind.collection]: z.array(item) });
}

/** A round's recorded feedback, from its feedback.json. */
export async function readRoundFeedback<X extends z.ZodRawShape>(roundDir: string, kind: RoundKind<X>): Promise<RoundFeedback<z.infer<z.ZodObject<X>>>> {
  const file = path.join(roundDir, "feedback.json");
  if (!existsSync(file)) throw new Error(`${roundDir} has no feedback.json: record that round's feedback (${kind.recorder}) first`);
  const parsed = feedbackSchema(kind as RoundKind).safeParse(JSON.parse(await readFile(file, "utf8")));
  if (!parsed.success) throw new Error(`${file} isn't a round's feedback: ${issues(parsed.error)}`);
  const { round, done, overall } = parsed.data as { round: string; done: boolean; overall: string };
  const listed = (parsed.data as Record<string, unknown>)[kind.collection] as Record<string, unknown>[];
  const items = listed.map(({ [kind.key]: number, best: _best, ...rest }) => ({ number, ...rest }) as unknown as FeedbackItem & z.infer<z.ZodObject<X>>);
  return { round, done, overall, items };
}

export type OpenRoundOptions = {
  readonly target: ReviewTarget;
  readonly set: string;
  readonly round: string;
  readonly versions: readonly RoundVersion[];
  /** The previous round's folder, whose feedback the page shows. */
  readonly previous?: string;
  /** Capture folders to read beside the versions' (a Still Review's reference). */
  readonly also?: readonly string[];
};

export type OpenRound<C, T> = {
  readonly roundDir: string;
  /** A capture folder's record, read once. */
  readonly capture: (folder: string) => C;
  /** The previous round's feedback, by the kind's item key. */
  readonly previous?: { readonly round: string; readonly overall: string; readonly byKey: ReadonlyMap<string, Feedback & T> };
};

/**
 * Starts a round: checks its names and versions, refuses a round folder that has the author's
 * feedback, reads every capture folder once and the previous round's feedback.
 */
export async function openRound<C, X extends z.ZodRawShape>(kind: RoundKind<X>, options: OpenRoundOptions, read: (folder: string) => Promise<C>): Promise<OpenRound<C, z.infer<z.ZodObject<X>>>> {
  checkCaptureName(options.set);
  checkCaptureName(options.round);
  checkVersions(options.versions);
  const setsDir = "blueprintPath" in options.target ? kind.missionDir(options.target.blueprintPath) : path.resolve(options.target.folder);
  const roundDir = path.join(setsDir, options.set, options.round);
  if (existsSync(path.join(roundDir, "feedback.json"))) throw new Error(`${roundDir} already has the author's feedback: build the next round in a new folder`);

  const captures = new Map<string, C>();
  for (const folder of [...options.versions.flatMap((version) => version.captures), ...(options.also ?? [])]) {
    const resolved = path.resolve(folder);
    if (!captures.has(resolved)) captures.set(resolved, await read(resolved));
  }
  const capture = (folder: string): C => {
    const found = captures.get(path.resolve(folder));
    if (found === undefined) throw new Error(`${folder} isn't one of the round's captures`);
    return found;
  };

  if (!options.previous) return { roundDir, capture };
  const before = await readRoundFeedback(path.resolve(options.previous), kind);
  const byKey = new Map(before.items.map((item) => {
    const { number: _number, label: _label, ...feedback } = item;
    return [kind.feedbackKey(item), feedback as unknown as Feedback & z.infer<z.ZodObject<X>>] as const;
  }));
  return { roundDir, capture, previous: { round: before.round, overall: before.overall, byKey } };
}

export type FillRound<E extends { readonly status: string }> = {
  /** A capture folder's entries for the items still wanted, by item key; an item it lacks is left out. */
  readonly look: (folder: string, version: RoundVersion & { readonly index: number }, wanted: ReadonlySet<string>) => Promise<ReadonlyMap<string, E>>;
  /** Whether an entry shows its item, so no later capture is asked for it. */
  readonly shown: (entry: E) => boolean;
  /** How bad each lack is: of a version's captures' lacks, the worst is kept. */
  readonly rank: Readonly<Record<string, number>>;
  /** A version's entry for an item none of its captures has. */
  readonly absent: (version: RoundVersion & { readonly index: number }) => E;
};

/**
 * Each version's entry for each item (by item, then version): the first of the version's captures
 * that shows the item, else the worst lack among them. A capture is asked only for the items still
 * lacking, and not at all once none is.
 */
export async function fillRound<E extends { readonly status: string }>(versions: readonly RoundVersion[], keys: readonly string[], fill: FillRound<E>): Promise<E[][]> {
  const byItem: E[][] = keys.map(() => []);
  for (const [index, plain] of versions.entries()) {
    const version = { ...plain, index };
    const found = new Map<string, E>();
    for (const folder of version.captures) {
      const wanted = new Set(keys.filter((key) => !(found.has(key) && fill.shown(found.get(key)!))));
      if (wanted.size === 0) break;
      for (const [key, entry] of await fill.look(folder, version, wanted)) {
        if (!wanted.has(key)) continue;
        const sofar = found.get(key);
        if (fill.shown(entry) || !sofar || (fill.rank[entry.status] ?? 0) > (fill.rank[sofar.status] ?? 0)) found.set(key, entry);
      }
    }
    for (const [i, key] of keys.entries()) byItem[i]!.push(found.get(key) ?? fill.absent(version));
  }
  return byItem;
}

/** The entries that don't show their item, by version and then item (numbered from 1). */
export function lacksByVersion<E>(versions: readonly { readonly label: string }[], entries: readonly (readonly E[])[], shown: (entry: E) => boolean): { readonly version: string; readonly item: number; readonly entry: E }[] {
  return versions.flatMap((version, v) => entries.flatMap((row, i) => (shown(row[v]!) ? [] : [{ version: version.label, item: i + 1, entry: row[v]! }])));
}

/** A row the agent read from the page's db: its document path and body. */
export type DbRow = { readonly path: string; readonly data: Record<string, unknown> };

export type RecordRoundHooks<R extends RoundReview, T> = {
  /** The round's items, by number, from its review.json. */
  readonly items: (review: R) => readonly { readonly number: number; readonly label?: string }[];
  /** What the kind records for an item beyond { verdict, tags, note }, from its row. */
  readonly extra?: (data: Record<string, unknown>, item: { readonly number: number; readonly label?: string }, review: R, row: string) => Promise<T>;
  /** feedback.md: the kind's parts of an item's line, after the verdict, tags and note, and lines under it. */
  readonly parts?: (entry: FeedbackItem & T) => readonly string[];
  readonly lines?: (entry: FeedbackItem & T) => readonly string[];
  /** Once the feedback is gathered, before it is written. */
  readonly written?: (feedback: RoundFeedback<T>) => Promise<void>;
};

const RowSchema = z.object({ verdict: z.string().optional(), best: z.string().optional(), tags: z.array(z.string()).default([]), note: z.string().default("") }).passthrough();

/**
 * Writes the author's feedback for a round, from the page's db rows: <collection>/<n> { verdict,
 * tags, note, ... }, review/overall { note } and review/status { done }, as feedback.json and
 * feedback.md, replacing any from before. An item with no row has no feedback.
 */
export async function recordRound<R extends RoundReview, T extends object>(roundDir: string, rows: readonly DbRow[], kind: RoundKind, hooks: RecordRoundHooks<R, T>): Promise<RoundFeedback<T> & { readonly files: readonly string[] }> {
  const reviewFile = path.join(roundDir, "review.json");
  if (!existsSync(reviewFile)) throw new Error(`${roundDir} has no review.json: give a round's folder from ${kind.builder}`);
  const review = JSON.parse(await readFile(reviewFile, "utf8")) as R;
  const items = hooks.items(review);
  const byNumber = new Map(items.map((item) => [item.number, item]));
  const verdicts = verdictsOf(review.versions);
  // A page built before verdicts (a Still Review's) writes best: a version's label or no change.
  const bests = [...review.versions.map((version) => version.label), NO_CHANGE];
  const itemPath = new RegExp(`^${kind.collection}/(\\d+)$`);
  let overall = "";
  let done = false;
  const entries = new Map<number, FeedbackItem & T>();
  for (const row of rows) {
    const matched = itemPath.exec(row.path);
    if (matched) {
      const number = Number(matched[1]);
      const item = byNumber.get(number);
      if (!item) throw new Error(`Row ${row.path}: round ${review.round} has no ${kind.noun} ${number}`);
      const parsed = RowSchema.safeParse(row.data);
      if (!parsed.success) throw new Error(`Row ${row.path} isn't a ${kind.noun}'s feedback: ${issues(parsed.error)}`);
      const { tags, note } = parsed.data;
      const old = parsed.data.verdict === undefined && parsed.data.best !== undefined;
      const verdict = (old ? parsed.data.best : parsed.data.verdict) ?? "";
      const allowed = old ? bests : verdicts;
      if (verdict && !allowed.includes(verdict)) throw new Error(`Row ${row.path}: verdict is ${verdict}, not one of ${allowed.join(", ")}`);
      const offered = old ? [...kind.tags, ...(kind.oldTags ?? [])] : kind.tags;
      const unknown = tags.filter((tag) => !offered.includes(tag));
      if (unknown.length) throw new Error(`Row ${row.path}: tags ${unknown.join(", ")} aren't the page's (${offered.join(", ")})`);
      const extra = hooks.extra ? await hooks.extra(row.data, item, review, row.path) : ({} as T);
      entries.set(number, { number, ...(item.label !== undefined ? { label: item.label } : {}), verdict, tags, note, ...extra });
    } else if (row.path === "review/overall") {
      overall = typeof row.data.note === "string" ? row.data.note : "";
    } else if (row.path === "review/status") {
      done = row.data.done === true;
    } else {
      throw new Error(`Row ${row.path} isn't one of the page's: ${kind.collection}/<n>, review/overall or review/status`);
    }
  }
  const feedback: RoundFeedback<T> = { round: review.round, done, overall, items: [...entries.values()].sort((a, b) => a.number - b.number) };
  await hooks.written?.(feedback);
  const json = path.join(roundDir, "feedback.json");
  const markdown = path.join(roundDir, "feedback.md");
  const listed = feedback.items.map(({ number, ...rest }) => ({ [kind.key]: number, ...rest }));
  await writeFile(json, `${JSON.stringify({ round: feedback.round, done, overall, [kind.collection]: listed }, null, 2)}\n`);
  await writeFile(markdown, feedbackMarkdown(review, feedback, items, kind, hooks));
  return { ...feedback, files: [json, markdown] };
}

function feedbackMarkdown<R extends RoundReview, T>(review: R, feedback: RoundFeedback<T>, items: ReturnType<RecordRoundHooks<R, T>["items"]>, kind: RoundKind, hooks: RecordRoundHooks<R, T>): string {
  const lines = [`# ${kind.review}: ${review.map}, set ${review.set}, round ${review.round}`, "", feedback.done ? "The author marked the round done." : "The author hasn't marked the round done.", ""];
  lines.push(`Versions: ${review.versions.map((version) => (version.note ? `${version.label} (${version.note})` : version.label)).join("; ")}.`, "");
  if (feedback.overall) lines.push("## Overall", "", feedback.overall, "");
  lines.push(`## ${capital(kind.collection)}`, "");
  const several = review.versions.length > 1;
  for (const item of items) {
    const name = `${capital(kind.noun)} ${item.number}${item.label !== undefined ? ` (${item.label})` : ""}`;
    const entry = feedback.items.find((candidate) => candidate.number === item.number);
    if (!entry) {
      lines.push(`- ${name}: no feedback`);
      continue;
    }
    const verdict = entry.verdict ? (several ? `best: ${verdictText(entry.verdict)}` : verdictText(entry.verdict)) : "";
    const parts = [verdict, entry.tags.length ? `tags: ${entry.tags.join(", ")}` : "", entry.note ? `note: ${entry.note}` : "", ...(hooks.parts?.(entry) ?? [])].filter(Boolean);
    lines.push(`- ${name}: ${parts.join("; ") || "no feedback"}`);
    lines.push(...(hooks.lines?.(entry) ?? []));
  }
  return `${lines.join("\n")}\n`;
}
