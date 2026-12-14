// A Review Round (review-round.ts): what Still Review and Clip Review share, through a toy item
// kind, a Tile, whose capture folders hold a tiles.json of { label, status } (ok, or why the tile
// has no picture). The round's folder, its versions, reading each capture once, later captures
// filling earlier gaps, the previous round's feedback by item key, the page's data without this
// machine's paths, and the page's db rows as feedback.json and feedback.md.
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { fillRound, lacksByVersion, NO_CHANGE, openRound, pageVersions, readRoundFeedback, recordRound, type RoundKind, type RoundReview, verdictsOf } from "../../src/capture/review-round.js";

const folders: string[] = [];
afterEach(async () => {
  await Promise.all(folders.splice(0).map((folder) => rm(folder, { recursive: true, force: true })));
});

const TILES: RoundKind = {
  review: "Tile Review",
  noun: "tile",
  collection: "tiles",
  key: "tile",
  builder: "build_tile_review",
  recorder: "record_tile_feedback",
  tags: ["crooked", "dull"],
  missionDir: (blueprintPath) => path.join(path.dirname(blueprintPath), "output", "tiles"),
  feedbackKey: (item) => item.label ?? String(item.number),
};

type TileStatus = "ok" | "blurry" | "gone" | "absent";
type Tiles = { tiles: { label: string; status: TileStatus }[] };

async function workspace() {
  const folder = await mkdtemp(path.join(tmpdir(), "sc2-adjutant-review-round-"));
  folders.push(folder);
  const missionDir = path.join(folder, "missions", "yard");
  await mkdir(missionDir, { recursive: true });
  const blueprintPath = path.join(missionDir, "blueprint.json");
  await writeFile(blueprintPath, "{}");
  return { folder, blueprintPath, missionDir };
}

async function capture(dir: string, tiles: Tiles["tiles"]): Promise<string> {
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "tiles.json"), JSON.stringify({ tiles }));
  return dir;
}

const reader = () => {
  const reads: string[] = [];
  const read = async (folder: string): Promise<Tiles> => {
    reads.push(folder);
    return JSON.parse(await readFile(path.join(folder, "tiles.json"), "utf8")) as Tiles;
  };
  return { reads, read };
};

/** A Tile round's review.json, as a builder writes it. */
async function writeReview(roundDir: string, versions: readonly string[], labels: readonly string[]): Promise<RoundReview & { tiles: { tile: number; label: string }[] }> {
  const review = { map: "Yard", set: "floor", round: path.basename(roundDir), versions: versions.map((label) => ({ label, captures: [`/captures/${label}`] })), tiles: labels.map((label, i) => ({ tile: i + 1, label })) };
  await mkdir(roundDir, { recursive: true });
  await writeFile(path.join(roundDir, "review.json"), JSON.stringify(review));
  return review;
}

const record = (roundDir: string, rows: { path: string; data: Record<string, unknown> }[]) =>
  recordRound<RoundReview & { tiles: { tile: number; label: string }[] }, object>(roundDir, rows, TILES, { items: (review) => review.tiles.map(({ tile, label }) => ({ number: tile, label })) });

