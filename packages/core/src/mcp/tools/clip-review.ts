// The Clip Review tools (#222), in the capture group beside the Still Review's: a round's page from
// capture_clips folders, and the author's feedback from the page's db.

import { readdir } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

import { buildClipReview, CLIP_TAGS, CLIP_VERDICTS, NO_CHANGE, recordClipFeedback } from "../../capture/clip-review.js";
import { missionBlueprintPath } from "../../plugins/workspace.js";
import type { CallContext } from "../call-context.js";
import { MissionSchema } from "./schemas.js";
import { reviewFolderIn } from "./stills.js";
import { DESTRUCTIVE, type GroupRegistrar } from "./tool-group.js";

const SetSchema = z.string().min(1).describe("The set's name: letters, digits, dots, dashes and underscores. A set is one test map's clips, reviewed over rounds");
const FolderSchema = z.string().min(1);

export function registerClipReviewTools(tool: GroupRegistrar<"build_clip_review" | "record_clip_feedback">, ctx: CallContext): void {
  const folderIn = reviewFolderIn(ctx);

  tool(
    "build_clip_review",
    {
      title: "Build a Clip Review round",
      annotations: DESTRUCTIVE,
      description: `Builds one round of a Clip Review: a test map's clips filmed by capture_clips, on one or more versions of the map, laid out one card per clip for the author to judge. Each version is { label, note, captures }: capture_clips folders, the first a whole run, later ones filling the clips it lacks. Clips are matched by label, across a version's folders and across versions, so a clip keeps its card when the spec reorders clips; the first version's clips come first, in its order, then any a later version adds. A version without a video of a clip shows a gap saying why: missing (the run's mark for it wasn't seen), failed (its cut failed) or absent (none of its captures has that label); the reply lists them. A clip a capture skipped on purpose (build_test_map's film) isn't a gap: its card says it wasn't filmed. The clips expected to change (changed) come first, and the rest are collapsed below them. Writes missions/<id>/output/clips/<set>/<round>/ for a Mission (or <folder>/<set>/<round>/): review.json, clips/ (each version's web copy and poster, as <version's number>-<clip>.mp4 and .jpg) and index.html, the page. Rebuilding a round replaces it, until its feedback is recorded. Publish index.html as an artifact with the capabilities { db: {}, user: {} }, with every file of clips/ (the reply's files) beside it at clips/<file>. Each card has a muted, looping video per version, a verdict (${CLIP_VERDICTS.join(" or ")} with one version; with several, the best version's label or "${NO_CHANGE}"), tags (${CLIP_TAGS.join(", ")}) and a note; the page keeps them in the artifact's db as clips/<n> { verdict, tags, note }, n the card's number, with review/overall { note } and review/status { done }. Give previous, the last round's folder, once its feedback is recorded, and each card shows that round's feedback on the clip of its label.`,
      inputSchema: {
        mission: MissionSchema.optional(),
        folder: FolderSchema.optional().describe("For a test map that isn't a Mission's: the folder its sets go in, inside the Workspace or the machine's cacheDir"),
        set: SetSchema,
        round: z.string().min(1).describe("The round's name, such as r1: letters, digits, dots, dashes and underscores"),
        versions: z
          .array(
            z.object({
              label: z.string().min(1).describe(`Short and unique, such as before or faster; not ${[...CLIP_VERDICTS, NO_CHANGE].join(", ")}`),
              note: z.string().optional().describe("What changed in this version"),
              captures: z.array(FolderSchema).min(1).describe("capture_clips folders, absolute or relative to the Workspace: a whole run first, then any that fill its gaps"),
            }),
          )
          .min(1)
          .describe("In order: the first is usually the map before the change"),
        previous: FolderSchema.optional().describe("The previous round's folder, whose recorded feedback the page shows"),
        changed: z.array(z.string().min(1)).min(1).optional().describe("The labels of the clips expected to change, put first on the page, the rest collapsed below. Left out, they are the clips the later versions filmed, when a capture skipped any; when none did, every clip is shown alike, in order"),
      },
      outputSchema: {
        roundDir: z.string(),
        page: z.string(),
        clips: z.array(z.object({ clip: z.number(), label: z.string() })),
        files: z.array(z.string()).describe("The files to publish beside index.html, relative to roundDir"),
        gaps: z.array(z.object({ clip: z.number(), label: z.string(), version: z.string(), status: z.string(), why: z.string().optional() })),
      },
    },
    async ({ mission, folder, set, round, versions, previous, changed }) => {
      if ((mission === undefined) === (folder === undefined)) return ctx.fail("build_clip_review takes a mission or a folder (one of them).");
      const target = mission !== undefined ? { blueprintPath: await missionBlueprintPath(await ctx.workspace(), mission) } : { folder: await folderIn(folder!, "The folder") };
      const resolved = [];
      for (const version of versions) {
        const captures = [];
        for (const capture of version.captures) captures.push(await folderIn(capture, "The capture folder"));
        resolved.push({ label: version.label, ...(version.note ? { note: version.note } : {}), captures });
      }
      const { roundDir, review, summary } = await buildClipReview({ target, set, round, versions: resolved, ...(previous ? { previous: await folderIn(previous, "The previous round") } : {}), ...(changed ? { changed } : {}) });
      const files = (await readdir(path.join(roundDir, "clips"))).sort().map((file) => `clips/${file}`);
      const plain = JSON.parse(JSON.stringify({ gaps: review.gaps }));
      return ctx.reply(summary, { roundDir, page: path.join(roundDir, "index.html"), clips: review.clips.map(({ clip, label }) => ({ clip, label })), files, ...plain });
    },
  );

  tool(
    "record_clip_feedback",
    {
      title: "Record a Clip Review round's feedback",
      annotations: DESTRUCTIVE,
      description:
        "Records the author's feedback on a Clip Review round, from the rows you read from its page's artifact db (clips/<n>, review/overall, review/status), as feedback.json and feedback.md in the round's folder, replacing any from before. Pass every row as { path, data }: a clip with no row has no feedback. The next round's build_clip_review reads feedback.json when given this round as previous, and shows each clip's feedback on the clip of the same label.",
      inputSchema: {
        round: FolderSchema.describe("The round's folder, as build_clip_review gave it"),
        rows: z.array(z.object({ path: z.string().min(1).describe("The document's path, such as clips/3 or review/overall"), data: z.record(z.string(), z.unknown()) })).describe("Every document read from the page's db"),
      },
      outputSchema: { files: z.array(z.string()), done: z.boolean(), clips: z.number() },
    },
    async ({ round, rows }) => {
      const roundDir = await folderIn(round, "The round folder");
      const feedback = await recordClipFeedback(roundDir, rows);
      const lines = [`Recorded feedback on ${feedback.clips.length} clip(s) of round ${feedback.round} in ${feedback.files.join(" and ")}; the author ${feedback.done ? "marked it done" : "hasn't marked it done"}.`];
      if (feedback.overall) lines.push(`Overall: ${feedback.overall}`);
      return ctx.reply(lines.join("\n"), { files: [...feedback.files], done: feedback.done, clips: feedback.clips.length });
    },
  );
}
