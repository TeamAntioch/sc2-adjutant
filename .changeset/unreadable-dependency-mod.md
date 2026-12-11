---
"sc2-adjutant-claude-plugin": patch
---

`compile_mod`, `index_mod_doodads` and the other tools that look for a file in the mod packages a mod loads now stop and say why when one of those packages is a Workspace mod whose Mod Blueprint they can't read ([#231](https://github.com/TeamAntioch/sc2-adjutant/pull/231)). They used to leave that mod out without a word, so a model in the Asset Mod was reported missing from a list of packages that didn't include the Asset Mod. That happened when an MCP server started before an update read a Blueprint that used something new in the update; the message now says to restart the server.
