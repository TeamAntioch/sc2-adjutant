---
"sc2-adjutant-claude-plugin": patch
---

**capture_clips says up front when this machine's Host Adapter can't film.** On a Host Adapter that can take in-game frames but not record video (the Windows one), `capture_clips` and `effect-tour --video` are refused at once, naming the Host Adapter that can (the macOS one), instead of running the whole test and finding nothing recorded. ([#262](https://github.com/TeamAntioch/sc2-adjutant/pull/262))
