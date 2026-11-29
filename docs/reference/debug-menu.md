# Debug Menus

A **Debug Menu** is a floating panel in a test map with a button per thing to try. Hovering over a button shows its description. It takes the place of chat commands in tests ([ADR-0030](../adr/0030-debug-menus-in-place-of-chat-commands.md)). `build_test_map`, or `npm run build-test-map -- <spec.json>`, builds a map with one from a spec file. The `debug-menu` skill says how to write a good one, and [tutorial 13](../../site/tutorials/13-debug-menu.mdx) builds one.

## The spec

Paths are relative to the spec file. Unknown fields are refused.

| Field | What it is |
|---|---|
| `title` | the panel's title, up to 32 characters |
| `base` | the Map Package to copy. Left out, the menu goes into `map` as it stands |
| `map` | the test map, a `.SC2Map` inside an `output/` folder by its real path. With `base`, anything there is replaced |
| `triggers` | `keep` (default): the map's triggers stay. `replace`: only the test's script and the menu run; the libraries the map's script includes are still loaded, and trigger libraries imported into the map are removed |
| `script` | a `.galaxy` file put before the menu's code |
| `init` | a function of `script`, with no parameters, called as the map initializes |
| `side` | `right` (default) or `left` |
| `dropdowns` | the names of the groups to show as dropdowns. Left out, every group is a heading with its buttons under it |
| `buttons` | in order; see below |

A button has a `label` (up to 24 characters), a `description` (up to 400), an optional `group`, and one of `run` (Galaxy statements) or `trigger` (the Editor name or Identifier of one of the map's triggers). Buttons without a group come first, then each group's under its heading. There is room for 4 columns of 15 rows.

## Dropdowns

A group named in `dropdowns` takes one row: a button with the group's name after a `+`. Pressing it opens the group's buttons in a list beside the panel and changes the `+` to a `-`. Pressing it again closes the list, and opening another dropdown closes this one. Picking an option runs it and closes the list. The dropdown goes on showing the group's name, not the last pick. A dropdown has room for 15 options. Each option shows its own description on hover, and the group's button lists its options.

## How it is built

The test's script, the menu (`packages/core/src/triggers/debug-menu.ts`) and one init function are a single Custom Script element, `E7720001`, in the copy's `Triggers` and compiled into its `MapScript.galaxy`. Building again replaces it. The test's own calls are checked as a compile checks a map's ([galaxy-natives.md](./galaxy-natives.md)). `init` is called straight after `InitLibs`, before the map's globals are set, so it should add a Map Initialization trigger and do its work there.

The panel is a plain dialog: no layout file, so it needs no mod. Each button's description is its control's Tooltip property, which is what Blizzard's Set Dialog Item Tooltip action sets. One trigger hears every click, registered for the Click event type with `c_invalidDialogControlId` ([editor-and-engine.md](./editor-and-engine.md), "Dialog control events"). It finds the button and runs that button's trigger, without waiting for it.

A dropdown isn't the engine's pulldown control: it is a button in the panel and a second dialog of buttons, hidden until it is opened. So an option is an ordinary button, whose click fires however often the same one is picked, and whose tooltip is its own. A pulldown's item has neither known ([editor-and-engine.md](./editor-and-engine.md), "Pulldown dialog controls"). The list is beside the panel, level with its group, so it never covers the panel and the order the two dialogs are drawn in doesn't matter. Its bottom edge goes no lower than 870 of the screen's 1200 units, which is above the menu bar (its top was at about 878 in a screenshot).

## Seen in the game

The author ran a seven-button map with three groups on the Mac on 2026-11-29 and approved it. A menu of 22 buttons in two columns (2026-11-29) drew both columns correctly, but covered about a fifth of the screen's width and most of its height above the console, overlapped the F3 hero button, and its bottom edge ran into the menu bar. Its layout was seen, not every button pressed.

Dropdowns (2026-11-29): the author ran two maps, one of four dropdowns on the right and one with a 15-option list and a low one on the left, with steps that covered opening and closing lists, descriptions, repeat picks, Hide, and lists near the bottom. They said everything was good but the title: "Dropdown edges" wrapped on a one-column panel and its second line lay over the heading below. The panel now leaves room for each line the title is taken to wrap to. The letters' widths are estimates from screenshots, rounded up, so a title near the limit may leave a blank line. The author then saw a 32-character title on a one-column panel and approved it.

Not tried yet: a button that runs one of the map's triggers.
