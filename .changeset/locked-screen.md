---
"sc2-adjutant-claude-plugin": patch
---

**A capture stops at once when the Mac's screen is locked.** No game can start then, and Shots, clips and other captures used to wait about 20 minutes before failing with "the game never started". A capture also stops if the screen locks or the display goes off before its game has started, and says what to do. Captures you queue before you leave are refused too once the screen has locked, so keep the display on for those (`caffeinate -d -t <seconds>`) ([#322](https://github.com/TeamAntioch/sc2-adjutant/pull/322)).
