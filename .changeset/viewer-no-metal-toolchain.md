---
"sc2-adjutant-claude-plugin": patch
---

**Building the Mac model viewer no longer needs Xcode's Metal toolchain.** The macOS Host Adapter's `scripts/build-whiteoutflakes.sh` stopped without that 840 MB download, though the viewer it builds never used it. Xcode itself is still needed ([#294](https://github.com/TeamAntioch/sc2-adjutant/pull/294)).
