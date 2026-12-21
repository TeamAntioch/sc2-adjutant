---
"sc2-adjutant-claude-plugin": minor
---

**Air units in the anim testbed.** A testbed spec's `new` unit can fly: `"fly": true` makes it an air unit at height 3.75, and `"fly": { "height": n }` at another height. A test script's `UnitSetPosition` can then put it over unpathable ground ([#284](https://github.com/TeamAntioch/sc2-adjutant/pull/284)).
