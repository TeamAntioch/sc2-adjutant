---
"sc2-adjutant-claude-plugin": minor
---

**Review a test map's clips on a page.** The new `build_clip_review` tool turns `capture_clips` folders into a Clip Review page: one card per clip, with a muted, looping video for each version of the map side by side, matched by the clip's label. On each card you give a verdict (good or needs work, or with several versions the best one), tags such as "too fast" or "hit after dodge", and a note. A version without a clip's video shows a gap that says why. `record_clip_feedback` saves your verdicts for the next round, which shows them under each clip. ([#228](https://github.com/TeamAntioch/sc2-adjutant/pull/228))
