---
"sc2-adjutant-claude-plugin": minor
---

**Hold a Kept doodad's height.** When a Generating Zone raises or lowers the ground, the Kept doodads on it move with it. A Zone can now list some to stay at their height, by Editor Id, such as road pieces a raised step should cover: `"holdDoodads": [412, 413]`. It works in an in-place compile and in a compiled copy ([#311](https://github.com/TeamAntioch/sc2-adjutant/issues/311)).
