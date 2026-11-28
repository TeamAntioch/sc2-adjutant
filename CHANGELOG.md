# Changelog

What changed for mappers in each release of sc2-adjutant. The plugin and the npm packages share one version. Changes waiting for the next release are in [.changeset/](https://github.com/TeamAntioch/sc2-adjutant/tree/main/.changeset), and each release writes its section here. To update, ask Claude to update sc2-adjutant (the update skill), and see [Releasing](https://github.com/TeamAntioch/sc2-adjutant/blob/main/docs/releasing.md) for how a release ships.

## 0.1.1 (2026-11-24)

### Features

- **Trigger conversion.** A Mission's Kept functions, globals, comments, Trigger Folders, records, custom script and presets convert to Blueprint files and compile back ([#22](https://github.com/TeamAntioch/sc2-adjutant/pull/22)). Every game library function writes back to the same bytes, or is refused for a known reason ([#12](https://github.com/TeamAntioch/sc2-adjutant/pull/12)).
- **The style-pack-builder skill**, from a mapper's own maps to their own Style Pack: scaffold the pack, study its Exemplar Maps, capture their places and report which habits they share against Blizzard's ([#38](https://github.com/TeamAntioch/sc2-adjutant/pull/38)).
- **Sound mixes.** A layered, timed mix plays as one actor, with a sound-mix skill ([#42](https://github.com/TeamAntioch/sc2-adjutant/pull/42)).
- **Bank fixtures.** `test_mission` can run from a saved campaign state, and `save_bank_fixture` saves one ([#74](https://github.com/TeamAntioch/sc2-adjutant/pull/74)). `test_mission` snapshots your banks around a run and reports what it changed ([#63](https://github.com/TeamAntioch/sc2-adjutant/pull/63)).
- After a run it started, a tool reads the game's logs against known-error lists ([#72](https://github.com/TeamAntioch/sc2-adjutant/pull/72)).
- Trigger changes show in the Editor's form, with the changed lines marked ([#65](https://github.com/TeamAntioch/sc2-adjutant/pull/65)).
- **Anim Testbed**, a bundled Utility that builds animation and sound test maps, with its page under Utilities ([#67](https://github.com/TeamAntioch/sc2-adjutant/pull/67)).
- Docs on authoring animations ([#60](https://github.com/TeamAntioch/sc2-adjutant/pull/60)), and engine facts and workflow rules that had lived in assistant memory ([#41](https://github.com/TeamAntioch/sc2-adjutant/pull/41)).
- The effect tour films each effect in game, as video for bursts a still misses ([#10](https://github.com/TeamAntioch/sc2-adjutant/pull/10), [#40](https://github.com/TeamAntioch/sc2-adjutant/pull/40)).

### Fixes

- A capture tour's no-stop clock restarts at each stop ([#20](https://github.com/TeamAntioch/sc2-adjutant/pull/20)).

## 0.1.0 (2026-11-23)

The first public release: the Claude Code plugin, its MCP server and the core packages, from co-designing a Mission to compiling its Map Package.
