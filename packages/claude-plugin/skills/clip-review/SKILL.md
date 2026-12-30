---
name: clip-review
description: Runs a Clip Review, the author judging short in-game videos of a test map's clips on a published page, one verdict, tags and note per clip, read back for the next round. Use when a test is "set this off and watch" (an attack's telegraph and hit, a walk-out or a dodge, a fight, a unit's move), to compare versions of a change in motion, when writing clips into a test spec, or when the author is done with a clip review page.
---

A **Clip Review** films a test map's **clips** in the game, one short video per thing to judge, on one or more versions of the map, lays them out one card per clip on a page published as an artifact, and brings back the author's verdict per clip: good or needs work (with one version) or the best version (with several), tags and a note. A **set** is one test map's clips, reviewed over rounds. Each **round** of the set is one page, with the last round's feedback under each clip. Steps 2 to 7 are one round; the next round starts at step 3.

The tools are on the sc2-adjutant MCP server: `build_test_map`, `capture_clips`, `build_clip_review` and `record_clip_feedback`. Their descriptions are authoritative for inputs and file shapes. The page goes out as an artifact, and its feedback comes back from the artifact's db.

## 1. Film or hand over buttons

Film what the author would otherwise set off and watch: a forecast attack's marker and strike, a hero walking out of it or through it, a fight, a unit's path, a spawn. A clip plays the same every time, so the author judges it from the page, side by side with another version, without playing.

Hand the author the Debug Menu instead (the `debug-menu` skill) where judging needs their hands: how a control feels, whether they can dodge in time, anything that turns on their choices. Most tests get both: the buttons for trying by hand, and clips of the moments to judge. Every clip names a button or carries a `run`, so the Debug Menu skill's spec is where clips go.

Done when you know which moments of the test to film.

## 2. Clips

Add `clips` to the test's spec, beside its `buttons`; the `debug-menu` skill's Clips section has the fields. Write them so each clip stands alone and shows one thing:

- **One clip per thing to judge.** Its `label` names the thing, and stays the same across rounds: the page matches a clip's videos and last round's feedback by label, and `build_clip_review` refuses a capture with two clips of one label, so check the labels are unique before you build. Its `description` says what to expect if it works ("The Marine walks out of the arc before it strikes. Expect no hit.").
- **Variants are clips of their own.** An attack the hero can avoid gets a walk-out clip, whose `run` orders the hero to move clear of the marker during the windup, and a dodge-through or stand-in clip, whose `run` orders it through or keeps it in place. Each clip's `run` gives the orders itself, timed with `Wait`, so the clip shows the case without the author.
- **`setup` resets.** Remove the last clip's units and put fresh ones in place, so each clip starts the same, whatever ran before it.
- **A `camera` on every clip**, framing where the thing happens: `point`, or `unit` to follow one. A clip with none inherits the last clip's camera.
- **`seconds`** covers the whole thing playing out, from the order to the last hit landing.

Build the test map with `build_test_map`. It writes the clip copy and clip list beside the test map. It refuses a call to a function that doesn't exist or with the wrong number of arguments, and a function that the map and the test both define: fix each one it lists. Check every warning about the test's functions first too: a name that doesn't exist stops the whole map script, and every clip with it.

Show the author the clip list, one line per clip: its label and what it should show.

Done when the author has OK'd the list and `build_test_map` built the clip copy with no warning about the test's functions.

## 3. Versions

