---
"sc2-adjutant-claude-plugin": minor
---

**Every game model's animations are recorded.** A Cinematic can now cast any of the game's models as a speaker, with no recording first: sc2-adjutant has the animations of all 13,351 models a Mission on Void Story can load, where it had 68. Set pieces such as units, fires and shield domes loop their Stand at its real length, and `check` catches an animation a model doesn't have. If your Workspace recorded a game model itself, `check` now says so: drop that entry from `model-anims.json`, since your copy replaces the new one.

Six models had wrong animations and are corrected. `SMMarine01`, `SMX3_FirstOfficer` and `Zealot_Purifier` listed some that belong to other models (such as `SMMarine01`'s `Talk B`), so `check` now refuses those in a Cinematic. `Hydralisk`, `Roach` and `Zergling` gain the ones they lacked. The note that a cast model has no Model Guide now skips models that only play, such as smoke. The animation testbed checks a stock unit's animations against its model's own ([#296](https://github.com/TeamAntioch/sc2-adjutant/pull/296)).
