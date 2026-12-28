---
"sc2-adjutant-claude-plugin": patch
---

**A hero moment's glaze comes off again.** The glaze that `ui.heroMoment`'s `glazeActor` puts on the hero now goes when the glow has faded. It used to stay on the hero for good. It goes at once rather than fading, since a glaze ignores the opacity a trigger sends it. Recompile the mod to get the fix.
