---
"sc2-adjutant-claude-plugin": patch
---

**Clips' sound stays with the picture on a Mac.** A clip's sound could play up to about two seconds early when the game had sent no sound for a while as it loaded: the recorder closed the gap, and everything after it moved up. It now fills the gap with silence ([#302](https://github.com/TeamAntioch/sc2-adjutant/pull/302)).
