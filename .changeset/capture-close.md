---
"sc2-adjutant-claude-plugin": patch
---

On a Mac, a capture closes its map on the first try, so the Editor takes the front once at the end instead of twice. A map copy that couldn't be closed is closed before the next capture, on Mac and Windows, instead of staying open in the Editor. A Terrain window you had minimized is minimized again afterwards ([#308](https://github.com/TeamAntioch/sc2-adjutant/pull/308)).
