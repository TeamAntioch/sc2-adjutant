---
"sc2-adjutant-claude-plugin": patch
---

An Anchor, Zone or region name with a double quote, `&`, `<` or `>` in it no longer breaks the Map Package's `Objects` or `Regions` file ([#231](https://github.com/TeamAntioch/sc2-adjutant/pull/231)). The compile wrote such a name as it was, and the game, unable to read the file, dropped every placed object or region without a word. A compile now also refuses to write an `Objects` or `Regions` file that doesn't parse, saying where, and writes nothing.
