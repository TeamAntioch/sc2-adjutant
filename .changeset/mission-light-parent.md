---
"sc2-adjutant-claude-plugin": patch
---

A Mission's own `lights` show the colours you gave them. The compile wrote them without the game's base light as parent, and the game drew them with a dark red wash. Compile a Mission that has its own `lights` again to fix its map ([#317](https://github.com/TeamAntioch/sc2-adjutant/pull/317)).
