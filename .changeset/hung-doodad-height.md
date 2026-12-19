---
"@team-antioch/sc2-adjutant-style-antioch": patch
---

The Style Pack now says to hang a doodad Anchor at an absolute `position.z`, the floor's height plus the rise, with the flags `HeightOffset` and `HeightAbsolute` ([#231](https://github.com/TeamAntioch/sc2-adjutant/pull/231)). It used to say `HeightOffset` alone made z a height above the ground, but the game reads z as absolute either way, so a sign hung at z 2.2 that way ended up under the floor.
