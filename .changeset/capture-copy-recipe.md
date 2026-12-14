---
"sc2-adjutant-claude-plugin": patch
---

**Every capture builds its copy one way.** The Editor Broker now makes each capture's copy of a map itself, as the Editor is ready for it, whether the capture runs a generated camera tour or the map's own script. `capture_clips` no longer leaves a copy behind when a clip list is empty, and an effect-tour batch's map is no longer rewritten each time it is filmed. ([#257](https://github.com/TeamAntioch/sc2-adjutant/pull/257))
