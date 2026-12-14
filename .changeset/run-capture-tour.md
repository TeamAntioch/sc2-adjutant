---
"sc2-adjutant-claude-plugin": patch
---

**Every capture reports the game's crashes.** The effect tour, Exemplar captures (`capture_exemplar`), cinematic set captures and edited-area captures now read the game's logs after each tour and report any crash and each new error, as `capture_shots` and `capture_clips` already did. `npm run capture-shots` now leaves out the errors its Workspace and Mission list as known, as `capture_shots` does. ([#261](https://github.com/TeamAntioch/sc2-adjutant/pull/261))
