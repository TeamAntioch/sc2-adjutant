---
"sc2-adjutant-claude-plugin": patch
---

A compile now refuses two sources writing the same catalog entry, naming both ("… is written by A and by B: an entry has one writer"); before, two Mechanics writing one entry put it in the map twice. A Mechanic may now add entries to a catalog file the compile also writes. ([#263](https://github.com/TeamAntioch/sc2-adjutant/pull/263))
