---
"sc2-adjutant-claude-plugin": patch
---

**One watch for every Capture Tour.** Core now watches a Capture Tour on every Host Adapter, so `capture_shots` and the other captures take frames and drop late ones the same way on macOS and Windows. Shots and clips come out as before, and a macOS recording that never got its first frame now reads as no recording, not an "ffprobe gave no length" error. ([#255](https://github.com/TeamAntioch/sc2-adjutant/pull/255))
