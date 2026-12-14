---
"sc2-adjutant-claude-plugin": patch
---

`index_mod_doodads` now stops with the reason when a mod the Campaign Mod loads has a Mod Blueprint it can't read, as an MCP server older than the Blueprint couldn't ([#231](https://github.com/TeamAntioch/sc2-adjutant/pull/231)). It used to index without that mod, so a doodad whose model is in the Asset Mod was recorded as a game model with no file to draw. An unpictured doodad's note now names every file tried (`Microphone_Stand.m3 or Microphone_Stand_00.m3`) and the packages searched, not just the numbered file tried last.
