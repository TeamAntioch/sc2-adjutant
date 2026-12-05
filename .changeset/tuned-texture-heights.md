---
"sc2-adjutant-claude-plugin": minor
---

**Tuned textures in your Missions.** A Height Tuner pick can now be used in a Campaign. The Asset Mod makes the tuned normal map on each machine with a new `height` step (`{ "derived": "height", "from": { "game": <stock normal map> }, "height": "fold-crush:25/40" }`), and the Campaign Mod declares the texture that names it. `tune.json` gives both, ready to paste. An Asset Mod's `game` file can now be any stock file, such as a terrain normal map, not only a model or a texture a model names; one that isn't a model is read with the CASC extractor `SC2_CASC_TOOL` names ([#211](https://github.com/TeamAntioch/sc2-adjutant/pull/211)).
