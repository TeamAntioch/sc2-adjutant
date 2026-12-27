---
"sc2-adjutant-claude-plugin": minor
---

**Still Review pages say why.** Under each changed frame, the page now prints what Claude meant to do there, and shows it beside the frame when you open it, so you can judge the change against its aim. `build_still_review` takes it as each version's `reasons`, by Shot, and `npm run still-review` as `--why <version>:<Shot>=<text>` ([#303](https://github.com/TeamAntioch/sc2-adjutant/pull/303)).
