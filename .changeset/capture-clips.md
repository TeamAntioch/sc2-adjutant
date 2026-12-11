---
"sc2-adjutant-claude-plugin": minor
---

**Film a test map's clips.** The new `capture_clips` tool (and `npm run capture-clips`) plays a test map's clips in the game with the window recorded, then cuts one video per clip: a full-quality master and a small web copy with a poster frame, in a `clip-captures/<name>/` folder beside the test map. Its `clips.json` says what each clip is, and which ones were never reached or couldn't be cut. ([#226](https://github.com/TeamAntioch/sc2-adjutant/pull/226))
