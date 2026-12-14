---
"sc2-adjutant-claude-plugin": patch
---

**`npm run compile-map` refuses a map the Editor has open, and takes `--refresh`.** Like `compile_map`, it writes nothing while the Editor has the Mission's map open, and with `--refresh` it closes the map in the Editor (never saving it), compiles, and opens it again. A Kept edit from another session that starts during a compile now waits for the compile to finish, instead of writing in the middle of it, and so does a `build_test_map` writing the same test map; requests from one session run in the order they were made. If the Editor opens the map while `test_mission` waits its turn, it hands the step to you as it does when the map was open from the start. ([#256](https://github.com/TeamAntioch/sc2-adjutant/pull/256))
