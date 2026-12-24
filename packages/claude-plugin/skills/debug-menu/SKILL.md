---
name: debug-menu
description: Gives an in-game test a Debug Menu, a floating panel with a button per thing to try and a description on hover, built into a test map with build_test_map. Use whenever a test needs the author to set something off in the game (spawn units, switch a weapon or upgrade, play an attack, change a setting, run a trigger), when making or changing any throwaway test map, when a test map has chat commands, or before adding a chat command such as -punch or -help, or a TriggerAddEventChatMessage, to any map.
---

**Test maps have buttons, not chat commands.** Never add a chat-message event to a test. Anything the author would have typed is a button on the Debug Menu, and what `-help` would have printed is the button's description. When you change a test map that already has chat commands, turn them into buttons first.

If `build_test_map` isn't among the sc2-adjutant server's tools, the Workspace's core is older than it: offer the `update` skill rather than falling back to chat commands.

## Build one

1. **Write the test's Galaxy**, if it needs any: a `.galaxy` file of functions, with one function that adds the test's Map Initialization trigger. Set up what every try needs there (the units, the camera, alliances, visibility). Make each thing to try a function. Print only what the author can't see, such as a damage number.
2. **Write the spec** beside it, in the Mission's folder (such as `missions/<id>/tests/punch/`), so the map can be rebuilt:

   ```json
   {
     "title": "Zergling rush",
     "base": "../../Ashfall-Relay.SC2Map",
     "map": "../../output/Rush.SC2Map",
     "triggers": "replace",
     "script": "rush.galaxy",
     "init": "Rush_Init",
     "buttons": [
       { "group": "Enemies", "label": "3 Zerglings", "description": "Spawns 3 Zerglings east of the Marine. Expect him to win.", "run": "Rush_Spawn(3)" },
       { "group": "Enemies", "label": "Clear", "description": "Removes every Zergling.", "run": "Rush_Clear()" }
     ]
   }
   ```

   Paths are relative to the spec. The test map must be inside an `output/` folder.
3. **Call `build_test_map`** with the spec, and `play: true` to run Test Document on it. The Editor can stay open, on the base map or anything else; only the test map itself (or its clip copy) must be closed there. When the build is refused because it is open, ask the author to close that map, or build again with `refresh: true` once they agree: it closes the map unless it has unsaved changes, and on a Mac brings the Editor to the front. Pass on a warning that the check couldn't tell what is open. A call to a function that doesn't exist, or with the wrong number of arguments, refuses the build: fix each one it lists. Check every warning about the test's functions before playing, since a name that doesn't exist stops the whole map script. If the map loads with no menu, the script didn't compile: look for a wrong argument type, a constant that doesn't exist or a syntax error, which the build can't see.
4. **Tell the author** how to open the map, if the tool couldn't (its `ComponentList.SC2Components`, not its folder), then which buttons to press, in order, and what to look for. Use the buttons' labels, with the dropdown for one in a list (`Enemies`, then `3 Zerglings`).

## Choices

- **`triggers`**: `replace` tests one thing on the map's terrain, with none of the Mission's triggers. `keep` (the default) plays the Mission with the menu over it.
- **`run` or `trigger`**: a button runs Galaxy statements, or one of the map's own triggers by its Editor name or Identifier. Each `run` is a function of its own and runs as a trigger, so it may declare locals and `Wait`. A trigger run this way has no event responses, and its conditions are checked, so one that reads its event needs a `run` instead.
- **A number the author would have typed** is a button per value worth trying (`1 Zergling`, `3 Zerglings`, `10 Zerglings`), or a pair that steps it up and down and prints it.
- **`dropdowns`**: the names of the groups to show as dropdowns, such as `"dropdowns": ["Enemies", "Damage"]`. Each is one row, and picking an option runs it and closes its list. Use them once the menu would be about ten buttons or more, so the panel stays small. Leave a group out, or a button without a group, for what the author presses over and over: a plain button is one press, an option is two. A dropdown has room for 15 options.
- **A toggle** is one button that flips it and prints the new state, or two buttons when the author will compare the two states.
- **`base` left out**: adds the menu to a test map another script has just built, such as one with data overrides. Run that script, then `build_test_map`. That map's `MapScript.galaxy` needs its Map Initialization section.
- **`side`**: `left` or `right` (the default). The panel's Hide button folds it away.

## Clips

A test whose steps are "set this off and watch" gets clips as well as buttons: the author judges the clips on a page, side by side across versions, and still has the buttons to try things by hand. Run the filming, the page and the feedback as the `clip-review` skill says, which also says how to write clips that each show one thing. Add `clips` to the spec: each is one thing to set off, in order, with what to expect.

```json
"clips": [
  { "label": "3 Zerglings", "description": "3 Zerglings run at the Marine. Expect him to win.",
    "setup": "Rush_Clear()", "button": "3 Zerglings", "seconds": 8,
    "camera": { "unit": "Marine", "distance": 18 } }
]
```

- **`setup`** runs before the clip starts and isn't filmed: reset what the clip needs, such as clearing the last clip's units.
- **`button`** runs what that Debug Menu button runs, by its label, or **`run`** gives Galaxy statements of its own. One of them.
- **`seconds`** is how long the clip runs once it starts, in real time. Leave room for the whole thing to play out: a `run` still waiting when it ends is stopped.
- **`camera`** is optional: `point` (`[x, y]` in cells) or `unit` (a unit type's id, whose first unit on the map the camera follows), with `distance`, `pitch` and `yaw`. Left out, the camera stays where the last clip left it.
- A clip's `label` and `description` follow the same rules as a button's.

`build_test_map` then also writes a **clip copy**, `<Name>-clips.SC2Map`, beside the test map, and the clip list, `<Name>-clips.json`. The clip copy's Clip Run hides the Debug Menu and plays each clip in turn, for a capture to film. With `film`, a list of labels, it plays only those clips. The test map the author plays has no Clip Run: its Debug Menu works as usual, so they can still try anything by hand. Never open the clip copy for the author.

## Descriptions

Say what the button does and what to expect if it works, such as `Sets the upgrade to 1. Expect 10 damage a hit.` A label is a word or two, up to 24 characters. A description is one line, up to 400. Neither may hold `<` or `>`. Group buttons by what they act on once there are more than about five. The screen has room for 4 columns of 15 rows, headings counted.

## When not to

To compare a unit's animations, sounds and effects, use the anim testbed, whose dialog does that. For a fight with a winner, declare a Combat Test. A menu the player sees in the finished Mission is a UI Component, not a Debug Menu.
