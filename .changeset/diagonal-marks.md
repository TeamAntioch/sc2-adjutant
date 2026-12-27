---
"sc2-adjutant-claude-plugin": minor
---

**Diagonal and pen Marks.** A Still Review page's frame viewer now has a tool palette with three ways to mark a place: Straight (S), the rectangle it had; Diagonal (D), a rectangle at any angle, dragged along one side of the place and then out to its other side; and Pen (P), any shape, clicked corner by corner. Claude gets the ground inside the shape you drew, not the box round it, and `paint_region` takes the same shape as `frame`'s new `corners` ([#300](https://github.com/TeamAntioch/sc2-adjutant/pull/300)).
