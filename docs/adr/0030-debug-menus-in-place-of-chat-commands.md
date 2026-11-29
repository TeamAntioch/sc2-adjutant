# Debug Menus in Place of Chat Commands

Test maps made in co-design sessions took chat commands: `-punch`, `-foe`, `-thugs 3`. The author had to type them, remember them, and print `-help` to learn what each did, and each test wrote its own dispatcher. The author asked on 2026-11-29 for a built-in debug menu instead. **A test map gets a Debug Menu, a floating panel with a button per thing to try and a description on hover, built by `build_test_map` from a spec file.** The `debug-menu` skill tells a session to use it and not to add chat commands.

## Considered Options

- **A Blueprint field (`tests.menu`).** Rejected: most of these tests aren't the Mission. They put a hero and a target on a Mission's terrain, often with data overrides, and come and go with one bug. ADR-0029 already keeps test-only content out of the Mission's package.
- **A Utility.** Rejected: a Workspace has to list a Utility, and this replaces a habit in every Workspace. It is part of testing a Mission, not an optional tool.
- **A UI Component in the Campaign Mod.** Rejected: it would need the mod compiled and loaded before a test could show a button, and a test map may depend on no mod.
- **GUI triggers, as a combat test copy's are (ADR-0029).** Rejected: the test's own code is Galaxy, the copy is thrown away, and nobody tunes the menu in the Trigger module. It is custom script in a test copy, as a capture tour is.
- **The description in a label at the panel's foot, set on mouse enter.** Kept in reserve: the control's own Tooltip property is simpler and shows beside the mouse.
- **Dropdowns as the engine's pulldown controls.** Rejected when dropdowns were added (2026-11-29): a pulldown's items can't have descriptions of their own, and nothing showed that picking the same item twice fires an event. A dropdown is a button that opens a list of buttons instead, for the groups the spec names; plain headings stay the default.

## Consequences

- The tool writes only inside an `output/` folder, checked by real path, and never changes the base map.
- A script that builds a test map of its own can have the menu added afterwards, by leaving `base` out.
- The anim testbed keeps its own dialog, which already has no commands to try things with beyond `-help`.
