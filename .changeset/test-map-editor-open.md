---
"sc2-adjutant-claude-plugin": patch
---

**Test maps build while the Editor is busy or open on other work.** When the Editor can't say which maps it has open, such as when it's too busy to answer, `build_test_map` now builds the test map and warns you instead of failing. It still refuses while the Editor has that same test map (or its clip copy) open, since rewriting an open map can crash the Editor, and with the new `refresh` option it closes the test map first (never one with unsaved changes) and opens it again on the new build. On a Mac, every tool's check for an open map now gives up after about 10 seconds instead of two minutes ([#288](https://github.com/TeamAntioch/sc2-adjutant/pull/288)).
