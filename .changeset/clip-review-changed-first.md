---
"sc2-adjutant-claude-plugin": minor
---

**Clip Reviews show what needs you first.** After a set's first capture, Claude films only the clips a change should alter, once you OK the list (`build_test_map`'s new `film`). The review page puts those clips at the top and closes the rest under "Not expected to change", saying how many weren't filmed. `build_clip_review`'s new `changed` does the same when every clip was filmed ([#290](https://github.com/TeamAntioch/sc2-adjutant/pull/290)).
