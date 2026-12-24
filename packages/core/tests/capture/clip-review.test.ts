// The Clip Review builder (#222): a round's versions, each from capture_clips folders (a later
// folder fills the clips the earlier lack), matched by label, into a round folder of review.json,
// clips/ (the web copies and posters) and the page, index.html; and the author's feedback from the
// page's db, as feedback.json and feedback.md. The capture folders are written as capture_clips
// writes them, with stand-in bytes for the videos and posters, which the builder only copies.
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { buildClipReview, recordClipFeedback } from "../../src/capture/clip-review.js";

const folders: string[] = [];
afterEach(async () => {
  await Promise.all(folders.splice(0).map((folder) => rm(folder, { recursive: true, force: true })));
});

async function workspace() {
  const folder = await mkdtemp(path.join(tmpdir(), "sc2-adjutant-clip-review-"));
  folders.push(folder);
  const missionDir = path.join(folder, "missions", "yard");
  await mkdir(missionDir, { recursive: true });
  const blueprintPath = path.join(missionDir, "blueprint.json");
  await writeFile(blueprintPath, "{}");
  return { blueprintPath, missionDir, capturesDir: path.join(missionDir, "output", "clip-captures") };
}

/** A clip as capture_clips records it: cut (its files hold `tag`), missing (no mark seen) or failed. */
type Filmed = { label: string; cut: string; audio?: true } | { label: string; missing: true } | { label: string; failed: string };

/** A capture_clips folder of these clips, marked from 1 in order. */
async function capture(dir: string, clips: readonly Filmed[], more: { lighting?: string; skipped?: string[] } = {}): Promise<string> {
  await mkdir(path.join(dir, "web"), { recursive: true });
  await mkdir(path.join(dir, "clips"), { recursive: true });
  const listed = [];
  for (const [i, clip] of clips.entries()) {
    const mark = i + 1;
    const nn = String(mark).padStart(2, "0");
    const base = { mark, label: clip.label, description: `What ${clip.label} shows`, seconds: 3 };
    if ("cut" in clip) {
      await writeFile(path.join(dir, "web", `${nn}.mp4`), `web ${clip.cut}`);
      await writeFile(path.join(dir, "web", `${nn}.jpg`), `poster ${clip.cut}`);
      await writeFile(path.join(dir, "clips", `${nn}.mp4`), `master ${clip.cut}`);
      listed.push({ ...base, span: { from: mark * 4, to: mark * 4 + 3.5 }, files: { master: `clips/${nn}.mp4`, web: `web/${nn}.mp4`, poster: `web/${nn}.jpg` }, ...(clip.audio ? { audio: true } : {}) });
    } else if ("missing" in clip) listed.push({ ...base, missing: true });
    else listed.push({ ...base, span: { from: mark * 4, to: mark * 4 }, failedCut: clip.failed });
  }
  await writeFile(
    path.join(dir, "clips.json"),
    JSON.stringify({ title: "Marine moves", map: "/ws/missions/yard/output/Moves-clips.SC2Map", name: path.basename(dir), ...more, capturedAt: "2026-12-10T10:00:00.000Z", end: "done", recording: "recording/video.mp4", clips: listed }),
  );
  return dir;
}

/** The data the page carries, from its JSON script. */
function pageData(html: string): Record<string, unknown> & { clips: { clip: number; label: string; notExpected?: true; versions: { version: string; status: string; video: string | null; poster: string | null }[] }[] } {
  const match = /<script type="application\/json" id="review-data">([\s\S]*?)<\/script>/.exec(html);
  if (!match) throw new Error("the page carries no review data");
  return JSON.parse(match[1]!);
}

