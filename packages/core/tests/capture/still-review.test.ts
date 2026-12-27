// The Still Review builder (#124): a round's versions, each from one or more capture_shots folders
// (later ones, retakes, fill the Shots the earlier lack), checked frame by frame against a
// reference capture, into a round folder of review.json, frames/ and the page, index.html. The
// frames are generated (tests/support/generated-frames.ts); the capture folders are written as
// capture_shots writes them.
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import sharp from "sharp";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { buildStillReview, recordStillFeedback } from "../../src/capture/still-review.js";
import { DIAGONAL_CORNERS, FRAME_BESIDE, MARKS_ON, RESTORED_SHOT } from "../../src/capture/still-review-page.js";
import { goodCorners } from "../../src/edit/paint-region-edit.js";
import { containsPoint } from "../../src/terrain/polygon.js";
import { frame, ground, PLACES } from "../support/generated-frames.js";

const folders: string[] = [];
afterEach(async () => {
  await Promise.all(folders.splice(0).map((folder) => rm(folder, { recursive: true, force: true })));
});

let groundImage: Buffer;
beforeAll(async () => {
  groundImage = await ground(7);
});

/** The set's four Shots, by place. */
const SHOTS = [
  { rect: [10, 10, 40, 27], label: "yard" },
  { rect: [50, 10, 80, 27], label: "gate" },
  { rect: [90, 10, 120, 27], label: "pit" },
  { rect: [10, 40, 40, 57], label: "ridge" },
] as const;

type Taken = { place: number } | "missing" | "late";

/**
 * A capture folder as capture_shots writes it, of the set Shots numbered in `shots` (a retake
 * captures only some, numbered from 1): each Shot's frame shows the place given, or is missing or late.
 */
async function capture(dir: string, map: string, taken: readonly (readonly [setShot: number, Taken])[]): Promise<string> {
  await mkdir(dir, { recursive: true });
  const shots = [];
  for (const [i, [setShot, what]] of taken.entries()) {
    const spec = SHOTS[setShot - 1]!;
    const name = `${String(i + 1).padStart(2, "0")}-${spec.label}.jpg`;
    if (typeof what === "object") await frame(groundImage, PLACES[what.place - 1]!, path.join(dir, name));
    shots.push({
      shot: i + 1,
      frame: typeof what === "object" ? name : null,
      ...(what === "late" ? { late: true } : {}),
      rect: spec.rect,
      pitch: 75,
      yaw: 0,
      label: spec.label,
      camera: { target: [0, 0], distance: 37, pitch: 75, yawOffset: 0, fov: 27.8 },
      whole: true,
    });
  }
  await writeFile(path.join(dir, "shots.json"), JSON.stringify({ map: `/maps/${map}.SC2Map`, end: "done", shots }));
  return dir;
}

async function workspace() {
  const folder = await mkdtemp(path.join(tmpdir(), "sc2-adjutant-still-review-"));
  folders.push(folder);
  const missionDir = path.join(folder, "missions", "yard");
  await mkdir(missionDir, { recursive: true });
  const blueprintPath = path.join(missionDir, "blueprint.json");
  await writeFile(blueprintPath, "{}");
  const shotsDir = path.join(missionDir, "output", "shots");
  return { blueprintPath, missionDir, shotsDir };
}

/** The data the page carries, from its JSON script. */
function pageData(html: string): { shots: { shot: number; frames: { version: string; status: string; frame: string | null }[] }[] } {
  const match = /<script type="application\/json" id="review-data">([\s\S]*?)<\/script>/.exec(html);
  if (!match) throw new Error("the page carries no review data");
  return JSON.parse(match[1]!);
}

