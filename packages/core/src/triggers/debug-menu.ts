// The Debug Menu's Galaxy: a floating panel in a test map with a button per thing to try, each with
// a tooltip that says what it does, in place of chat commands. Written by build-test-map.ts into a
// test map's custom script, never into a Mission's own package.

import { z } from "zod";

/** Text the panel shows: one line, and no markup, which Galaxy's text would read as style tags. */
export const shown = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(/^[^<>\r\n\t]*$/, "one line, without < or >");
/** A Galaxy identifier. */
const identifier = z.string().regex(/^[A-Za-z]\w*$/, "a Galaxy identifier");

export const DebugButtonSchema = z
  .strictObject({
    label: shown(24).describe("The button's text: a word or two"),
    description: shown(400).describe("What pressing it does and what to expect, shown when the mouse is over it"),
    group: shown(24).optional().describe("A heading the button goes under; buttons with the same group go together"),
    run: z.string().trim().min(1).optional().describe("Galaxy statements the button runs, such as Test_Spawn(3); it runs in a trigger of its own, so it may Wait"),
    trigger: shown(120).optional().describe("The Editor's name of a trigger already in the map, which the button runs, checking its conditions. Its event responses are empty"),
  })
  .refine((button) => (button.run === undefined) !== (button.trigger === undefined), "a button has run or trigger, one of them");

export const DebugMenuSchema = z.strictObject({
  title: shown(32).describe("What is being tested"),
  side: z.enum(["left", "right"]).default("right").describe("The side of the screen the panel floats at"),
  buttons: z.array(DebugButtonSchema).min(1),
  dropdowns: z.array(shown(24)).optional().describe("The groups shown as dropdowns: the group's name is one button, which opens a list of the group's buttons beside the panel. Picking one runs it and closes the list. Other groups keep a heading with their buttons under it"),
});

export type DebugButton = z.infer<typeof DebugButtonSchema>;
export type DebugMenu = z.infer<typeof DebugMenuSchema>;
export { identifier as GalaxyIdentifierSchema };

/** The menu's init function, called from the custom script's. */
export const DEBUG_MENU_INIT = "DebugMenu_Init";

// The panel's layout, in the dialog's units (the screen is 1200 high at any resolution). It has to
// fit between the resource bar and the console.
const [PAD, TITLE, COLUMN, ROW, BUTTON] = [30, 70, 230, 44, 40];
const [OFFSET_X, OFFSET_Y] = [20, 100];
const [MAX_ROWS, MAX_COLUMNS] = [15, 4];
/** What each line of a wrapped title after the first adds to the panel (about 31, from a screenshot). */
const TITLE_LINE = 34;
/** What the collapsed panel is wide and high. */
const [TAB_W, TAB_H] = [190, 90];
/** A dropdown's list: its gap from the panel, the most options it has room for, and the lowest its bottom edge goes, above the menu bar (at about 878). */
const [LIST_GAP, MAX_OPTIONS, LIST_BOTTOM] = [10, 15, 870];

type Row = { readonly heading: string } | { readonly button: number } | { readonly dropdown: string };

/** The buttons in menu order: the ones without a group first, then each group's together, in the order the groups appear. */
export function orderedButtons(buttons: readonly DebugButton[]): DebugButton[] {
  const groups = [undefined, ...new Set(buttons.map((button) => button.group).filter((group) => group !== undefined))];
  return groups.flatMap((group) => buttons.filter((button) => button.group === group));
}

/** The panel's columns of rows: one row for a dropdown, and a heading before any other group, never left alone at a column's foot. */
export function menuColumns(buttons: readonly DebugButton[], dropdowns: readonly string[] = [], maxRows = MAX_ROWS): Row[][] {
  const columns: Row[][] = [[]];
  let group: string | undefined;
  orderedButtons(buttons).forEach((button, index) => {
    const first = button.group !== undefined && button.group !== group;
    const dropdown = button.group !== undefined && dropdowns.includes(button.group);
    group = button.group;
    if (dropdown && !first) return;
    const rows: Row[] = dropdown ? [{ dropdown: button.group! }] : first ? [{ heading: button.group! }, { button: index }] : [{ button: index }];
    if (columns.at(-1)!.length + rows.length > maxRows) columns.push([]);
    columns.at(-1)!.push(...rows);
  });
  if (columns.length > MAX_COLUMNS) throw new Error(`The Debug Menu has more buttons than the screen has room for (${MAX_COLUMNS} columns of ${MAX_ROWS} rows, its headings counted): split the test in two`);
  return columns;
}