describe("buildClipReview", () => {
  it("matches clips across versions by label, copies each version's web copy and poster, and shows the clips a version lacks as gaps", async () => {
    const { blueprintPath, missionDir, capturesDir } = await workspace();
    const before = await capture(path.join(capturesDir, "before"), [
      { label: "Lunge", cut: "b-lunge" },
      { label: "Sweep", cut: "b-sweep" },
      { label: "Slam", missing: true },
    ]);
    // The new version reorders its clips, drops Sweep and adds Roar; Slam's cut failed.
    const after = await capture(path.join(capturesDir, "after"), [
      { label: "Roar", cut: "a-roar" },
      { label: "Lunge", cut: "a-lunge" },
      { label: "Slam", failed: "ffmpeg exited 1" },
    ]);

    const { roundDir, review, summary } = await buildClipReview({
      target: { blueprintPath },
      set: "moves",
      round: "r1",
      versions: [
        { label: "before", captures: [before] },
        { label: "faster", note: "lunge windup 0.6 s", captures: [after] },
      ],
    });

    expect(roundDir).toBe(path.join(missionDir, "output", "clips", "moves", "r1"));
    // The first version's clips in its order, then those only later versions have.
    expect(review.clips.map((clip) => [clip.clip, clip.label])).toEqual([
      [1, "Lunge"],
      [2, "Sweep"],
      [3, "Slam"],
      [4, "Roar"],
    ]);
    expect(review.clips[0]!.versions).toEqual([
      { version: "before", status: "ok", video: "clips/1-01.mp4", poster: "clips/1-01.jpg", capture: before },
      { version: "faster", status: "ok", video: "clips/2-01.mp4", poster: "clips/2-01.jpg", capture: after },
    ]);
    expect(review.clips[1]!.versions[1]).toMatchObject({ version: "faster", status: "absent", video: null, poster: null });
    expect(review.clips[2]!.versions.map(({ status, why }) => [status, why])).toEqual([
      ["missing", undefined],
      ["failed", "ffmpeg exited 1"],
    ]);
    expect(review.clips[3]!.versions.map(({ status }) => status)).toEqual(["absent", "ok"]);
    // By version, then clip.
    expect(review.gaps).toEqual([
      { clip: 3, label: "Slam", version: "before", status: "missing" },
      { clip: 4, label: "Roar", version: "before", status: "absent" },
      { clip: 2, label: "Sweep", version: "faster", status: "absent" },
      { clip: 3, label: "Slam", version: "faster", status: "failed", why: "ffmpeg exited 1" },
    ]);
    expect(summary).toContain("faster: clip 3 (Slam): its cut failed (ffmpeg exited 1)");

    // Only the web copies and posters are copied, each the right version's.
    expect((await readdir(path.join(roundDir, "clips"))).sort()).toEqual(["1-01.jpg", "1-01.mp4", "1-02.jpg", "1-02.mp4", "2-01.jpg", "2-01.mp4", "2-04.jpg", "2-04.mp4"]);
    expect(await readFile(path.join(roundDir, "clips", "2-01.mp4"), "utf8")).toBe("web a-lunge");
    expect(await readFile(path.join(roundDir, "clips", "2-04.jpg"), "utf8")).toBe("poster a-roar");

    // The page carries the review without this machine's paths.
    const html = await readFile(path.join(roundDir, "index.html"), "utf8");
    const data = pageData(html);
    expect(JSON.stringify(data)).not.toContain(capturesDir);
    expect(data.clips[3]!.versions[1]).toEqual({ version: "faster", status: "ok", video: "clips/2-04.mp4", poster: "clips/2-04.jpg" });
    expect(data.verdicts).toEqual(["before", "faster", "no-change"]);
    // Its script, with the helpers it shares with the Still Review page, is JavaScript a browser can run.
    const script = /<script>([\s\S]*?)<\/script>/.exec(html)![1]!;
    expect(() => new Function(script)).not.toThrow();
  });

  it("fills the clips a version's first capture lacks from its later ones, by label", async () => {
    const { blueprintPath, capturesDir } = await workspace();
    const first = await capture(path.join(capturesDir, "first"), [
      { label: "Lunge", cut: "lunge-1" },
      { label: "Slam", missing: true },
    ]);
    const again = await capture(path.join(capturesDir, "again"), [
      { label: "Lunge", cut: "lunge-2" },
      { label: "Slam", cut: "slam-2" },
    ]);
    const { review, roundDir } = await buildClipReview({ target: { blueprintPath }, set: "moves", round: "r1", versions: [{ label: "now", captures: [first, again] }] });
    expect(review.clips.map((clip) => clip.versions[0]!.capture)).toEqual([first, again]);
    expect(review.gaps).toEqual([]);
    expect(await readFile(path.join(roundDir, "clips", "1-01.mp4"), "utf8")).toBe("web lunge-1");
    // One version: the verdict is good or needs work.
    expect(pageData(await readFile(path.join(roundDir, "index.html"), "utf8")).verdicts).toEqual(["good", "needs-work"]);
  });

  it("puts the clips a new version filmed first, and shows the ones it skipped below, not as gaps", async () => {
    const { blueprintPath, capturesDir } = await workspace();
    const before = await capture(path.join(capturesDir, "before"), [{ label: "Lunge", cut: "b-lunge" }, { label: "Sweep", cut: "b-sweep" }, { label: "Slam", cut: "b-slam" }]);
    const after = await capture(path.join(capturesDir, "after"), [{ label: "Slam", missing: true }], { skipped: ["Lunge", "Sweep"] });
    const versions = [{ label: "before", captures: [before] }, { label: "faster", captures: [after] }];
    const { roundDir, review, summary } = await buildClipReview({ target: { blueprintPath }, set: "moves", round: "r2", versions });
    // One expected to change stays on top though its filming failed.
    expect(review.clips.map(({ clip, label, notExpected, versions: [, now] }) => [clip, label, notExpected, now!.status])).toEqual([
      [1, "Slam", undefined, "missing"],
      [2, "Lunge", true, "skipped"],
      [3, "Sweep", true, "skipped"],
    ]);
    expect(review.gaps).toEqual([{ clip: 1, label: "Slam", version: "faster", status: "missing" }]);
    expect(summary).toContain("faster: 2 clip(s) not filmed, as not expected to change: Lunge, Sweep");
    expect(await readFile(path.join(roundDir, "clips", "1-01.mp4"), "utf8")).toBe("web b-slam");
    expect(pageData(await readFile(path.join(roundDir, "index.html"), "utf8")).clips.map((clip) => clip.notExpected)).toEqual([undefined, true, true]);
  });

  it("puts the clips named as changed first when every clip was filmed, and refuses ones with nothing new to show", async () => {
    const { blueprintPath, capturesDir } = await workspace();
    const before = await capture(path.join(capturesDir, "before"), [{ label: "Lunge", cut: "1" }, { label: "Sweep", cut: "2" }, { label: "Slam", cut: "3" }]);
    const after = await capture(path.join(capturesDir, "after"), [{ label: "Lunge", cut: "4" }, { label: "Sweep", cut: "5" }, { label: "Slam", cut: "6" }]);
    const partial = await capture(path.join(capturesDir, "partial"), [{ label: "Lunge", cut: "7" }], { skipped: ["Sweep", "Slam"] });
    const build = (now: string, changed: string[]) => buildClipReview({ target: { blueprintPath }, set: "moves", round: "r2", versions: [{ label: "before", captures: [before] }, { label: "now", captures: [now] }], changed });
    expect((await build(after, ["Slam", "Sweep"])).review.clips.map((clip) => clip.label)).toEqual(["Sweep", "Slam", "Lunge"]);
    await expect(build(after, ["Roar"])).rejects.toThrow("changed names Roar, which no capture has");
    await expect(build(partial, ["Slam"])).rejects.toThrow("which the new captures skipped");
  });

  it("marks the videos filmed with sound, which the page plays unmuted, and says so in its bar", async () => {
    const { blueprintPath, capturesDir } = await workspace();
    const silent = await capture(path.join(capturesDir, "silent"), [{ label: "Lunge", cut: "s-lunge" }]);
    const heard = await capture(path.join(capturesDir, "heard"), [{ label: "Lunge", cut: "h-lunge", audio: true }]);
    const { review, roundDir } = await buildClipReview({
      target: { blueprintPath },
      set: "moves",
      round: "r1",
      versions: [
        { label: "before", captures: [silent] },
        { label: "sound", captures: [heard] },
      ],
    });
    expect(review.clips[0]!.versions.map(({ version, audio }) => [version, audio])).toEqual([
      ["before", undefined],
      ["sound", true],
    ]);
    const html = await readFile(path.join(roundDir, "index.html"), "utf8");
    expect(pageData(html).clips[0]!.versions[1]).toMatchObject({ version: "sound", audio: true });
    expect(html).toContain("Space: play the clip's videos together, with the sound of the first version that has it · videos without sound are muted");

    // With no sound anywhere, the bar says so.
    const { roundDir: quiet } = await buildClipReview({ target: { blueprintPath }, set: "moves", round: "r2", versions: [{ label: "before", captures: [silent] }] });
    expect(await readFile(path.join(quiet, "index.html"), "utf8")).toContain("videos have no sound");
  });

  it("refuses a capture with two clips of one label, which can't be matched", async () => {
    const { blueprintPath, capturesDir } = await workspace();
    const twice = await capture(path.join(capturesDir, "twice"), [
      { label: "Lunge", cut: "1" },
      { label: "Lunge", cut: "2" },
    ]);
    await expect(buildClipReview({ target: { blueprintPath }, set: "moves", round: "r1", versions: [{ label: "now", captures: [twice] }] })).rejects.toThrow(/two clips labelled Lunge/);
  });

  it("refuses a folder that isn't a capture_clips folder", async () => {
    const { blueprintPath, missionDir } = await workspace();
    await expect(buildClipReview({ target: { blueprintPath }, set: "moves", round: "r1", versions: [{ label: "now", captures: [missionDir] }] })).rejects.toThrow(/no clips.json/);
  });
});