A version is one state of what the test shows (the Mission's Blueprint, a Mod's data, or the test's own spec and script), with a short `label` (`before`, `wider-arc`) and a note of what changed. Not `good`, `needs-work` or `no-change`, which are the page's verdicts. The test as it stands is usually `before`.

Keep each version's change on its own git branch, as the `still-review` skill's step 2 says, with branches named `clip/<set>-<round>-<label>`. For each version, make its change, rebuild the test map with `build_test_map`, and capture it (step 4) before switching to the next version's branch: the test map is rebuilt in place, and its capture folder is what keeps the version. A change in the Blueprint or a Mod is compiled into a copy under the Mission's `output/`, as the `still-review` skill's step 2 says, never in place: point the spec's `base` at that copy for the version.

Reuse every capture already on disk: a version captured in an earlier round keeps its folder, so only new versions are captured.

**Film only what should change.** The set's first capture films every clip. For each version after it, name the clips its change should alter: the ones the feedback asked to change, and every other clip that shows the same unit, attack, effect or function, since a shared edit changes them too. Give the author the list, one line per clip with why, and how many clips are left out. Once they OK it, build that version's test map with `film`, those labels. When the change could touch any clip (a map-wide setting, lighting, a Mod everything uses), leave `film` out and film them all. A clip left out can't show a side effect nobody expected, so say so with the list.

Done when each version is captured already, or its test map is built from its own committed branch with the clips the author OK'd.

## 4. Capture

Before the first capture, tell the author three things, and wait for their go-ahead:

- It takes about two minutes per version, plus the filmed clips' seconds: the game loads, then a 12-second lead, then each clip in turn.
- The Editor comes to the front and runs the clip copy.
- The screen must be left alone until it's done: a click or a key press lands in the game.

Capture each version with `capture_clips` (`spec`, or `mapPath` for the test map), with a `name` that says the set and version (`<set>-<label>`), and the same `lighting`, if any, for every version and every round. A call that outlasts its wait returns a job id: call `capture_clips({ job })` to wait again.

**An old Editor Broker** refuses every job with "speaks protocol M, not K": handle it as the `still-review` skill's step 3 says.

Done when every version has a capture folder, and you have each one's `missing` and `failed` lists.

## 5. Check

Open each clip's poster with your file-reading tool, and watch any clip whose poster doesn't settle it with the `video-frames` skill: the camera on the right place, the thing happening within the clip, the last clip's units gone. A clip that shows the wrong thing is a spec to fix (step 2), then a capture again.

A clip in `missing` (its Cue was never seen, as when the map script stopped) or `failed` (its cut failed) has no video. When the reply says the map script most likely didn't compile, fix the script and build again first, since filming again gives the same result. Offer to film that version again. A later capture fills only the clips the earlier ones lack, matched by label, so pass it after the first in that version's `captures`. Build with `film` naming just those clips to film them alone. A clip the capture skipped isn't missing: don't offer to film it, and never fill it from another version's capture.

Build the round with `build_clip_review`: `mission` (or `folder` for a test map that isn't a Mission's), `set`, `round` (`r1`, `r2`, …), `versions` in order (`{ label, note, captures: [first capture folder, ...later ones] }`), and `previous`, the last round's folder, once its feedback is recorded. The clips the new versions filmed come first on the page, and the rest are collapsed below as not expected to change. When every clip was filmed but only some should differ, name those in `changed`. It writes `review.json`, `clips/` and `index.html` in its `roundDir`, and returns the `files` to publish and the `gaps`. State every gap plainly to the author, one line each, by version and clip, with its status. Rebuilding replaces the round until its feedback is recorded.

Done when `gaps` is empty, or the author has declined filming again.

## 6. Publish

Publish the page as a new artifact for each round: `<roundDir>/index.html` as `index.html`, and every path in the reply's `files` (each already `clips/<file>`) at that same path, with the capabilities `{ db: {}, user: {} }`. With the Artifact tool, pass `capabilities` with the publish. With the claude-artifacts server, `publish_files` the files, then `declare_capabilities` on the new artifact.

Publish those files only. `review.json`, `feedback.json`, `feedback.md` and the tools' summary text name paths on this machine, so they stay local. Give the author the link, with a line on what to do: play each clip (Space plays a card's videos together from the start, with the sound of the first version that has it; J and K move between cards, and the clips not expected to change are closed at the bottom), pick its verdict or best version (or no change), tag it, leave a note, write an overall note and press "Done reviewing" at the end.

Done when the author has the link.

## 7. Read back

Read the feedback when the author says they're done, or when the db's `review/status` says `{ done: true }`.

1. Read the page's db: list the collection `clips`, then `review`, to the last page (ArtifactData's `list` with each reply's `next_cursor` as `query.cursor`, or `db_list` with its `nextCursor` as `cursor`). Turn each document into a row `{ path: "<collection>/<id>", data }`: `clips/<n>` is `{ verdict, tags, note }`, `review/overall` is `{ note }`, `review/status` is `{ done }`.
2. Record every row with `record_clip_feedback` (`round`: the `roundDir`, `rows`). It writes `feedback.json` and `feedback.md` in the round's folder, which the next round's `previous` reads.
3. Sum the round up for the author, one line per clip that has feedback, by label: the verdict or the winning version, the tags, and what is wrong, in their words. End with the overall note.

Act on the feedback only after the author confirms the summary. Say what you would change for each clip, and change it only on their yes. Each tag points at a cause to check first:

- `no-sound`, `wrong-sound`: the unit's or effect's sound data. `capture_clips` films the game's sound with the picture where the Host Adapter can. A clip muted on the page has no sound track, so the tag there says nothing about the data: film it again first.
- `marker-mismatch` (the marker doesn't match where the strike lands), `hit-after-dodge` (a unit that left the marker was hit): the attack's forecast, as the `forecast-attacks` skill says.
- `too-fast`, `too-slow`: the timing the clip shows, such as a windup or a move speed.
- `hard-to-read`: the clip's camera first (closer, another angle, follow the unit), then the telegraph itself.

A change is a new version for a next round: back to step 3, the same set, the next round's name, and this round as `previous`. A change to a clip's camera or timing in the spec makes a version too. Keep the clip's label, so its feedback follows it.

When the author says the set is finished, ask which version to keep. "No change" keeps `before`. Merge the kept version's branch into the Workspace's branch with the author's OK, compile in place if the change is in the Blueprint or a Mod, commit, and delete the set's `clip/<set>-…` branches, as the `still-review` skill's step 6 says.

Done when the feedback is recorded and the author has confirmed the summary, and, once the set is finished, the kept version is merged and committed and the set's branches are gone.
