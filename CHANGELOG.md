# Changelog

What changed for mappers in each release of sc2-adjutant. The plugin and the npm packages share one version. Changes waiting for the next release are in [.changeset/](https://github.com/TeamAntioch/sc2-adjutant/tree/main/.changeset), and each release writes its section here. To update, ask Claude to update sc2-adjutant (the update skill), and see [Releasing](https://github.com/TeamAntioch/sc2-adjutant/blob/main/docs/releasing.md) for how a release ships.

## 0.7.1 (2027-01-02)

### Fixes

- **A capture whose map script doesn't run stops after about a minute, not five or more (Mac).** When the game can't compile a map's script, it loads the map with none of its triggers, and Shots, clips and other captures used to film nothing until they timed out. `capture_clips` also says when the script did run but its first clip never began. `build_test_map` now refuses a test whose functions the map already defines, such as a map with a Debug Menu of its own, before anything is filmed ([#321](https://github.com/TeamAntioch/sc2-adjutant/pull/321)).
- **A hero moment's glaze comes off again.** The glaze that `ui.heroMoment`'s `glazeActor` puts on the hero now goes when the glow has faded. It used to stay on the hero for good. It goes at once rather than fading, since a glaze ignores the opacity a trigger sends it. Recompile the mod to get the fix.
- **A capture stops at once when the Mac's screen is locked.** No game can start then, and Shots, clips and other captures used to wait about 20 minutes before failing with "the game never started". A capture also stops if the screen locks or the display goes off before its game has started, and says what to do. Captures you queue before you leave are refused too once the screen has locked, so keep the display on for those (`caffeinate -d -t <seconds>`) ([#322](https://github.com/TeamAntioch/sc2-adjutant/pull/322)).
- A Mission's own `lights` show the colours you gave them. The compile wrote them without the game's base light as parent, and the game drew them with a dark red wash. Compile a Mission that has its own `lights` again to fix its map ([#317](https://github.com/TeamAntioch/sc2-adjutant/pull/317)).
- **The `forecast-attacks` skill's ranged units keep their distance.** Its recipes for holding at range, walking into range and backing off left out two details, so a unit built from them walked up to its target and past it. A unit you already built from them needs both: wrap its hold's `stop` in a set, and give its approach and back-off an `OffsetVectorStartLocation` of the target ([#323](https://github.com/TeamAntioch/sc2-adjutant/pull/323)).

## 0.7.0 (2026-12-28)

### Features

- **Clip Reviews show what needs you first.** After a set's first capture, Claude films only the clips a change should alter, once you OK the list (`build_test_map`'s new `film`). The review page puts those clips at the top and closes the rest under "Not expected to change", saying how many weren't filmed. `build_clip_review`'s new `changed` does the same when every clip was filmed ([#290](https://github.com/TeamAntioch/sc2-adjutant/pull/290)).
- **Diagonal and pen Marks.** A Still Review page's frame viewer now has a tool palette with three ways to mark a place: Straight (S), the rectangle it had; Diagonal (D), a rectangle at any angle, dragged along one side of the place and then out to its other side; and Pen (P), any shape, clicked corner by corner. Claude gets the ground inside the shape you drew, not the box round it, and `paint_region` takes the same shape as `frame`'s new `corners` ([#300](https://github.com/TeamAntioch/sc2-adjutant/pull/300)).
- **Hold a Kept doodad's height.** When a Generating Zone raises or lowers the ground, the Kept doodads on it move with it. A Zone can now list some to stay at their height, by Editor Id, such as road pieces a raised step should cover: `"holdDoodads": [412, 413]`. It works in an in-place compile and in a compiled copy ([#313](https://github.com/TeamAntioch/sc2-adjutant/pull/313)).
- **Unexplored Areas on a Mission with Kept terrain.** A Blueprint's `unexploredAreas` is now written into an imported map's own MapInfo, in place and in a compiled copy, where it used to be a hand edit in the Editor's Map Options. The first compile that replaces the map's setting says so, and dropping the field puts it back. Change it in the Editor afterwards and the compile stops, for you to sync, keep or discard. A Blueprint that doesn't set it leaves the map's own alone ([#314](https://github.com/TeamAntioch/sc2-adjutant/pull/314)).
- **Every game model's animations are recorded.** A Cinematic can now cast any of the game's models as a speaker, with no recording first: sc2-adjutant has the animations of all 13,351 models a Mission on Void Story can load, where it had 68. Set pieces such as units, fires and shield domes loop their Stand at its real length, and `check` catches an animation a model doesn't have. If your Workspace recorded a game model itself, `check` now says so: drop that entry from `model-anims.json`, since your copy replaces the new one.
  
  Six models had wrong animations and are corrected. `SMMarine01`, `SMX3_FirstOfficer` and `Zealot_Purifier` listed some that belong to other models (such as `SMMarine01`'s `Talk B`), so `check` now refuses those in a Cinematic. `Hydralisk`, `Roach` and `Zergling` gain the ones they lacked. The note that a cast model has no Model Guide now skips models that only play, such as smoke. The animation testbed checks a stock unit's animations against its model's own ([#296](https://github.com/TeamAntioch/sc2-adjutant/pull/296)).
- **Arrow keys on a Still Review page.** Left and Right now go to the Shot before or after, down the page or in a frame you've opened, and Up and Down go through an opened frame's versions. Moving in the frame viewer keeps the same version and the page's order, "Changed first" included, and closing it leaves the page at the Shot you reached. Pressing Enter on a frame now opens it; before, the same press closed it again ([#301](https://github.com/TeamAntioch/sc2-adjutant/pull/301)).
- **Still Review pages say why.** Under each changed frame, the page now prints what Claude meant to do there, and shows it beside the frame when you open it, so you can judge the change against its aim. `build_still_review` takes it as each version's `reasons`, by Shot, and `npm run still-review` as `--why <version>:<Shot>=<text>` ([#303](https://github.com/TeamAntioch/sc2-adjutant/pull/303)).

### Fixes

- **The Antioch Style Pack's Design Lessons are shorter, and follow its author's verdicts on 40 in-game frames.** Open ground is never plain, dark places always get a lighting pass, water is never a flat sheet, and each main area gets a flourish that's there only to be enjoyed. Every set piece starts from a one-line story, landmarks are built from several doodads by default, and snow has a lesson of its own (DL-20). Loose paving is small and sunk level with the floor, so a ruin's ground doesn't look uneven, and a waterfall lands in its pool. The evidence behind the lessons moved to its own document, `lessons-evidence` ([#307](https://github.com/TeamAntioch/sc2-adjutant/pull/307)).
- **Captures on a Mac leave you in the app you're using.** A capture starts its test game without bringing the Editor forward, and gives the front straight back when the Editor or the game takes it. Only closing the map still needs the Editor in front for a moment. Each capture also ends about 20 seconds sooner, and one whose game stops at Battle.net's sign-in page tries again instead of waiting five minutes for nothing ([#305](https://github.com/TeamAntioch/sc2-adjutant/pull/305)).
- On a Mac, a capture closes its map on the first try, so the Editor takes the front once at the end instead of twice. A map copy that couldn't be closed is closed before the next capture, on Mac and Windows, instead of staying open in the Editor. A Terrain window you had minimized is minimized again afterwards ([#308](https://github.com/TeamAntioch/sc2-adjutant/pull/308)).
- **No marker left behind by a dead attacker.** In the forecast-attacks recipe, a lobbed attack's circle now goes when the attacker dies or is staggered before it lets go of the shot. It used to stay on the ground for up to 5 seconds with nothing coming ([#298](https://github.com/TeamAntioch/sc2-adjutant/pull/298)).
- **Forecast attacks that feel different.** The forecast-attacks skill now asks, for each unit type, how its attack differs from every other's in shape, windup, marker model, sound and what the strike leaves behind, so no two unit types' attacks feel the same, and its test checks that each can be told apart before it lands ([#286](https://github.com/TeamAntioch/sc2-adjutant/pull/286)).
- On a Mac, a capture is no longer refused with "A game is running that this tool didn't start" because another command, such as a script waiting for the game to quit, mentions the game's file path ([#309](https://github.com/TeamAntioch/sc2-adjutant/pull/309)).
- **A Mark stays on the picture you drew it on.** On a Still Review page with several versions, a Mark drawn on one version's frame showed on every version's. It now shows on that frame alone, and the list under the Shot says which version each Mark is on. The marked frames Claude reads back are kept apart the same way, one per version, so a note on one version is never drawn on another's picture. The last round's Marks still show dashed on every version, to check whether each place was dealt with ([#306](https://github.com/TeamAntioch/sc2-adjutant/pull/306)).
- **Melee enemies wait their turn.** In the forecast-attacks recipe, melee enemies with no room to attack now hold a spot a few cells from the hero, facing them, with a slow sidestep now and then, where they used to run round in circles. One steps in when there is room, and an enemy that has struck backs out only when another is waiting for its place ([#297](https://github.com/TeamAntioch/sc2-adjutant/pull/297)).
- **Clips' sound stays with the picture on a Mac.** A clip's sound could play up to about two seconds early when the game had sent no sound for a while as it loaded: the recorder closed the gap, and everything after it moved up. It now fills the gap with silence ([#302](https://github.com/TeamAntioch/sc2-adjutant/pull/302)).
- Core records the Spectre's animations, so a Workspace no longer records them itself ([#293](https://github.com/TeamAntioch/sc2-adjutant/pull/293)).
- **Test maps build while the Editor is busy or open on other work.** When the Editor can't say which maps it has open, such as when it's too busy to answer, `build_test_map` now builds the test map and warns you instead of failing. It still refuses while the Editor has that same test map (or its clip copy) open, since rewriting an open map can crash the Editor, and with the new `refresh` option it closes the test map first (never one with unsaved changes) and opens it again on the new build. On a Mac, every tool's check for an open map now gives up after about 10 seconds instead of two minutes ([#288](https://github.com/TeamAntioch/sc2-adjutant/pull/288)).
- **Test maps that couldn't run are refused.** `build_test_map` now refuses a test whose code calls a function that doesn't exist, such as `ActorFromUnit`, or gives one the wrong number of arguments. The game would load that map with none of its triggers, often with nothing in its logs. The refusal lists each call with its line and the name you may have meant (`ActorScopeFromUnit`). `compile_map` and `check` no longer warn about real functions that the Editor's list leaves out. When a capture's clips are all missing because the run never started, `capture_clips` says the map script most likely didn't compile, and what to look for ([#295](https://github.com/TeamAntioch/sc2-adjutant/pull/295)).
- **Dark tones in model thumbnails on a Mac.** Shadows in rendered doodads and models no longer turn into black and coloured blotches. The model viewer has to be rebuilt to get this: run the macOS Host Adapter's `scripts/build-whiteoutflakes.sh` again (in a Workspace, under `node_modules/@team-antioch/sc2-adjutant-host-macos/`), which patches and rebuilds the viewer you have. `npm run thumbnails` then renders its doodads again by itself (`npm run catalog-sheets` updates their sheets), and `index-mod-doodads` does with `--force` ([#289](https://github.com/TeamAntioch/sc2-adjutant/pull/289)).
- **Building the Mac model viewer no longer needs Xcode's Metal toolchain.** The macOS Host Adapter's `scripts/build-whiteoutflakes.sh` stopped without that 840 MB download, though the viewer it builds never used it. Xcode itself is still needed ([#294](https://github.com/TeamAntioch/sc2-adjutant/pull/294)).

## 0.6.0 (2026-12-21)

### Features

- **Air units in the anim testbed.** A testbed spec's `new` unit can fly: `"fly": true` makes it an air unit at height 3.75, and `"fly": { "height": n }` at another height. A test script's `UnitSetPosition` can then put it over unpathable ground ([#284](https://github.com/TeamAntioch/sc2-adjutant/pull/284)).

## 0.5.1 (2026-12-19)

### Fixes

- An Anchor, Zone or region name with a double quote, `&`, `<` or `>` in it no longer breaks the Map Package's `Objects` or `Regions` file ([#231](https://github.com/TeamAntioch/sc2-adjutant/pull/231)). The compile wrote such a name as it was, and the game, unable to read the file, dropped every placed object or region without a word. A compile now also refuses to write an `Objects` or `Regions` file that doesn't parse, saying where, and writes nothing.
- **Gallery pictures come from screference.antioch.games.** The Doodad Finder, the Set Finder and `find_doodads` now link doodad, texture, cliff and set pictures from the mapping reference site instead of GitHub, so they keep showing once the pictures leave the site's repository. Six doodads whose picture names hold an apostrophe or a comma, among them the Xel'Naga temples and Zhakul'Das Temple, now show their gallery picture. ([#282](https://github.com/TeamAntioch/sc2-adjutant/pull/282))
- The Style Pack now says to hang a doodad Anchor at an absolute `position.z`, the floor's height plus the rise, with the flags `HeightOffset` and `HeightAbsolute` ([#231](https://github.com/TeamAntioch/sc2-adjutant/pull/231)). It used to say `HeightOffset` alone made z a height above the ground, but the game reads z as absolute either way, so a sign hung at z 2.2 that way ended up under the floor.
- `index_mod_doodads` now stops with the reason when a mod the Campaign Mod loads has a Mod Blueprint it can't read, as an MCP server older than the Blueprint couldn't ([#231](https://github.com/TeamAntioch/sc2-adjutant/pull/231)). It used to index without that mod, so a doodad whose model is in the Asset Mod was recorded as a game model with no file to draw. An unpictured doodad's note now names every file tried (`Microphone_Stand.m3 or Microphone_Stand_00.m3`) and the packages searched, not just the numbered file tried last.
- `compile_mod`, `index_mod_doodads` and the other tools that look for a file in the mod packages a mod loads now stop and say why when one of those packages is a Workspace mod whose Mod Blueprint they can't read ([#231](https://github.com/TeamAntioch/sc2-adjutant/pull/231)). They used to leave that mod out without a word, so a model in the Asset Mod was reported missing from a list of packages that didn't include the Asset Mod. That happened when an MCP server started before an update read a Blueprint that used something new in the update; the message now says to restart the server.

## 0.5.0 (2026-12-14)

### Features

- **Film a test map's clips.** The new `capture_clips` tool (and `npm run capture-clips`) plays a test map's clips in the game with the window recorded, then cuts one video per clip: a full-quality master and a small web copy with a poster frame, in a `clip-captures/<name>/` folder beside the test map. Its `clips.json` says what each clip is, and which ones were never reached or couldn't be cut. ([#226](https://github.com/TeamAntioch/sc2-adjutant/pull/226))
- **Have Claude film a test and bring you the clips.** The new `clip-review` skill runs a Clip Review from start to finish. It writes clips into a test map's spec, one for each thing to judge, with a separate clip for each way past an attack, such as walking out of it or standing in it. It tells you how long the filming takes and to leave the screen alone, publishes the page and reads your verdicts back, and turns them into the next version for round 2. The `debug-menu` skill now adds clips beside the buttons for a test you would only watch. A new tutorial, *Reviewing clips of a test*, films the Zergling rush from the Debug Menu tutorial and compares a closer camera in round 2. ([#229](https://github.com/TeamAntioch/sc2-adjutant/pull/229))
- **Review a test map's clips on a page.** The new `build_clip_review` tool turns `capture_clips` folders into a Clip Review page: one card per clip, with a muted, looping video for each version of the map side by side, matched by the clip's label. On each card you give a verdict (good or needs work, or with several versions the best one), tags such as "too fast" or "hit after dodge", and a note. A version without a clip's video shows a gap that says why. `record_clip_feedback` saves your verdicts for the next round, which shows them under each clip. ([#228](https://github.com/TeamAntioch/sc2-adjutant/pull/228))
- **Clips have the game's sound.** On macOS, `capture_clips` now records the game's sound along with its window, and keeps it in each clip and in the copy for the page. On the Clip Review page, a clip with sound plays unmuted, and Space plays a card's videos together with the sound of the first version that has it. A clip filmed without sound stays muted. The effect tour stays silent unless it asks for sound. ([#230](https://github.com/TeamAntioch/sc2-adjutant/pull/230))
- **Clips in a test map.** A `build_test_map` spec can now list `clips`: things to set off and film, each with what to expect, how long it runs and where the camera looks, and it can reuse a Debug Menu button. The build then also writes a clip copy of the test map, whose Clip Run plays the clips one after another with the Debug Menu hidden, ready for a capture to film. The test map you play keeps its Debug Menu as before. ([#225](https://github.com/TeamAntioch/sc2-adjutant/pull/225))

### Fixes

- **Every capture builds its copy one way.** The Editor Broker now makes each capture's copy of a map itself, as the Editor is ready for it, whether the capture runs a generated camera tour or the map's own script. `capture_clips` no longer leaves a copy behind when a clip list is empty, and an effect-tour batch's map is no longer rewritten each time it is filmed. ([#257](https://github.com/TeamAntioch/sc2-adjutant/pull/257))
- **One watch for every Capture Tour.** Core now watches a Capture Tour on every Host Adapter, so `capture_shots` and the other captures take frames and drop late ones the same way on macOS and Windows. Shots and clips come out as before, and a macOS recording that never got its first frame now reads as no recording, not an "ffprobe gave no length" error. ([#255](https://github.com/TeamAntioch/sc2-adjutant/pull/255))
- **`npm run compile-map` refuses a map the Editor has open, and takes `--refresh`.** Like `compile_map`, it writes nothing while the Editor has the Mission's map open, and with `--refresh` it closes the map in the Editor (never saving it), compiles, and opens it again. A Kept edit from another session that starts during a compile now waits for the compile to finish, instead of writing in the middle of it, and so does a `build_test_map` writing the same test map; requests from one session run in the order they were made. If the Editor opens the map while `test_mission` waits its turn, it hands the step to you as it does when the map was open from the start. ([#256](https://github.com/TeamAntioch/sc2-adjutant/pull/256))
- A compile now refuses two sources writing the same catalog entry, naming both ("… is written by A and by B: an entry has one writer"); before, two Mechanics writing one entry put it in the map twice. A Mechanic may now add entries to a catalog file the compile also writes. ([#263](https://github.com/TeamAntioch/sc2-adjutant/pull/263))
- `check` reports a call into the Campaign Mod's library from a map that doesn't load it, and `search_trigger_functions` says why it didn't search that library, as the compile already refused it. ([#253](https://github.com/TeamAntioch/sc2-adjutant/pull/253))
- **A quote in a trigger value is written as the Editor writes it.** A compiled trigger's value holding a `"` (a string, a game link, a file path) is now saved in the map's Triggers as `&quot;`, as the Editor saves one, where before it was left bare. The map plays as before. ([#267](https://github.com/TeamAntioch/sc2-adjutant/pull/267))
- **capture_clips says up front when this machine's Host Adapter can't film.** On a Host Adapter that can take in-game frames but not record video (the Windows one), `capture_clips` and `effect-tour --video` are refused at once, naming the Host Adapter that can (the macOS one), instead of running the whole test and finding nothing recorded. ([#262](https://github.com/TeamAntioch/sc2-adjutant/pull/262))
- **Every capture reports the game's crashes.** The effect tour, Exemplar captures (`capture_exemplar`), cinematic set captures and edited-area captures now read the game's logs after each tour and report any crash and each new error, as `capture_shots` and `capture_clips` already did. `npm run capture-shots` now leaves out the errors its Workspace and Mission list as known, as `capture_shots` does. ([#261](https://github.com/TeamAntioch/sc2-adjutant/pull/261))
- **A Still Review gives each Shot a verdict.** As in a Clip Review, a Still Review page now asks for a verdict on each Shot: the best version or no change, or, with one version, Good or Needs work, where before a one-version round had only a Best pick with nothing to choose between. Good is a verdict now, so it's no longer a tag. A round recorded before this still shows its picks in the next round. A page rebuilt over one from before this keeps the picks made on it, with one version a Good tag becoming the Good verdict. ([#254](https://github.com/TeamAntioch/sc2-adjutant/pull/254))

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