/** A title letter's width, rounded up from screenshots of the dialog's title font: the game has no way to measure text. */
const letterWidth = (letter: string): number => (/[A-Zmw]/.test(letter) ? 27 : /[fjrt]/.test(letter) ? 14 : /[ il.,:;'!|]/.test(letter) ? 11 : 21);

/** How many lines the title is taken to wrap to on a panel of this many columns. */
export function titleLines(title: string, columns: number): number {
  const room = COLUMN * columns;
  const wide = (text: string) => [...text].reduce((sum, letter) => sum + letterWidth(letter), 0);
  let [lines, used] = [1, 0];
  for (const word of title.split(/\s+/)) {
    const width = wide(word);
    if (used > 0 && used + wide(" ") + width <= room) used += wide(" ") + width;
    else {
      // A word too long for a line of its own is broken over several.
      lines += (used > 0 ? 1 : 0) + Math.ceil(width / room) - 1;
      used = Math.min(width, room);
    }
  }
  return lines;
}

/** The panel's columns and how much of it the title takes: a title of several lines leaves room for fewer rows. */
function panelLayout(menu: DebugMenu): { columns: Row[][]; titleHeight: number } {
  const extra = (columns: Row[][]) => TITLE_LINE * (titleLines(menu.title, columns.length) - 1);
  let columns = menuColumns(menu.buttons, menu.dropdowns);
  const maxRows = MAX_ROWS - Math.ceil(extra(columns) / ROW);
  if (columns.some((rows) => rows.length > maxRows)) columns = menuColumns(menu.buttons, menu.dropdowns, maxRows);
  return { columns, titleHeight: TITLE + extra(columns) };
}

type List = { readonly name: string; readonly options: readonly number[]; readonly column: number; readonly row: number };

/** The dropdowns in menu order, with where each one's button is and the buttons its list holds; throws if the menu's dropdowns can't be made. */
function dropdownLists(menu: DebugMenu, buttons: readonly DebugButton[], columns: readonly Row[][]): List[] {
  const unknown = (menu.dropdowns ?? []).filter((name) => !buttons.some((button) => button.group === name));
  if (unknown.length > 0) throw new Error(`No button's group is ${unknown.join(", ")}, which dropdowns names`);
  return columns.flatMap((rows, column) =>
    rows.flatMap((each, row) => {
      if (!("dropdown" in each)) return [];
      const options = buttons.flatMap((button, index) => (button.group === each.dropdown ? [index] : []));
      if (options.length > MAX_OPTIONS) throw new Error(`The dropdown ${each.dropdown} has ${options.length} options and room for ${MAX_OPTIONS}: split the group in two`);
      return [{ name: each.dropdown, options, column, row }];
    }),
  );
}

/** A Galaxy string literal. */
export const literal = (text: string): string => `"${text.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
/** Galaxy statements, ended as Galaxy needs them. */
export const statements = (code: string): string => (/[;}]$/.test(code) ? code : `${code};`);

/**
 * The menu as Galaxy. `triggerVariable` gives the Galaxy variable of a trigger the map has, by its
 * Editor name. Each button's `run` goes in a function of its own, so its local variables can be
 * declared there, and runs as a trigger nothing waits on.
 */
export function debugMenuScript(menu: DebugMenu, triggerVariable: (name: string) => string): string {
  const buttons = orderedButtons(menu.buttons);
  const { columns, titleHeight } = panelLayout(menu);
  const lists = dropdownLists(menu, buttons, columns);
  const width = 2 * PAD + COLUMN * columns.length;
  const height = titleHeight + ROW * Math.max(...columns.map((column) => column.length)) + BUTTON + 2 * PAD;
  const anchor = menu.side === "left" ? "c_anchorTopLeft" : "c_anchorTopRight";
  const count = buttons.length;
  const closed = (name: string) => `+ ${name}`;
  const headTip = (name: string) => `Opens or closes a list: ${buttons.filter((button) => button.group === name).map((button) => button.label).join(", ")}.`;
  // Beside the panel, where it covers none of the panel's buttons and nothing depends on which dialog draws on top.
  const listRows = lists.flatMap(({ options, row }, list) => {
    const listHeight = 2 * PAD + ROW * options.length;
    const y = Math.max(OFFSET_Y, Math.min(OFFSET_Y + titleHeight + ROW * row - PAD, LIST_BOTTOM - listHeight));
    return [
      `    dbgm_list[${list}] = DialogCreate(${2 * PAD + COLUMN - 10}, ${listHeight}, ${anchor}, ${OFFSET_X + width + LIST_GAP}, ${y}, false);`,
      ...options.map((index, at) => `    dbgm_button[${index}] = DebugMenu_Button(dbgm_list[${list}], ${literal(buttons[index]!.label)}, ${literal(buttons[index]!.description)}, ${COLUMN - 10}, ${PAD}, ${PAD + ROW * at});`),
    ];
  });
  const when = (lines: string) => (lists.length > 0 ? lines : "");
  const rows = columns.flatMap((column, x) =>
    column.map((row, y) => {
      const at = `${PAD + COLUMN * x}, ${titleHeight + ROW * y}`;
      if ("dropdown" in row) return `    dbgm_head[${lists.findIndex((list) => list.name === row.dropdown)}] = DebugMenu_Button(dbgm_panel, ${literal(closed(row.dropdown))}, ${literal(headTip(row.dropdown))}, ${COLUMN - 10}, ${at});`;
      if ("heading" in row) return `    DebugMenu_Heading(${literal(row.heading)}, ${at});`;
      const button = buttons[row.button]!;
      return `    dbgm_button[${row.button}] = DebugMenu_Button(dbgm_panel, ${literal(button.label)}, ${literal(button.description)}, ${COLUMN - 10}, ${at});`;
    }),
  );
  return `// Debug Menu: a button per thing to try. Hover over one to see what it does.
int dbgm_panel;
int dbgm_tab;
int dbgm_hide;
int dbgm_show;
int[${count}] dbgm_button;
trigger[${count}] dbgm_run;
${when(`int[${lists.length}] dbgm_head;
int[${lists.length}] dbgm_list;
int dbgm_open = -1;
`)}
${buttons
  .map(
    (button, index) => `bool DebugMenu_Run${index} (bool testConds, bool runActions) {
${(button.run !== undefined ? statements(button.run) : `TriggerExecute(${triggerVariable(button.trigger!)}, true, false);`)
  .split("\n")
  .map((line) => `    ${line}`)
  .join("\n")}
    return true;
}
`,
  )
  .join("\n")}
void DebugMenu_Text (int control, int property, string s) {
    DialogControlSetPropertyAsText(control, property, PlayerGroupAll(), StringToText(s));
}

int DebugMenu_Button (int dialog, string label, string description, int w, int x, int y) {
    int control = DialogControlCreate(dialog, c_triggerControlTypeButton);
    DialogControlSetSize(control, PlayerGroupAll(), w, ${BUTTON});
    DialogControlSetPosition(control, PlayerGroupAll(), c_anchorTopLeft, x, y);
    DebugMenu_Text(control, c_triggerControlPropertyText, label);
    DebugMenu_Text(control, c_triggerControlPropertyTooltip, description);
    return control;
}

void DebugMenu_Heading (string label, int x, int y) {
    int control = DialogControlCreate(dbgm_panel, c_triggerControlTypeLabel);
    DialogControlSetSize(control, PlayerGroupAll(), ${COLUMN - 10}, ${BUTTON - 12});
    DialogControlSetPosition(control, PlayerGroupAll(), c_anchorTopLeft, x, y + 12);
    DebugMenu_Text(control, c_triggerControlPropertyText, label);
}

${when(`void DebugMenu_ShowList (int list, string name, bool open) {
    DialogSetVisible(dbgm_list[list], PlayerGroupAll(), open);
    if (open) { DebugMenu_Text(dbgm_head[list], c_triggerControlPropertyText, "- " + name); }
    else { DebugMenu_Text(dbgm_head[list], c_triggerControlPropertyText, "+ " + name); }
}

// Opens one dropdown's list and closes the others; -1 closes them all.
void DebugMenu_OpenList (int list) {
    dbgm_open = list;
${lists.map(({ name }, list) => `    DebugMenu_ShowList(${list}, ${literal(name)}, list == ${list});`).join("\n")}
}

`)}void DebugMenu_Open (bool open) {
${when("    DebugMenu_OpenList(-1);\n")}    DialogSetVisible(dbgm_panel, PlayerGroupAll(), open);
    DialogSetVisible(dbgm_tab, PlayerGroupAll(), !open);
}

bool DebugMenu_Click (bool testConds, bool runActions) {
    int control = EventDialogControl();
    int i;
    if (control == dbgm_hide) { DebugMenu_Open(false); return true; }
    if (control == dbgm_show) { DebugMenu_Open(true); return true; }
    for (i = 0; i < ${count}; i += 1) {
        if (control == dbgm_button[i]) { ${when("DebugMenu_OpenList(-1); ")}TriggerExecute(dbgm_run[i], true, false); return true; }
    }
${when(`    for (i = 0; i < ${lists.length}; i += 1) {
        if (control == dbgm_head[i]) {
            if (dbgm_open == i) { DebugMenu_OpenList(-1); }
            else { DebugMenu_OpenList(i); }
            return true;
        }
    }
`)}    return true;
}

bool DebugMenu_Start (bool testConds, bool runActions) {
    trigger t;
    dbgm_panel = DialogCreate(${width}, ${height}, ${anchor}, ${OFFSET_X}, ${OFFSET_Y}, false);
    DialogSetTitle(dbgm_panel, StringToText(${literal(menu.title)}));
    dbgm_tab = DialogCreate(${TAB_W}, ${TAB_H}, ${anchor}, ${OFFSET_X}, ${OFFSET_Y}, false);
${[...rows, ...listRows].join("\n")}
    dbgm_hide = DebugMenu_Button(dbgm_panel, "Hide", "Folds this panel away. The Debug button brings it back.", 110, ${PAD}, ${height - PAD - BUTTON});
    dbgm_show = DebugMenu_Button(dbgm_tab, "Debug", "Shows the Debug Menu.", ${TAB_W - 50}, 25, 25);
${buttons.map((_, index) => `    dbgm_run[${index}] = TriggerCreate("DebugMenu_Run${index}");`).join("\n")}
    // Registered by event type: one registration for any type never fires.
    t = TriggerCreate("DebugMenu_Click");
    TriggerAddEventDialogControl(t, c_playerAny, c_invalidDialogControlId, c_triggerControlEventTypeClick);
    DebugMenu_Open(true);
    return true;
}

void ${DEBUG_MENU_INIT} () {
    TriggerAddEventMapInit(TriggerCreate("DebugMenu_Start"));
}`;
}
