---
"sc2-adjutant-claude-plugin": minor
---

**Clips in a test map.** A `build_test_map` spec can now list `clips`: things to set off and film, each with what to expect, how long it runs and where the camera looks, and it can reuse a Debug Menu button. The build then also writes a clip copy of the test map, whose Clip Run plays the clips one after another with the Debug Menu hidden, ready for a capture to film. The test map you play keeps its Debug Menu as before. ([#225](https://github.com/TeamAntioch/sc2-adjutant/pull/225))
