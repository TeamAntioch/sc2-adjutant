---
"sc2-adjutant-claude-plugin": patch
---

- The effect tour never leaves a broken clip: one that can't be cut leaves no file, is named at the end of the run, and makes it exit 1. Running `recut`, `capture --video` or `pick` again cuts its batch again ([#178](https://github.com/TeamAntioch/sc2-adjutant/pull/178)).
