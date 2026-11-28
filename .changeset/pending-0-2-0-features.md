---
"sc2-adjutant-claude-plugin": minor
---

- **Paint Regions.** A Blueprint can paint a texture into part of a Zone, a rectangle or a frame box, as blend weights or as a share of the area, and measure each region afterwards. The texture-sets skill covers them, with a new tutorial, *From a note to a Paint Region* ([#149](https://github.com/TeamAntioch/sc2-adjutant/pull/149)).
- **Still Review.** `shots_for_zones` picks a Shot for each Zone, and `build_still_review` checks a round's frames and builds its page. The still-review skill runs a round, with a new tutorial, *Reviewing stills in game* ([#131](https://github.com/TeamAntioch/sc2-adjutant/pull/131)).
- **The forecast-attacks skill**, for telegraphed attacks a target can walk out of ([#105](https://github.com/TeamAntioch/sc2-adjutant/pull/105)), with fixed-flight lobs and back-off ([#112](https://github.com/TeamAntioch/sc2-adjutant/pull/112)), and aimed and area kinds for fights beside AI-driven allies ([#156](https://github.com/TeamAntioch/sc2-adjutant/pull/156)).
- **Update checks.** A session warns when a newer release is out, and the update skill brings the plugin and the Workspace's core up to it ([#92](https://github.com/TeamAntioch/sc2-adjutant/pull/92)).
- **Recoloured models.** An Asset Mod Blueprint can make a recoloured copy of a stock model, for effects a texture swap can't change ([#110](https://github.com/TeamAntioch/sc2-adjutant/pull/110)).
- **Anim Testbed:** pick a unit, a moment and a variation ([#107](https://github.com/TeamAntioch/sc2-adjutant/pull/107)), and lay out a moment on a timeline, tuned in the game and applied to the spec ([#152](https://github.com/TeamAntioch/sc2-adjutant/pull/152)).
- **Height Tuner**, a bundled Utility and skill that tunes a terrain texture's height map in game: it builds a test map of height variants in strips and shows them on a Still Review page, with a new tutorial, *Tuning a texture's height* ([#161](https://github.com/TeamAntioch/sc2-adjutant/pull/161)).
- Core records the Zergling, Hydralisk, Roach and HotSRaptor animations, so a Workspace no longer records them itself ([#108](https://github.com/TeamAntioch/sc2-adjutant/pull/108)).
- `--quit-other-games` quits games the tool didn't start before a capture ([#116](https://github.com/TeamAntioch/sc2-adjutant/pull/116), [#119](https://github.com/TeamAntioch/sc2-adjutant/pull/119)).
- A Mission Blueprint declares everything a Mod Blueprint can, so moving game data from a Mission to its Campaign Mod is moving its declaration ([#111](https://github.com/TeamAntioch/sc2-adjutant/pull/111)).
- Variety patches are painted as washes that fade in and overlap, not solid shapes with hard edges ([#117](https://github.com/TeamAntioch/sc2-adjutant/pull/117)).
- `study_exemplar` takes the ids of the maps to study, and the style-pack-builder skill studies one map per call ([#94](https://github.com/TeamAntioch/sc2-adjutant/pull/94)).
- The effect tour attaches effects where the game does, plays a loop not named Stand, cuts each clip by phase and can re-cut a tour without the game ([#83](https://github.com/TeamAntioch/sc2-adjutant/pull/83), [#101](https://github.com/TeamAntioch/sc2-adjutant/pull/101), [#154](https://github.com/TeamAntioch/sc2-adjutant/pull/154)).
