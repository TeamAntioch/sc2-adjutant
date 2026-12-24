---
"sc2-adjutant-claude-plugin": patch
---

**Dark tones in model thumbnails on a Mac.** Shadows in rendered doodads and models no longer turn into black and coloured blotches. The model viewer has to be rebuilt to get this: run the macOS Host Adapter's `scripts/build-whiteoutflakes.sh` again (in a Workspace, under `node_modules/@team-antioch/sc2-adjutant-host-macos/`), which patches and rebuilds the viewer you have. `npm run thumbnails` then renders its doodads again by itself (`npm run catalog-sheets` updates their sheets), and `index-mod-doodads` does with `--force` ([#289](https://github.com/TeamAntioch/sc2-adjutant/pull/289)).
