---
"sc2-adjutant-claude-plugin": minor
---

**Unexplored Areas on a Mission with Kept terrain.** A Blueprint's `unexploredAreas` is now written into an imported map's own MapInfo, in place and in a compiled copy, where it used to be a hand edit in the Editor's Map Options. The first compile that replaces the map's setting says so, and dropping the field puts it back. Change it in the Editor afterwards and the compile stops, for you to sync, keep or discard. A Blueprint that doesn't set it leaves the map's own alone ([#314](https://github.com/TeamAntioch/sc2-adjutant/pull/314)).