describe("recordClipFeedback", () => {
  it("carries each clip's feedback to the next round by its label, not its number", async () => {
    const { blueprintPath, capturesDir } = await workspace();
    const before = await capture(path.join(capturesDir, "before"), [
      { label: "Lunge", cut: "b-lunge" },
      { label: "Sweep", cut: "b-sweep" },
    ]);
    const r1 = await buildClipReview({ target: { blueprintPath }, set: "moves", round: "r1", versions: [{ label: "before", captures: [before] }] });

    await recordClipFeedback(r1.roundDir, [
      { path: "clips/2", data: { verdict: "needs-work", tags: ["too-fast", "no-sound"], note: "the sweep lands before its marker shows" } },
      { path: "clips/1", data: { verdict: "good", tags: [], note: "" } },
      { path: "review/overall", data: { note: "close" } },
      { path: "review/status", data: { done: true } },
    ]);
    expect(JSON.parse(await readFile(path.join(r1.roundDir, "feedback.json"), "utf8"))).toEqual({
      round: "r1",
      done: true,
      overall: "close",
      clips: [
        { clip: 1, label: "Lunge", verdict: "good", tags: [], note: "" },
        { clip: 2, label: "Sweep", verdict: "needs-work", tags: ["too-fast", "no-sound"], note: "the sweep lands before its marker shows" },
      ],
    });

    // Round 2 has Sweep first: its feedback follows its label, not its number.
    const swept = await capture(path.join(capturesDir, "swept"), [
      { label: "Sweep", cut: "s-sweep" },
      { label: "Lunge", cut: "s-lunge" },
    ]);
    const r2 = await buildClipReview({ target: { blueprintPath }, set: "moves", round: "r2", versions: [{ label: "slower", captures: [swept] }], previous: r1.roundDir });
    expect(r2.review.previous).toEqual({ round: "r1", overall: "close" });
    expect(r2.review.clips[0]).toMatchObject({ clip: 1, label: "Sweep", previous: { verdict: "needs-work", tags: ["too-fast", "no-sound"], note: "the sweep lands before its marker shows" } });
    expect(r2.review.clips[1]).toMatchObject({ clip: 2, label: "Lunge", previous: { verdict: "good", tags: [], note: "" } });
    expect(existsSync(path.join(r2.roundDir, "index.html"))).toBe(true);
  });
});
