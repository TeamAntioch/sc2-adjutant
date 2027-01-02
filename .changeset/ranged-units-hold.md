---
"sc2-adjutant-claude-plugin": patch
---

**The `forecast-attacks` skill's ranged units keep their distance.** Its recipes for holding at range, walking into range and backing off left out two details, so a unit built from them walked up to its target and past it. A unit you already built from them needs both: wrap its hold's `stop` in a set, and give its approach and back-off an `OffsetVectorStartLocation` of the target ([#323](https://github.com/TeamAntioch/sc2-adjutant/pull/323)).