describe("buildStillReview", () => {
  it("checks each version's frames, leaves the missing, late and wrong ones off the page and names them for a retake", async () => {
    const { blueprintPath, missionDir, shotsDir } = await workspace();
    const before = await capture(path.join(shotsDir, "before"), "Yard", [
      [1, { place: 1 }],
      [2, { place: 2 }],
      [3, { place: 3 }],
      [4, { place: 4 }],
    ]);
    // Shot 2 shows Shot 3's place, Shot 3 is missing, Shot 4 late.
    const washes = await capture(path.join(shotsDir, "washes"), "Yard-washes", [
      [1, { place: 1 }],
      [2, { place: 3 }],
      [3, "missing"],
      [4, "late"],
    ]);

    const result = await buildStillReview({
      target: { blueprintPath },
      set: "ground",
      round: "r1",
      lighting: "Char Dusk",
      versions: [
        { label: "before", note: "as it was", captures: [before] },
        { label: "washes", note: "darker washes", captures: [washes] },
      ],
    });

    const roundDir = path.join(missionDir, "output", "stills", "ground", "r1");
    expect(result.roundDir).toBe(roundDir);
    const review = JSON.parse(await readFile(path.join(roundDir, "review.json"), "utf8"));
    const statuses = review.shots.map((shot: { label: string; frames: { status: string }[] }) => [shot.label, shot.frames.map((entry) => entry.status)]);
    expect(statuses).toEqual([
      ["yard", ["ok", "ok"]],
      ["gate", ["ok", "wrong"]],
      ["pit", ["ok", "missing"]],
      ["ridge", ["ok", "late"]],
    ]);
    // Only the frames the page shows are copied.
    const shown = review.shots.flatMap((shot: { frames: { frame: string | null }[] }) => shot.frames.flatMap((entry) => (entry.frame ? [entry.frame] : [])));
    expect(shown).toHaveLength(5);
    expect((await readdir(path.join(roundDir, "frames"))).sort()).toEqual(shown.map((file: string) => path.basename(file)).sort());
    expect(review.problems).toEqual([
      { shot: 2, label: "gate", version: "washes", status: "wrong", shows: 3 },
      { shot: 3, label: "pit", version: "washes", status: "missing" },
      { shot: 4, label: "ridge", version: "washes", status: "late" },
    ]);
    expect(review.retakes).toEqual([
      {
        version: "washes",
        map: "/maps/Yard-washes.SC2Map",
        shots: [
          { rect: [50, 10, 80, 27], pitch: 75, yaw: 0, label: "gate" },
          { rect: [90, 10, 120, 27], pitch: 75, yaw: 0, label: "pit" },
          { rect: [10, 40, 40, 57], pitch: 75, yaw: 0, label: "ridge" },
        ],
      },
    ]);
    expect(result.summary).toMatch(/washes: Shot 2 \(gate\) shows Shot 3 \(pit\)'s place/);
    expect(result.summary).toMatch(/Retake.*washes.*2, 3, 4/);

    // The page carries the same Shots, frames and statuses.
    const page = pageData(await readFile(path.join(roundDir, "index.html"), "utf8"));
    expect(page.shots.map((shot) => ({ shot: shot.shot, frames: shot.frames.map(({ version, status, frame }) => ({ version, status, frame })) }))).toEqual(
      review.shots.map((shot: { shot: number; frames: { version: string; status: string; frame: string | null }[] }) => ({
        shot: shot.shot,
        frames: shot.frames.map(({ version, status, frame }) => ({ version, status, frame })),
      })),
    );
    // No path on this machine, nor the maps the retakes name.
    expect(await readFile(path.join(roundDir, "index.html"), "utf8")).not.toMatch(new RegExp(`${shotsDir}|/maps/|${roundDir}`));
    // It hides [hidden] itself, so its lightbox stays shut when opened from disk, outside the artifact's skeleton.
    expect(await readFile(path.join(roundDir, "index.html"), "utf8")).toContain("[hidden] { display: none !important; }");
    // Its script, with the helpers it shares with the Clip Review page, is JavaScript a browser can run.
    const script = /<script>([\s\S]*?)<\/script>/.exec(await readFile(path.join(roundDir, "index.html"), "utf8"))![1]!;
    expect(() => new Function(script)).not.toThrow();
  });

  it("fills a version's lacking Shots from its retakes, matched by place, not number", async () => {
    const { blueprintPath, shotsDir } = await workspace();
    const before = await capture(path.join(shotsDir, "before"), "Yard", [
      [1, { place: 1 }],
      [2, { place: 2 }],
      [3, { place: 3 }],
      [4, { place: 4 }],
    ]);
    const washes = await capture(path.join(shotsDir, "washes"), "Yard-washes", [
      [1, { place: 1 }],
      [2, { place: 3 }],
      [3, "missing"],
      [4, { place: 4 }],
    ]);
    // The retake of Shots 2 and 3, as its own Shots 1 and 2.
    const retake = await capture(path.join(shotsDir, "washes-retake"), "Yard-washes", [
      [2, { place: 2 }],
      [3, { place: 3 }],
    ]);

    const result = await buildStillReview({
      target: { blueprintPath },
      set: "ground",
      round: "r1",
      versions: [
        { label: "before", captures: [before] },
        { label: "washes", captures: [washes, retake] },
      ],
    });

    const review = JSON.parse(await readFile(path.join(result.roundDir, "review.json"), "utf8"));
    expect(review.shots.map((shot: { frames: { status: string }[] }) => shot.frames[1]!.status)).toEqual(["ok", "ok", "ok", "ok"]);
    expect(review.problems).toEqual([]);
    expect(review.retakes).toEqual([]);
  });

  it("prints a version's reasons under its frames, and refuses one for a Shot the set doesn't have", async () => {
    const { blueprintPath, shotsDir } = await workspace();
    const taken = [
      [1, { place: 1 }],
      [2, { place: 2 }],
    ] as const;
    const before = await capture(path.join(shotsDir, "before"), "Yard", taken);
    const washes = await capture(path.join(shotsDir, "washes"), "Yard-washes", taken);
    const build = (reasons: { shot: number; why: string }[]) =>
      buildStillReview({ target: { blueprintPath }, set: "ground", round: "r1", versions: [{ label: "before", captures: [before] }, { label: "washes", captures: [washes], reasons }] });

    const why = "The gate stands out, so the ground under it is darker </script>";
    const { roundDir, review } = await build([{ shot: 2, why: ` ${why} ` }]);
    const reasons = (shots: readonly { frames: readonly { why?: string }[] }[]) => shots.map((shot) => shot.frames.map((entry) => entry.why));
    expect(reasons(review.shots)).toEqual([
      [undefined, undefined],
      [undefined, why],
    ]);
    expect(reasons(pageData(await readFile(path.join(roundDir, "index.html"), "utf8")).shots)).toEqual(reasons(review.shots));

    await expect(build([{ shot: 3, why }])).rejects.toThrow(/washes gives a reason for Shot 3, but the set's Shots are 1, 2/);
    await expect(build([{ shot: 2, why }, { shot: 2, why }])).rejects.toThrow(/two reasons for Shot 2/);
  });

  it("refuses a capture whose Shots aren't the set's", async () => {
    const { blueprintPath, shotsDir } = await workspace();
    const before = await capture(path.join(shotsDir, "before"), "Yard", [[1, { place: 1 }]]);
    const other = path.join(shotsDir, "other");
    await capture(other, "Yard", [[1, { place: 1 }]]);
    const shotsFile = path.join(other, "shots.json");
    const listed = JSON.parse(await readFile(shotsFile, "utf8"));
    listed.shots[0].rect = [0, 0, 5, 5];
    await writeFile(shotsFile, JSON.stringify(listed));
    await expect(
      buildStillReview({
        target: { blueprintPath },
        set: "ground",
        round: "r1",
        versions: [
          { label: "before", captures: [before] },
          { label: "other", captures: [other] },
        ],
      }),
    ).rejects.toThrow(/other.*Shot 1.*isn't one of the set's/);
  });
});

describe("recordStillFeedback", () => {
  it("gives each Shot a verdict, the best version or no change, which the next round's page shows beside it", async () => {
    const { blueprintPath, shotsDir } = await workspace();
    const before = await capture(path.join(shotsDir, "before"), "Yard", [
      [1, { place: 1 }],
      [2, { place: 2 }],
    ]);
    const washes = await capture(path.join(shotsDir, "washes"), "Yard-washes", [
      [1, { place: 1 }],
      [2, { place: 2 }],
    ]);
    const versions = [
      { label: "before", captures: [before] },
      { label: "washes", captures: [washes] },
    ];
    const r1 = await buildStillReview({ target: { blueprintPath }, set: "ground", round: "r1", versions });
    const page = pageData(await readFile(path.join(r1.roundDir, "index.html"), "utf8")) as unknown as { verdicts: string[]; tags: string[] };
    expect(page.verdicts).toEqual(["before", "washes", "no-change"]);
    // A good Shot is a verdict, not a tag.
    expect(page.tags).not.toContain("good");

    const feedback = await recordStillFeedback(r1.roundDir, [
      { path: "shots/2", data: { verdict: "washes", tags: ["seams"], note: "TODO(author) a note on the gate" } },
      { path: "shots/1", data: { verdict: "no-change", tags: [], note: "" } },
    ]);
    expect(feedback.shots).toEqual([
      { shot: 1, label: "yard", verdict: "no-change", tags: [], note: "" },
      { shot: 2, label: "gate", verdict: "washes", tags: ["seams"], note: "TODO(author) a note on the gate" },
    ]);
    expect(await readFile(path.join(r1.roundDir, "feedback.md"), "utf8")).toContain("- Shot 2 (gate): best: washes; tags: seams; note: TODO(author) a note on the gate");

    const r2 = await buildStillReview({ target: { blueprintPath }, set: "ground", round: "r2", versions, previous: r1.roundDir });
    expect(r2.review.shots[1]!.previous).toEqual({ verdict: "washes", tags: ["seams"], note: "TODO(author) a note on the gate" });
  });

  it("offers good or needs work for a Shot with one version", async () => {
    const { blueprintPath, shotsDir } = await workspace();
    const before = await capture(path.join(shotsDir, "before"), "Yard", [[1, { place: 1 }]]);
    const r1 = await buildStillReview({ target: { blueprintPath }, set: "ground", round: "r1", versions: [{ label: "before", captures: [before] }] });
    expect((pageData(await readFile(path.join(r1.roundDir, "index.html"), "utf8")) as unknown as { verdicts: string[] }).verdicts).toEqual(["good", "needs-work"]);
    const feedback = await recordStillFeedback(r1.roundDir, [{ path: "shots/1", data: { verdict: "needs-work", tags: ["too-flat"], note: "" } }]);
    expect(feedback.shots[0]).toMatchObject({ verdict: "needs-work" });
    expect(await readFile(path.join(r1.roundDir, "feedback.md"), "utf8")).toContain("- Shot 1 (yard): needs work; tags: too-flat");
  });

  it("records a page from before verdicts, whose rows have best and may have the Good tag", async () => {
    const { blueprintPath, shotsDir } = await workspace();
    const before = await capture(path.join(shotsDir, "before"), "Yard", [[1, { place: 1 }]]);
    const r1 = await buildStillReview({ target: { blueprintPath }, set: "ground", round: "r1", versions: [{ label: "before", captures: [before] }] });
    const feedback = await recordStillFeedback(r1.roundDir, [{ path: "shots/1", data: { best: "before", tags: ["good"], note: "" } }]);
    expect(feedback.shots[0]).toMatchObject({ verdict: "before", tags: ["good"] });
    // A page with verdicts doesn't offer it.
    await expect(recordStillFeedback(r1.roundDir, [{ path: "shots/1", data: { verdict: "good", tags: ["good"] } }])).rejects.toThrow(/tags good aren't the page's/);
  });

  it("keeps a page from before verdicts' picks when a rebuilt page reopens its db, so the author's next edit can be recorded", async () => {
    const restoredShot = new Function(`${RESTORED_SHOT}; return restoredShot;`)() as (body: object, data: object) => { verdict: string; tags: string[]; note: string; marks: unknown[] };
    // The page saves the restored row, with the author's edit, in the new shape (shotBody).
    const edited = (body: object, data: object) => {
      const { verdict, tags, note } = restoredShot(body, data);
      return { verdict, tags, note: `${note} edited`, marks: [] };
    };
    const { blueprintPath, shotsDir } = await workspace();
    const before = await capture(path.join(shotsDir, "before"), "Yard", [[1, { place: 1 }]]);
    const after = await capture(path.join(shotsDir, "after"), "Yard", [[1, { place: 1 }]]);

    // One version: the old Good tag is the Good verdict now, and a Best of the one version means nothing.
    const one = await buildStillReview({ target: { blueprintPath }, set: "ground", round: "r1", versions: [{ label: "before", captures: [before] }] });
    const oneData = pageData(await readFile(path.join(one.roundDir, "index.html"), "utf8"));
    const good = await recordStillFeedback(one.roundDir, [{ path: "shots/1", data: edited({ best: "before", tags: ["good", "too-flat"], note: "n" }, oneData) }]);
    expect(good.shots[0]).toMatchObject({ verdict: "good", tags: ["too-flat"], note: "n edited" });
    const unjudged = await recordStillFeedback(one.roundDir, [{ path: "shots/1", data: edited({ best: "before", tags: [], note: "" }, oneData) }]);
    expect(unjudged.shots[0]).toMatchObject({ verdict: "", tags: [] });

    // Several versions: the best pick stays.
    const two = await buildStillReview({ target: { blueprintPath }, set: "ground", round: "r2", versions: [{ label: "before", captures: [before] }, { label: "after", captures: [after] }] });
    const twoData = pageData(await readFile(path.join(two.roundDir, "index.html"), "utf8"));
    const best = await recordStillFeedback(two.roundDir, [{ path: "shots/1", data: edited({ best: "after", tags: ["good", "seams"], note: "" }, twoData) }]);
    expect(best.shots[0]).toMatchObject({ verdict: "after", tags: ["seams"] });
  });

  it("shows an old round's feedback, recorded as best, beside each Shot of the next round", async () => {
    const { blueprintPath, shotsDir } = await workspace();
    const before = await capture(path.join(shotsDir, "before"), "Yard", [
      [1, { place: 1 }],
      [2, { place: 2 }],
    ]);
    const washes = await capture(path.join(shotsDir, "washes"), "Yard-washes", [
      [1, { place: 1 }],
      [2, { place: 2 }],
    ]);
    const old = path.join(import.meta.dirname, "..", "fixtures", "still-review", "old-round");
    const r2 = await buildStillReview({
      target: { blueprintPath },
      set: "ground",
      round: "r2",
      versions: [
        { label: "before", captures: [before] },
        { label: "washes", captures: [washes] },
      ],
      previous: old,
    });
    expect(r2.review.previous).toEqual({ round: "r1", overall: "TODO(author) the round's overall note" });
    expect(r2.review.shots.map((shot) => shot.previous)).toEqual([
      { verdict: "no-change", tags: ["good"], note: "" },
      { verdict: "washes", tags: ["seams"], note: "TODO(author) a note on the gate", marks: [{ box: [0.45, 0.45, 0.55, 0.55], note: "TODO(author) a note on the middle", version: "washes" }] },
    ]);
    const page = pageData(await readFile(path.join(r2.roundDir, "index.html"), "utf8")) as unknown as { shots: { previous?: { verdict: string } }[] };
    expect(page.shots.map((shot) => shot.previous?.verdict)).toEqual(["no-change", "washes"]);
  });

  it("records each Mark with the ground it covers, paint_region's frame for it and a copy of the frame it was drawn on", async () => {
    const { blueprintPath, shotsDir } = await workspace();
    await writeFile(blueprintPath, JSON.stringify({ mapSize: { width: 128, height: 128 } }));
    const before = await capture(path.join(shotsDir, "before"), "Yard", [
      [1, { place: 1 }],
      [2, { place: 2 }],
    ]);
    const washes = await capture(path.join(shotsDir, "washes"), "Yard-washes", [
      [1, { place: 1 }],
      [2, { place: 2 }],
    ]);
    const versions = [
      { label: "before", captures: [before] },
      { label: "washes", captures: [washes] },
    ];
    const r1 = await buildStillReview({ target: { blueprintPath }, set: "ground", round: "r1", versions });
    // The fixture's camera looks at cell (0, 0), so the frame's middle is there and its left half is west of it.
    const feedback = await recordStillFeedback(r1.roundDir, [
      {
        path: "shots/2",
        data: {
          verdict: "washes",
          tags: [],
          note: "",
          marks: [
            { box: [0.45, 0.45, 0.55, 0.55], note: "TODO(author) a note on the middle", version: "washes" },
            { box: [0.1, 0.4, 0.3, 0.6], note: "TODO(author) a note that ends in a stop." },
          ],
        },
      },
    ]);

    const shot = feedback.shots[0]!;
    const [middle, left] = shot.marks!;
    // Each on a copy of its own frame, with no other version's Marks on it; one with no version, on the first's.
    expect([middle!.marked, left!.marked]).toEqual(["marks/2-02.jpg", "marks/1-02.jpg"]);
    // How far a marked copy is from its frame, at most, within a few pixels of a point: far where an outline is drawn.
    const drawnAt = async (name: string, x: number, y: number) => {
      const pixels = async (folder: string) => sharp(path.join(r1.roundDir, folder, name)).removeAlpha().raw().toBuffer({ resolveWithObject: true });
      const [copy, original] = [await pixels("marks"), await pixels("frames")];
      const { width, height, channels } = copy.info;
      const at = (Math.round(y * height) * width + Math.round(x * width)) * channels;
      const from = at - 4 * channels, to = at + 5 * channels;
      return Math.max(...copy.data.subarray(from, to).map((value, i) => Math.abs(value - original.data[from + i]!))) > 60;
    };
    // The right side of the first Mark's box, then of the second's.
    const drawn = async (name: string) => [await drawnAt(name, 0.55, 0.5), await drawnAt(name, 0.3, 0.5)];
    expect(await drawn("2-02.jpg")).toEqual([true, false]);
    expect(await drawn("1-02.jpg")).toEqual([false, true]);
    expect(middle).toMatchObject({ mark: 1, box: [0.45, 0.45, 0.55, 0.55], version: "washes", frame: { capture: path.join(washes, "shots.json"), shot: 2, box: [0.45, 0.45, 0.55, 0.55] } });
    expect(Math.abs(middle!.ground!.centre.x)).toBeLessThan(0.5);
    expect(Math.abs(middle!.ground!.centre.y)).toBeLessThan(0.5);
    // Clipped to the map, whose cells start at 0.
    for (const point of middle!.ground!.polygon) expect(Math.min(point.x, point.y)).toBeGreaterThanOrEqual(0);
    // Wholly west of cell 0: off the map, so it keeps its box and says why it has no ground.
    expect(left).toMatchObject({ mark: 2, box: [0.1, 0.4, 0.3, 0.6], groundProblem: expect.stringMatching(/off the map/) });
    expect(left!.ground).toBeUndefined();

    const markdown = await readFile(path.join(r1.roundDir, "feedback.md"), "utf8");
    expect(markdown).toContain("; marked frame marks/2-02.jpg");
    expect(markdown).toContain("Mark 1 (drawn on washes): \"TODO(author) a note on the middle\". around cell");
    expect(markdown).toContain("\"TODO(author) a note that ends in a stop.\" box");
    expect(markdown).toContain(`paint_region frame { capture: "${path.join(washes, "shots.json")}", shot: 2`);

    // The next round shows them, dashed, beside the Shot.
    const r2 = await buildStillReview({ target: { blueprintPath }, set: "ground", round: "r2", versions, previous: r1.roundDir });
    const page = pageData(await readFile(path.join(r2.roundDir, "index.html"), "utf8")) as unknown as { shots: { previous?: { marks?: unknown[] } }[] };
    expect(page.shots[1]!.previous!.marks).toEqual([
      { box: [0.45, 0.45, 0.55, 0.55], note: "TODO(author) a note on the middle", version: "washes" },
      { box: [0.1, 0.4, 0.3, 0.6], note: "TODO(author) a note that ends in a stop." },
    ]);

    // Recording again without Marks takes the marked frames away.
    await recordStillFeedback(r1.roundDir, [{ path: "shots/2", data: { verdict: "washes", tags: [], note: "" } }]);
    expect(await readdir(path.join(r1.roundDir, "marks"))).toEqual([]);
  });

  it("records a diagonal Mark by its corners: its box round them, its ground through the camera and paint_region's frame for it", async () => {
    const { blueprintPath, shotsDir } = await workspace();
    await writeFile(blueprintPath, JSON.stringify({ mapSize: { width: 128, height: 128 } }));
    const before = await capture(path.join(shotsDir, "before"), "Yard", [[1, { place: 1 }]]);
    const versions = [{ label: "before", captures: [before] }];
    const r1 = await buildStillReview({ target: { blueprintPath }, set: "ground", round: "r1", versions });
    // A diamond in the frame's top-right quarter, which is north-east of the camera's target, cell (0, 0).
    const corners = [{ x: 0.7, y: 0.1 }, { x: 0.8, y: 0.25 }, { x: 0.7, y: 0.4 }, { x: 0.6, y: 0.25 }];
    const row = { path: "shots/1", data: { marks: [{ box: [0, 0, 1, 1], corners, note: "TODO(author) a note on the diagonal", version: "before" }] } };
    const mark = (await recordStillFeedback(r1.roundDir, [row])).shots[0]!.marks![0]!;
    // The box is worked out from the corners, whatever the row said.
    expect(mark).toMatchObject({ box: [0.6, 0.1, 0.8, 0.4], corners });
    expect(mark.frame).toEqual({ capture: path.join(before, "shots.json"), shot: 1, corners });
    const [top, right, bottom, left] = mark.ground!.polygon;
    expect(mark.ground!.polygon).toHaveLength(4);
    expect(top!.y).toBeGreaterThan(right!.y);
    expect(right!.x).toBeGreaterThan(top!.x);
    expect(bottom!.y).toBeLessThan(left!.y);
    expect(left!.x).toBeLessThan(mark.ground!.centre.x);
    expect(existsSync(path.join(r1.roundDir, "marks", "1-01.jpg"))).toBe(true);
    expect(await readFile(path.join(r1.roundDir, "feedback.md"), "utf8")).toContain("shot: 1, corners: [{ x: 0.7, y: 0.1 }, { x: 0.8, y: 0.25 }, { x: 0.7, y: 0.4 }, { x: 0.6, y: 0.25 }] }");

    const r2 = await buildStillReview({ target: { blueprintPath }, set: "ground", round: "r2", versions, previous: r1.roundDir });
    const page = pageData(await readFile(path.join(r2.roundDir, "index.html"), "utf8")) as unknown as { shots: { previous?: { marks?: unknown[] } }[] };
    expect(page.shots[0]!.previous!.marks).toEqual([{ box: [0.6, 0.1, 0.8, 0.4], corners, note: "TODO(author) a note on the diagonal", version: "before" }]);

    // Off the frame, or crossing itself.
    for (const bad of [[{ x: 1.2, y: 0.1 }, ...corners.slice(1)], [corners[0], corners[2], corners[1], corners[3]]]) {
      await expect(recordStillFeedback(r1.roundDir, [{ path: "shots/1", data: { marks: [{ box: [0, 0, 1, 1], corners: bad, note: "" }] } }])).rejects.toThrow(/mark 1's corners/);
    }
  });

  it("records a shape drawn with the pen by its corners, its centre on the shape even where it bends", async () => {
    const { blueprintPath, shotsDir } = await workspace();
    await writeFile(blueprintPath, JSON.stringify({ mapSize: { width: 128, height: 128 } }));
    const before = await capture(path.join(shotsDir, "before"), "Yard", [[1, { place: 1 }]]);
    const r1 = await buildStillReview({ target: { blueprintPath }, set: "ground", round: "r1", versions: [{ label: "before", captures: [before] }] });
    // A thin L in the frame's top-right quarter, whose middle is in its bend, and a triangle there.
    const bend = [{ x: 0.55, y: 0.05 }, { x: 0.58, y: 0.05 }, { x: 0.58, y: 0.4 }, { x: 0.95, y: 0.4 }, { x: 0.95, y: 0.45 }, { x: 0.55, y: 0.45 }];
    const triangle = [{ x: 0.7, y: 0.1 }, { x: 0.8, y: 0.4 }, { x: 0.6, y: 0.4 }];
    const marks = [bend, triangle].map((corners) => ({ box: [0, 0, 1, 1], corners, note: "", version: "before" }));
    const recorded = (await recordStillFeedback(r1.roundDir, [{ path: "shots/1", data: { marks } }])).shots[0]!.marks!;
    expect(recorded[0]).toMatchObject({ box: [0.55, 0.05, 0.95, 0.45], corners: bend, frame: { corners: bend } });
    expect(recorded.map((mark) => mark.ground!.polygon.length)).toEqual([6, 3]);
    for (const { ground } of recorded) expect(containsPoint(ground!.polygon, ground!.centre)).toBe(true);
  });

  it("has the page and the record agree on which corners make a shape", () => {
    const pageGood = new Function(`${RESTORED_SHOT}; return goodCorners;`)() as (corners: unknown) => boolean;
    const points = (...pairs: [number, number][]) => pairs.map(([x, y]) => ({ x, y }));
    const good = [
      points([0.1, 0.1], [0.5, 0.1], [0.3, 0.6]),
      // Bent, and with a corner halfway along a straight side.
      points([0.1, 0.1], [0.5, 0.1], [0.9, 0.1], [0.9, 0.9], [0.5, 0.3], [0.1, 0.9]),
    ];
    const bad = [
      points([0.1, 0.1], [0.5, 0.1]),
      // On one line, doubling back, crossing, touching its own side, a corner twice, and off the frame.
      points([0.1, 0.1], [0.5, 0.1], [0.9, 0.1]),
      points([0.1, 0.1], [0.5, 0.1], [0.3, 0.1], [0.3, 0.6]),
      points([0.1, 0.1], [0.9, 0.9], [0.9, 0.1], [0.1, 0.9]),
      points([0.1, 0.1], [0.9, 0.1], [0.9, 0.9], [0.5, 0.1], [0.1, 0.9]),
      points([0.1, 0.1], [0.9, 0.1], [0.9, 0.1], [0.5, 0.9]),
      points([0.1, 0.1], [1.2, 0.1], [0.5, 0.9]),
    ];
    for (const check of [pageGood, goodCorners]) {
      expect(good.map((corners) => check(corners))).toEqual(good.map(() => true));
      expect(bad.map((corners) => check(corners))).toEqual(bad.map(() => false));
    }
  });

  it("draws a diagonal Mark as a true rectangle on the shown frame, stopping at the frame's edge", () => {
    type Corner = { x: number; y: number };
    const diagonalCorners = new Function(`${DIAGONAL_CORNERS}; return diagonalCorners;`)() as (a: number[], b: number[], to: number[], width: number, height: number) => Corner[];
    const [width, height] = [1600, 900];
    const side = (p: Corner, q: Corner) => [(q.x - p.x) * width, (q.y - p.y) * height] as const;
    const square = (corners: Corner[]) => {
      const [ab, bc] = [side(corners[0]!, corners[1]!), side(corners[1]!, corners[2]!)];
      return (ab[0] * bc[0] + ab[1] * bc[1]) / (Math.hypot(...ab) * Math.hypot(...bc));
    };
    // One side at 45° on screen (200 px each way), then out to a point on either side of it.
    const [a, b] = [[0.4, 0.4], [0.4 + 200 / width, 0.4 + 200 / height]];
    for (const to of [[0.6, 0.4], [0.4, 0.7]]) {
      const corners = diagonalCorners(a, b, to, width, height);
      expect(corners[0]).toEqual({ x: 0.4, y: 0.4 });
      expect(Math.abs(square(corners))).toBeLessThan(0.01);
      // The far side passes through the point.
      const [far, through] = [side(corners[3]!, corners[2]!), side(corners[3]!, { x: to[0]!, y: to[1]! })];
      expect(Math.abs(far[0] * through[1] - far[1] * through[0]) / Math.hypot(...far)).toBeLessThan(0.5);
    }
    // Pulled past the frame's right edge, it stops there and stays square.
    const stopped = diagonalCorners(a, b, [1, 0], width, height);
    expect(Math.max(...stopped.map(({ x }) => x), 1 - Math.min(...stopped.map(({ y }) => y)))).toBe(1);
    for (const { x, y } of stopped) expect(Math.min(x, y, 1 - x, 1 - y)).toBeGreaterThanOrEqual(0);
    expect(Math.abs(square(stopped))).toBeLessThan(0.01);
  });

  it("shows a Mark only on the version's frame it was drawn on, under its number in the Shot", () => {
    const marksOn = new Function(`${MARKS_ON}; return marksOn;`)() as (marks: object[], version: string) => { mark: object; i: number }[];
    const marks = [{ version: "A" }, { version: "B" }, { version: "" }, { version: "B" }];
    const numbers = (version: string) => marksOn(marks, version).map(({ i }) => i + 1);
    // The third is from a page that kept no version, so it's on every frame.
    expect([numbers("before"), numbers("A"), numbers("B")]).toEqual([[3], [1, 3], [2, 3, 4]]);
  });

  it("keeps a diagonal Mark's corners when the page reopens its db, and drops ones that aren't on the frame", () => {
    const restoredShot = new Function(`${RESTORED_SHOT}; return restoredShot;`)() as (body: object, data: object) => { marks: { corners: unknown }[] };
    const corners = [{ x: 0.7, y: 0.1 }, { x: 0.8, y: 0.25 }, { x: 0.7, y: 0.4 }, { x: 0.6, y: 0.25 }];
    const box = [0.6, 0.1, 0.8, 0.4];
    const marks = [{ box, corners, note: "" }, { box, note: "" }, { box, corners: [{ x: 2, y: 0 }], note: "" }];
    expect(restoredShot({ marks }, { verdicts: [], tags: [] }).marks.map((mark) => mark.corners)).toEqual([corners, null, null]);
  });

  it("moves the frame viewer's arrow keys to the next frame there is, in the page's order, and stops at the ends", () => {
    type Entry = { version: string; frame: string | null };
    type Shot = { shot: number; frames: Entry[] };
    const { shotBeside, versionBeside } = new Function(`${FRAME_BESIDE}; return { shotBeside, versionBeside };`)() as {
      shotBeside: (order: Shot[], at: { shot: number; version: string }, step: number) => Shot | null;
      versionBeside: (shot: Shot, version: string, step: number) => Entry | null;
    };
    const shot = (n: number, ...versions: string[]): Shot => ({
      shot: n,
      frames: ["before", "washes", "rubble"].map((version) => ({ version, frame: versions.includes(version) ? `frames/${version}-${n}.jpg` : null })),
    });
    // As "Changed first" may order them; Shot 1 has no frame of washes.
    const order = [shot(3, "before", "washes", "rubble"), shot(1, "before", "rubble"), shot(2, "before", "washes")];
    const across = (n: number, version: string, step: number) => shotBeside(order, { shot: n, version }, step)?.shot ?? null;
    expect([across(3, "before", 1), across(1, "before", 1), across(2, "before", 1)]).toEqual([1, 2, null]);
    expect([across(2, "before", -1), across(1, "before", -1), across(3, "before", -1)]).toEqual([1, 3, null]);
    expect([across(3, "washes", 1), across(2, "washes", -1)]).toEqual([2, 3]);
    // Up and down pass over the version Shot 1 lacks.
    const down = (version: string, step: number) => versionBeside(order[1]!, version, step)?.version ?? null;
    expect([down("before", 1), down("rubble", 1), down("rubble", -1), down("before", -1)]).toEqual(["rubble", null, "before", null]);
  });

  it("scores how much each frame changed since the previous round, for the page's Changed first", async () => {
    const { blueprintPath, shotsDir } = await workspace();
    const taken = [
      [1, { place: 1 }],
      [2, { place: 2 }],
      [3, { place: 3 }],
    ] as const;
    const before = await capture(path.join(shotsDir, "before"), "Yard", taken);
    const r1 = await buildStillReview({ target: { blueprintPath }, set: "ground", round: "r1", versions: [{ label: "before", captures: [before] }] });
    await recordStillFeedback(r1.roundDir, []);

    // A recapture where something new stands in the gate (Shot 2) and the rest is as it was.
    const again = await capture(path.join(shotsDir, "again"), "Yard", taken);
    const block = Buffer.from(`<svg width="200" height="140"><rect width="200" height="140" fill="#f4f4f4"/></svg>`);
    await frame(groundImage, PLACES[1]!, path.join(again, "02-gate.jpg"), (image) => image.composite([{ input: block, left: 220, top: 110 }]));
    const r2 = await buildStillReview({ target: { blueprintPath }, set: "ground", round: "r2", versions: [{ label: "before", captures: [again] }], previous: r1.roundDir });

    const [yard, gate, pit] = r2.review.shots;
    expect(gate!.change).toBeGreaterThanOrEqual(0.02);
    expect(gate!.frames[0]!.change).toBe(gate!.change);
    expect(yard!.change).toBe(0);
    expect(pit!.change).toBe(0);
    expect(r2.summary).toMatch(/Changed since the previous round, most first[^:]*: Shot 2 \(gate\) \d+%\./);
    const page = pageData(await readFile(path.join(r2.roundDir, "index.html"), "utf8")) as unknown as { changed: number; shots: { change?: number }[] };
    expect(page.changed).toBe(0.02);
    expect(page.shots.map((shot) => shot.change)).toEqual([0, gate!.change, 0]);

    // A first round has nothing to compare with.
    expect(r1.review.shots.every((shot) => shot.change === undefined)).toBe(true);

    // A version new this round is scored against the previous round's last version.
    const r3 = await buildStillReview({ target: { blueprintPath }, set: "ground", round: "r3", versions: [{ label: "before", captures: [before] }, { label: "gated", captures: [again] }], previous: r1.roundDir });
    const gated = r3.review.shots[1]!.frames[1]!;
    expect(gated.changeFrom).toBe("before");
    expect(gated.change).toBe(gate!.change);
    expect(r3.review.shots[1]!.frames[0]!.changeFrom).toBeUndefined();
    expect(r3.review.shots[0]!.frames[1]!).toMatchObject({ change: 0, changeFrom: "before" });
  });

  it("refuses a Mark whose box isn't on the frame, or whose version isn't the round's", async () => {
    const { blueprintPath, shotsDir } = await workspace();
    const before = await capture(path.join(shotsDir, "before"), "Yard", [[1, { place: 1 }]]);
    const r1 = await buildStillReview({ target: { blueprintPath }, set: "ground", round: "r1", versions: [{ label: "before", captures: [before] }] });
    await expect(recordStillFeedback(r1.roundDir, [{ path: "shots/1", data: { marks: [{ box: [0.5, 0.5, 0.4, 0.6], note: "" }] } }])).rejects.toThrow(/mark 1's box/);
    await expect(recordStillFeedback(r1.roundDir, [{ path: "shots/1", data: { marks: [{ box: [0.1, 0.1, 0.2, 0.2], note: "", version: "after" }] } }])).rejects.toThrow(/version after/);
  });
});
