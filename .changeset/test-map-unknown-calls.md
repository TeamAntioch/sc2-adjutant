---
"sc2-adjutant-claude-plugin": patch
---

**Test maps that couldn't run are refused.** `build_test_map` now refuses a test whose code calls a function that doesn't exist, such as `ActorFromUnit`, or gives one the wrong number of arguments. The game would load that map with none of its triggers, often with nothing in its logs. The refusal lists each call with its line and the name you may have meant (`ActorScopeFromUnit`). `compile_map` and `check` no longer warn about real functions that the Editor's list leaves out. When a capture's clips are all missing because the run never started, `capture_clips` says the map script most likely didn't compile, and what to look for ([#291](https://github.com/TeamAntioch/sc2-adjutant/issues/291)).
