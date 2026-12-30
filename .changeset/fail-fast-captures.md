---
"sc2-adjutant-claude-plugin": patch
---

**A capture whose map script doesn't run stops after about a minute, not five or more (Mac).** When the game can't compile a map's script, it loads the map with none of its triggers, and Shots, clips and other captures used to film nothing until they timed out. `capture_clips` also says when the script did run but its first clip never began. `build_test_map` now refuses a test whose functions the map already defines, such as a map with a Debug Menu of its own, before anything is filmed ([#321](https://github.com/TeamAntioch/sc2-adjutant/pull/321)).
