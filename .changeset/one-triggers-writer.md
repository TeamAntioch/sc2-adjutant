---
"sc2-adjutant-claude-plugin": patch
---

**A quote in a trigger value is written as the Editor writes it.** A compiled trigger's value holding a `"` (a string, a game link, a file path) is now saved in the map's Triggers as `&quot;`, as the Editor saves one, where before it was left bare. The map plays as before. ([#267](https://github.com/TeamAntioch/sc2-adjutant/pull/267))
