// The Clip Review tools (#222) over MCP: build_clip_review and record_clip_feedback, on the `field`
// Workspace's Lava Field, with capture_clips folders written as capture_clips writes them (stand-in
// bytes for the videos and posters, which the builder only copies).
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { connect, copyOf, text } from "./harness.js";

/** A capture_clips folder whose clips are cut, except those named in `missing`. */
async function capture(dir: string, labels: readonly string[], missing: readonly string[] = []): Promise<void> {
  await mkdir(path.join(dir, "web"), { recursive: true });
  const clips = [];
  for (const [i, label] of labels.entries()) {
    const nn = String(i + 1).padStart(2, "0");
    const base = { mark: i + 1, label, description: `What ${label} shows`, seconds: 4 };
    if (missing.includes(label)) {
      clips.push({ ...base, missing: true });
      continue;
    }
    await writeFile(path.join(dir, "web", `${nn}.mp4`), `video ${label}`);
    await writeFile(path.join(dir, "web", `${nn}.jpg`), `poster ${label}`);
    clips.push({ ...base, span: { from: 1, to: 5 }, files: { master: `clips/${nn}.mp4`, web: `web/${nn}.mp4`, poster: `web/${nn}.jpg` } });
  }
  await writeFile(path.join(dir, "clips.json"), JSON.stringify({ title: "Moves", map: path.join(path.dirname(path.dirname(dir)), "Moves-clips.SC2Map"), name: path.basename(dir), capturedAt: "2026-12-10T10:00:00.000Z", end: "done", clips }));
}

describe("the Clip Review tools", () => {
  it("builds a round from capture_clips folders and records the page's feedback", async () => {
    const root = await copyOf("field");
    const missionDir = path.join(root, "missions", "lava-field");
    const client = await connect(root);
    const before = path.join(missionDir, "output", "clip-captures", "before");
    const after = path.join(missionDir, "output", "clip-captures", "after");
    await capture(before, ["Lunge", "Sweep"]);
    await capture(after, ["Lunge", "Sweep"], ["Sweep"]);

    const built = await client.callTool({
      name: "build_clip_review",
      arguments: {
        mission: "lava-field",
        set: "moves",
        round: "r1",
        versions: [
          { label: "before", captures: [path.relative(root, before)] },
          { label: "faster", note: "lunge windup 0.6 s", captures: [after] },
        ],
      },
    });
    expect(built.isError).toBeFalsy();
    const roundDir = path.join(missionDir, "output", "clips", "moves", "r1");
    expect(built.structuredContent).toEqual({
      roundDir,
      page: path.join(roundDir, "index.html"),
      clips: [
        { clip: 1, label: "Lunge" },
        { clip: 2, label: "Sweep" },
      ],
      files: ["clips/1-01.jpg", "clips/1-01.mp4", "clips/1-02.jpg", "clips/1-02.mp4", "clips/2-01.jpg", "clips/2-01.mp4"],
      gaps: [{ clip: 2, label: "Sweep", version: "faster", status: "missing" }],
    });
    expect(text(built)).toContain("faster: clip 2 (Sweep): has no video");

    const recorded = await client.callTool({
      name: "record_clip_feedback",
      arguments: { round: roundDir, rows: [{ path: "clips/1", data: { verdict: "faster", tags: ["too-fast"], note: "" } }, { path: "review/status", data: { done: true } }] },
    });
    expect(recorded.isError).toBeFalsy();
    expect(recorded.structuredContent).toEqual({ files: [path.join(roundDir, "feedback.json"), path.join(roundDir, "feedback.md")], done: true, clips: 1 });
    expect(JSON.parse(await readFile(path.join(roundDir, "feedback.json"), "utf8")).clips).toEqual([{ clip: 1, label: "Lunge", verdict: "faster", tags: ["too-fast"], note: "" }]);
  });

  it("puts the clips named as changed first", async () => {
    const root = await copyOf("field");
    const client = await connect(root);
    const now = path.join(root, "missions", "lava-field", "output", "clip-captures", "now");
    await capture(now, ["Lunge", "Sweep"]);
    const built = await client.callTool({ name: "build_clip_review", arguments: { mission: "lava-field", set: "moves", round: "r1", versions: [{ label: "now", captures: [now] }], changed: ["Sweep"] } });
    expect(built.isError).toBeFalsy();
    expect(built.structuredContent).toMatchObject({ clips: [{ clip: 1, label: "Sweep" }, { clip: 2, label: "Lunge" }], gaps: [] });
  });

  it("refuses a capture folder outside the Workspace, and a call with both mission and folder", async () => {
    const root = await copyOf("field");
    const client = await connect(root);
    const outside = await client.callTool({ name: "build_clip_review", arguments: { mission: "lava-field", set: "moves", round: "r1", versions: [{ label: "now", captures: ["/elsewhere/capture"] }] } });
    expect(outside.isError).toBe(true);
    expect(text(outside)).toContain("must be inside the Workspace");
    const both = await client.callTool({ name: "build_clip_review", arguments: { mission: "lava-field", folder: "reviews", set: "moves", round: "r1", versions: [{ label: "now", captures: ["x"] }] } });
    expect(both.isError).toBe(true);
    expect(text(both)).toContain("takes a mission or a folder");
  });
});