describe("openRound", () => {
  it("puts a Mission's round in its kind's output folder, or a folder's under it, and reads each capture folder once", async () => {
    const { folder, blueprintPath, missionDir } = await workspace();
    const a = await capture(path.join(folder, "a"), [{ label: "north", status: "ok" }]);
    const b = await capture(path.join(folder, "b"), [{ label: "north", status: "ok" }]);
    const { reads, read } = reader();
    const round = await openRound(TILES, { target: { blueprintPath }, set: "floor", round: "r1", versions: [{ label: "before", captures: [a] }, { label: "after", captures: [a, b] }], also: [b] }, read);
    expect(round.roundDir).toBe(path.join(missionDir, "output", "tiles", "floor", "r1"));
    expect(reads.sort()).toEqual([a, b]);
    expect(round.capture(a).tiles[0]!.label).toBe("north");
    expect(round.previous).toBeUndefined();

    const other = await openRound(TILES, { target: { folder: path.join(folder, "sets") }, set: "floor", round: "r1", versions: [{ label: "before", captures: [a] }] }, read);
    expect(other.roundDir).toBe(path.join(folder, "sets", "floor", "r1"));
  });

  it("refuses a bad name, a version without its own label or captures, and a label the page offers as a verdict", async () => {
    const { folder } = await workspace();
    const a = await capture(path.join(folder, "a"), []);
    const { read } = reader();
    const open = (versions: { label: string; captures: string[] }[], set = "floor") => openRound(TILES, { target: { folder }, set, round: "r1", versions }, read);
    await expect(open([{ label: "x", captures: [a] }], "../up")).rejects.toThrow(/capture name/);
    await expect(open([])).rejects.toThrow(/at least one version/);
    await expect(open([{ label: " ", captures: [a] }])).rejects.toThrow(/needs a label/);
    await expect(open([{ label: "x", captures: [a] }, { label: "x", captures: [a] }])).rejects.toThrow(/Two versions are labelled x/);
    await expect(open([{ label: "x", captures: [] }])).rejects.toThrow(/Version x has no capture folders/);
    for (const verdict of ["good", "needs-work", NO_CHANGE]) await expect(open([{ label: verdict, captures: [a] }])).rejects.toThrow(`${verdict} is one of the page's verdicts`);
  });

  it("never rebuilds a round that has the author's feedback, and reads the previous round's feedback by item key", async () => {
    const { folder } = await workspace();
    const a = await capture(path.join(folder, "a"), []);
    const { read } = reader();
    const r1 = path.join(folder, "floor", "r1");
    await writeReview(r1, ["before"], ["north", "south"]);
    await record(r1, [
      { path: "tiles/2", data: { verdict: "needs-work", tags: ["dull"], note: "TODO(author)" } },
      { path: "review/overall", data: { note: "TODO(author) overall" } },
    ]);
    await expect(openRound(TILES, { target: { folder }, set: "floor", round: "r1", versions: [{ label: "before", captures: [a] }] }, read)).rejects.toThrow(/already has the author's feedback/);

    const r2 = await openRound(TILES, { target: { folder }, set: "floor", round: "r2", versions: [{ label: "before", captures: [a] }], previous: r1 }, read);
    expect(r2.previous?.round).toBe("r1");
    expect(r2.previous?.overall).toBe("TODO(author) overall");
    expect(r2.previous?.byKey.get("south")).toEqual({ verdict: "needs-work", tags: ["dull"], note: "TODO(author)" });
    expect(r2.previous?.byKey.has("north")).toBe(false);

    await expect(openRound(TILES, { target: { folder }, set: "floor", round: "r3", versions: [{ label: "before", captures: [a] }], previous: path.join(folder, "floor", "r9") }, read)).rejects.toThrow(/no feedback.json: record that round's feedback \(record_tile_feedback\) first/);
  });

  it("reads an old round's best as its verdict", async () => {
    const { folder } = await workspace();
    const old = path.join(folder, "old");
    await mkdir(old, { recursive: true });
    await writeFile(path.join(old, "feedback.json"), JSON.stringify({ round: "r0", done: true, overall: "", tiles: [{ tile: 1, label: "north", best: "after", tags: [], note: "" }] }));
    expect((await readRoundFeedback(old, TILES)).items).toEqual([{ number: 1, label: "north", verdict: "after", tags: [], note: "" }]);
  });
});

describe("fillRound", () => {
  const RANK = { blurry: 2, gone: 1 };
  /** Each version's entry per tile: the first capture's that shows it, else its worst lack. */
  const fill = (round: { capture: (folder: string) => Tiles }, versions: { label: string; captures: string[] }[], labels: string[]) =>
    fillRound<{ version: string; status: TileStatus; capture: string }>(versions, labels, {
      look: async (folder, version, wanted) => new Map(round.capture(folder).tiles.filter((tile) => wanted.has(tile.label)).map((tile) => [tile.label, { version: version.label, status: tile.status, capture: folder }])),
      shown: (entry) => entry.status === "ok",
      rank: RANK,
      absent: (version) => ({ version: version.label, status: "absent", capture: version.captures[0]! }),
    });

  it("lets a later capture fill an earlier one's gaps, shows the worst lack when none fills it, and says which a version's captures lack", async () => {
    const { folder } = await workspace();
    const first = await capture(path.join(folder, "first"), [
      { label: "north", status: "ok" },
      { label: "south", status: "gone" },
      { label: "east", status: "gone" },
    ]);
    const retake = await capture(path.join(folder, "retake"), [
      { label: "north", status: "blurry" },
      { label: "south", status: "ok" },
      { label: "east", status: "blurry" },
    ]);
    const versions = [{ label: "now", captures: [first, retake] }];
    const { read } = reader();
    const round = await openRound(TILES, { target: { folder }, set: "floor", round: "r1", versions }, read);
    const entries = await fill(round, versions, ["north", "south", "east", "west"]);
    expect(entries.map((row) => row.map(({ status, capture: from }) => [status, path.basename(from)]))).toEqual([
      [["ok", "first"]],
      [["ok", "retake"]],
      [["blurry", "retake"]],
      [["absent", "first"]],
    ]);
    // By version, then item.
    expect(lacksByVersion(versions, entries, (entry) => entry.status === "ok").map(({ item, entry }) => [item, entry.status])).toEqual([
      [3, "blurry"],
      [4, "absent"],
    ]);
  });

  it("asks a capture only for the items still lacking", async () => {
    const { folder } = await workspace();
    const first = await capture(path.join(folder, "first"), [{ label: "north", status: "ok" }]);
    const retake = await capture(path.join(folder, "retake"), [{ label: "north", status: "ok" }]);
    const asked: string[][] = [];
    await fillRound([{ label: "now", captures: [first, retake] }], ["north"], {
      look: async (folder, version, wanted) => {
        asked.push([...wanted]);
        return new Map([...wanted].map((label) => [label, { status: "ok" }]));
      },
      shown: () => true,
      rank: {},
      absent: () => ({ status: "absent" }),
    });
    expect(asked).toEqual([["north"]]);
  });
});

describe("the page", () => {
  it("offers good or needs work for one version, else each version or no change, and carries no capture paths", () => {
    expect(verdictsOf([{ label: "now" }])).toEqual(["good", "needs-work"]);
    expect(verdictsOf([{ label: "before" }, { label: "after" }])).toEqual(["before", "after", NO_CHANGE]);
    expect(pageVersions([{ label: "before", note: "as it was", captures: ["/here/a"] }, { label: "after", captures: ["/here/b"] }])).toEqual([{ label: "before", note: "as it was" }, { label: "after" }]);
  });
});

describe("recordRound", () => {
  it("writes the page's rows as feedback.json and feedback.md, by item number", async () => {
    const { folder } = await workspace();
    const r1 = path.join(folder, "floor", "r1");
    await writeReview(r1, ["before", "after"], ["north", "south", "east"]);
    const feedback = await record(r1, [
      { path: "tiles/3", data: { verdict: NO_CHANGE, tags: [], note: "" } },
      { path: "tiles/1", data: { verdict: "after", tags: ["crooked"], note: "TODO(author) a note" } },
      { path: "review/overall", data: { note: "TODO(author) overall" } },
      { path: "review/status", data: { done: true } },
    ]);
    expect(feedback.files).toEqual([path.join(r1, "feedback.json"), path.join(r1, "feedback.md")]);
    expect(JSON.parse(await readFile(path.join(r1, "feedback.json"), "utf8"))).toEqual({
      round: "r1",
      done: true,
      overall: "TODO(author) overall",
      tiles: [
        { tile: 1, label: "north", verdict: "after", tags: ["crooked"], note: "TODO(author) a note" },
        { tile: 3, label: "east", verdict: NO_CHANGE, tags: [], note: "" },
      ],
    });
    expect(await readFile(path.join(r1, "feedback.md"), "utf8")).toBe(
      [
        "# Tile Review: Yard, set floor, round r1",
        "",
        "The author marked the round done.",
        "",
        "Versions: before; after.",
        "",
        "## Overall",
        "",
        "TODO(author) overall",
        "",
        "## Tiles",
        "",
        "- Tile 1 (north): best: after; tags: crooked; note: TODO(author) a note",
        "- Tile 2 (south): no feedback",
        "- Tile 3 (east): best: no change",
        "",
      ].join("\n"),
    );
  });

  it("takes a row from a page built before verdicts, whose best is a version or no change, as the verdict", async () => {
    const { folder } = await workspace();
    const r1 = path.join(folder, "floor", "r1");
    await writeReview(r1, ["now"], ["north"]);
    const feedback = await record(r1, [{ path: "tiles/1", data: { best: "now", tags: [], note: "" } }]);
    expect(feedback.items).toEqual([{ number: 1, label: "north", verdict: "now", tags: [], note: "" }]);
    await expect(record(r1, [{ path: "tiles/1", data: { best: "good" } }])).rejects.toThrow(/verdict is good, not one of now, no-change/);
  });

  it("refuses a verdict or tag the page doesn't offer, an item the round lacks, and rows it doesn't know", async () => {
    const { folder } = await workspace();
    const r1 = path.join(folder, "floor", "r1");
    await writeReview(r1, ["now"], ["north"]);
    await expect(record(r1, [{ path: "tiles/1", data: { verdict: "now" } }])).rejects.toThrow(/tiles\/1: verdict is now, not one of good, needs-work/);
    await expect(record(r1, [{ path: "tiles/1", data: { tags: ["shiny"] } }])).rejects.toThrow(/tags shiny aren't the page's \(crooked, dull\)/);
    await expect(record(r1, [{ path: "tiles/2", data: {} }])).rejects.toThrow(/round r1 has no tile 2/);
    await expect(record(r1, [{ path: "clips/1", data: {} }])).rejects.toThrow(/clips\/1 isn't one of the page's: tiles\/<n>, review\/overall or review\/status/);
    await expect(record(path.join(folder, "nowhere"), [])).rejects.toThrow(/no review.json/);
  });
});
