# Changelog

What changed for mappers in each release of sc2-adjutant. The plugin and the npm packages share one version. Changes waiting for the next release are in [.changeset/](https://github.com/TeamAntioch/sc2-adjutant/tree/main/.changeset), and each release writes its section here. To update, ask Claude to update sc2-adjutant (the update skill), and see [Releasing](https://github.com/TeamAntioch/sc2-adjutant/blob/main/docs/releasing.md) for how a release ships.

## 0.5.0 (2026-12-11)

### Features

- **Film a test map's clips.** The new `capture_clips` tool (and `npm run capture-clips`) plays a test map's clips in the game with the window recorded, then cuts one video per clip: a full-quality master and a small web copy with a poster frame, in a `clip-captures/<name>/` folder beside the test map. Its `clips.json` says what each clip is, and which ones were never reached or couldn't be cut. ([#226](https://github.com/TeamAntioch/sc2-adjutant/pull/226))
- **Have Claude film a test and bring you the clips.** The new `clip-review` skill runs a Clip Review from start to finish. It writes clips into a test map's spec, one for each thing to judge, with a separate clip for each way past an attack, such as walking out of it or standing in it. It tells you how long the filming takes and to leave the screen alone, publishes the page and reads your verdicts back, and turns them into the next version for round 2. The `debug-menu` skill now adds clips beside the buttons for a test you would only watch. A new tutorial, *Reviewing clips of a test*, films the Zergling rush from the Debug Menu tutorial and compares a closer camera in round 2. ([#229](https://github.com/TeamAntioch/sc2-adjutant/pull/229))
- **Review a test map's clips on a page.** The new `build_clip_review` tool turns `capture_clips` folders into a Clip Review page: one card per clip, with a muted, looping video for each version of the map side by side, matched by the clip's label. On each card you give a verdict (good or needs work, or with several versions the best one), tags such as "too fast" or "hit after dodge", and a note. A version without a clip's video shows a gap that says why. `record_clip_feedback` saves your verdicts for the next round, which shows them under each clip. ([#228](https://github.com/TeamAntioch/sc2-adjutant/pull/228))
- **Clips have the game's sound.** On macOS, `capture_clips` now records the game's sound along with its window, and keeps it in each clip and in the copy for the page. On the Clip Review page, a clip with sound plays unmuted, and Space plays a card's videos together with the sound of the first version that has it. A clip filmed without sound stays muted. The effect tour stays silent unless it asks for sound. ([#230](https://github.com/TeamAntioch/sc2-adjutant/pull/230))
- **Clips in a test map.** A `build_test_map` spec can now list `clips`: things to set off and film, each with what to expect, how long it runs and where the camera looks, and it can reuse a Debug Menu button. The build then also writes a clip copy of the test map, whose Clip Run plays the clips one after another with the Debug Menu hidden, ready for a capture to film. The test map you play keeps its Debug Menu as before. ([#225](https://github.com/TeamAntioch/sc2-adjutant/pull/225))

## 0.4.0 (2026-12-06)

### Features

- **Mossy stone in the Height Tuner.** A new variant, `fold-crush:25/40`, flips only the highest parts of a texture's height, so the ground under it grows in the gaps and as moss on the stones' tops ([#209](https://github.com/TeamAntioch/sc2-adjutant/pull/209)).
- **Mark places on a Still Review's frames.** Open a frame on the review page and drag a rectangle over a place, then say what to do there ("move this so it hugs the cliff", "add a construction site here"). Claude reads back each Mark with the ground it covers and a copy of the frame with your Marks drawn in, and the next round shows them dashed on its frames. The next round also shows how much each Shot changed since the last one, and its Changed first toggle sorts those Shots to the top. ([#213](https://github.com/TeamAntioch/sc2-adjutant/pull/213))
- **Tuned textures in your Missions.** A Height Tuner pick can now be used in a Campaign. The Asset Mod makes the tuned normal map on each machine with a new `height` step (`{ "derived": "height", "from": { "game": <stock normal map> }, "height": "fold-crush:25/40" }`), and the Campaign Mod declares the texture that names it. `tune.json` gives both, ready to paste. An Asset Mod's `game` file can now be any stock file, such as a terrain normal map, not only a model or a texture a model names; one that isn't a model is read with the CASC extractor `SC2_CASC_TOOL` names ([#211](https://github.com/TeamAntioch/sc2-adjutant/pull/211)).

### Fixes

- From a checkout of sc2-adjutant, the update skill, the server's messages, the `core_path` option and the install page now say to run `pnpm install`, which the checkout needs: `npm install` refuses to run there ([#212](https://github.com/TeamAntioch/sc2-adjutant/pull/212)).

## 0.3.1 (2026-11-30)

### Fixes

- The effect tour hides the Marine for missiles and models with ribbons, so it no longer stands in their way ([#207](https://github.com/TeamAntioch/sc2-adjutant/pull/207)).

## 0.3.0 (2026-11-29)

### Features

- The forecast-attacks skill builds overlapping melee forecasts: up to N windups on one target (2 by default), a gap between commits so hits with the same windup never land together, and a quiet after any strike. An attacker that dies or is staggered mid-windup frees its slot at once. With a new tutorial, *Forecast attacks in waves* ([#202](https://github.com/TeamAntioch/sc2-adjutant/pull/202)).
- **Debug Menus.** `build_test_map` builds a throwaway test map with a floating panel of buttons, each described on hover, in place of chat commands. The debug-menu skill says how, with a new tutorial, *A Debug Menu for a test* ([#205](https://github.com/TeamAntioch/sc2-adjutant/pull/205)).
- A Debug Menu's groups can be dropdowns: name them in the spec's `dropdowns`, and each is one button that opens its options in a list beside the panel, keeping a menu with many buttons small ([#206](https://github.com/TeamAntioch/sc2-adjutant/pull/206)).

### Fixes

- `effect-tour make --folder` takes `--placements`, a file that says where each model attaches and which are missiles or have ribbons, so imported ones move fast enough to trail ([#204](https://github.com/TeamAntioch/sc2-adjutant/pull/204)).

## 0.2.1 (2026-11-29)

### Fixes

- **Faster trigger writing.** Writing, rewriting and outlining a trigger read the libraries' presets and function names once, not on every write ([#179](https://github.com/TeamAntioch/sc2-adjutant/pull/179)).

## 0.2.0 (2026-11-28)

### Features

- **Enum names.** The Data Schema check refuses a mistyped enum name where the game's list of names is known, with the nearest ones, and warns where it may be incomplete. A Mod Blueprint that compiled with such a name may now be refused ([#188](https://github.com/TeamAntioch/sc2-adjutant/pull/188)).
- **Combat Tests.** A Blueprint can declare fights in `tests.combats`; `test_mission` with `combats` fights them in a test copy of the map and `combat_results` reads each one back. A tutorial shows how; not yet run in the game ([#187](https://github.com/TeamAntioch/sc2-adjutant/pull/187)).
- **Native-call check.** A compile and `check_workspace` warn of a call in a Mission's map script that names no known function or has the wrong number of arguments ([#184](https://github.com/TeamAntioch/sc2-adjutant/pull/184)).
- **Packed import.** `import_map` and `import_mod` take a packed `.SC2Map` or `.SC2Mod` as well as an unpacked one, and a tutorial shows how ([#186](https://github.com/TeamAntioch/sc2-adjutant/pull/186)).
- **Paint Regions.** A Blueprint can paint a texture into part of a Zone, a rectangle or a frame box, as blend weights or as a share of the area, and measure each region afterwards. The texture-sets skill covers them, with a new tutorial, *From a note to a Paint Region* ([#149](https://github.com/TeamAntioch/sc2-adjutant/pull/149)).
- **Still Review.** `shots_for_zones` picks a Shot for each Zone, and `build_still_review` checks a round's frames and builds its page. The still-review skill runs a round, with a new tutorial, *Reviewing stills in game* ([#131](https://github.com/TeamAntioch/sc2-adjutant/pull/131)).
- **The forecast-attacks skill**, for telegraphed attacks a target can walk out of ([#105](https://github.com/TeamAntioch/sc2-adjutant/pull/105)), with fixed-flight lobs and back-off ([#112](https://github.com/TeamAntioch/sc2-adjutant/pull/112)), and aimed and area kinds for fights beside AI-driven allies ([#156](https://github.com/TeamAntioch/sc2-adjutant/pull/156)).
- **Update checks.** A session warns when a newer release is out, and the update skill brings the plugin and the Workspace's core up to it ([#92](https://github.com/TeamAntioch/sc2-adjutant/pull/92)).
- **Recoloured models.** An Asset Mod Blueprint can make a recoloured copy of a stock model, for effects a texture swap can't change ([#110](https://github.com/TeamAntioch/sc2-adjutant/pull/110)).
- **Anim Testbed:** pick a unit, an action sequence and a variation ([#107](https://github.com/TeamAntioch/sc2-adjutant/pull/107)), lay out a variation on a timeline, tuned in the game and applied to the spec ([#152](https://github.com/TeamAntioch/sc2-adjutant/pull/152)), and give it move and voice elements ([#165](https://github.com/TeamAntioch/sc2-adjutant/pull/165)).
- **Height Tuner**, a bundled Utility and skill that tunes a terrain texture's height map in game: it builds a test map of height variants in strips and shows them on a Still Review page, with a new tutorial, *Tuning a texture's height* ([#161](https://github.com/TeamAntioch/sc2-adjutant/pull/161)).
- Core records the Zergling, Hydralisk, Roach and HotSRaptor animations, so a Workspace no longer records them itself ([#108](https://github.com/TeamAntioch/sc2-adjutant/pull/108)).
- `effect-tour capture --quit-other-games` quits games the tool didn't start, so a leftover one doesn't stop the capture ([#116](https://github.com/TeamAntioch/sc2-adjutant/pull/116), [#119](https://github.com/TeamAntioch/sc2-adjutant/pull/119)).
- A Mission Blueprint declares everything a Mod Blueprint can, so moving game data from a Mission to its Campaign Mod is moving its declaration ([#111](https://github.com/TeamAntioch/sc2-adjutant/pull/111)).
- Variety patches are painted as washes that fade in and overlap, not solid shapes with hard edges ([#117](https://github.com/TeamAntioch/sc2-adjutant/pull/117)).
- `study_exemplar` now requires the ids of the maps to study, and the style-pack-builder skill studies one map per call ([#94](https://github.com/TeamAntioch/sc2-adjutant/pull/94)).
- The effect tour attaches effects where the game does, plays a loop not named Stand, cuts each clip by phase and can re-cut a tour without the game ([#83](https://github.com/TeamAntioch/sc2-adjutant/pull/83), [#101](https://github.com/TeamAntioch/sc2-adjutant/pull/101), [#154](https://github.com/TeamAntioch/sc2-adjutant/pull/154)).
- **Refresh on Windows.** `compile_map`'s `refresh` closes a clean open map, compiles and opens it again on the Windows Host too; not yet run on a real Windows Editor. On both hosts, a map that refresh closed opens again when the compile doesn't run ([#185](https://github.com/TeamAntioch/sc2-adjutant/pull/185)).

### Fixes

- A capture drops a frame taken after its stop's hold, and reports it late ([#127](https://github.com/TeamAntioch/sc2-adjutant/pull/127)).
- The effect tour never leaves a broken clip: one that can't be cut leaves no file, is named at the end of the run, and makes it exit 1. Running `recut`, `capture --video` or `pick` again cuts its batch again ([#178](https://github.com/TeamAntioch/sc2-adjutant/pull/178)).
- On macOS, a capture opens its map copy by its folder ([#98](https://github.com/TeamAntioch/sc2-adjutant/pull/98)), and the host docs say how a locked screen or a stray game stops one ([#95](https://github.com/TeamAntioch/sc2-adjutant/pull/95), [#151](https://github.com/TeamAntioch/sc2-adjutant/pull/151)).
- The height-blending note matches what in-game tests show ([#163](https://github.com/TeamAntioch/sc2-adjutant/pull/163)).

## 0.1.1 (2026-11-24)

### Features

- **Trigger conversion.** A Mission's Kept functions, globals, comments, Trigger Folders, records, custom script and presets convert to Blueprint files and compile back ([#22](https://github.com/TeamAntioch/sc2-adjutant/pull/22)). Every game library function writes back to the same bytes, or is refused for a known reason ([#12](https://github.com/TeamAntioch/sc2-adjutant/pull/12)).
- **The style-pack-builder skill**, from a mapper's own maps to their own Style Pack: scaffold the pack, study its Exemplar Maps, capture their places and report which habits they share against Blizzard's ([#38](https://github.com/TeamAntioch/sc2-adjutant/pull/38)).
- **Sound mixes.** A layered, timed mix plays as one actor, with a sound-mix skill ([#42](https://github.com/TeamAntioch/sc2-adjutant/pull/42)).
- **Bank fixtures.** `test_mission` can run from a saved campaign state, and `save_bank_fixture` saves one ([#74](https://github.com/TeamAntioch/sc2-adjutant/pull/74)). `test_mission` snapshots your banks around a run and reports what it changed ([#63](https://github.com/TeamAntioch/sc2-adjutant/pull/63)).
- After a run it started, a tool reads the game's logs against known-error lists ([#72](https://github.com/TeamAntioch/sc2-adjutant/pull/72)).
- Trigger changes show in the Editor's form, with the changed lines marked ([#65](https://github.com/TeamAntioch/sc2-adjutant/pull/65)).
- **Anim Testbed**, a bundled Utility that builds animation and sound test maps, with its page under Utilities ([#67](https://github.com/TeamAntioch/sc2-adjutant/pull/67)).
- Docs on authoring animations ([#60](https://github.com/TeamAntioch/sc2-adjutant/pull/60)), and engine facts and workflow rules that had lived in assistant memory ([#41](https://github.com/TeamAntioch/sc2-adjutant/pull/41)).
- The effect tour films each effect in game, as video for bursts a still misses ([#10](https://github.com/TeamAntioch/sc2-adjutant/pull/10), [#40](https://github.com/TeamAntioch/sc2-adjutant/pull/40)).

### Fixes

- A capture tour's no-stop clock restarts at each stop ([#20](https://github.com/TeamAntioch/sc2-adjutant/pull/20)).

## 0.1.0 (2026-11-23)

The first public release: the Claude Code plugin, its MCP server and the core packages, from co-designing a Mission to compiling its Map Package.
