// The Debug Menu's Galaxy: a floating panel in a test map with a button per thing to try, each with
// a tooltip that says what it does, in place of chat commands. Written by build-test-map.ts into a
// test map's custom script, never into a Mission's own package.

import { z } from "zod";

/** Text the panel shows: one line, and no markup, which Galaxy's text would read as style tags. */
const shown = (max: number) =>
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
/** What the collapsed panel is wide and high. */
const [TAB_W, TAB_H] = [190, 90];

type Row = { readonly heading: string } | { readonly button: number };

/** The buttons in menu order: the ones without a group first, then each group's together, in the order the groups appear. */
export function orderedButtons(buttons: readonly DebugButton[]): DebugButton[] {
  const groups = [undefined, ...new Set(buttons.map((button) => button.group).filter((group) => group !== undefined))];
  return groups.flatMap((group) => buttons.filter((button) => button.group === group));
}

/** The panel's columns of rows: a heading before each group, never left alone at a column's foot. */
export function menuColumns(buttons: readonly DebugButton[]): Row[][] {
  const columns: Row[][] = [[]];
  let group: string | undefined;
  orderedButtons(buttons).forEach((button, index) => {
    const rows: Row[] = button.group !== undefined && button.group !== group ? [{ heading: button.group }, { button: index }] : [{ button: index }];
    group = button.group;
    if (columns.at(-1)!.length + rows.length > MAX_ROWS) columns.push([]);
    columns.at(-1)!.push(...rows);
  });
  if (columns.length > MAX_COLUMNS) throw new Error(`The Debug Menu has more buttons than the screen has room for (${MAX_COLUMNS} columns of ${MAX_ROWS} rows, its headings counted): split the test in two`);
  return columns;
}

/** A Galaxy string literal. */
const literal = (text: string): string => `"${text.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
/** Galaxy statements, ended as Galaxy needs them. */
const statements = (code: string): string => (/[;}]$/.test(code) ? code : `${code};`);

/**
 * The menu as Galaxy. `triggerVariable` gives the Galaxy variable of a trigger the map has, by its
 * Editor name. Each button's `run` goes in a function of its own, so its local variables can be
 * declared there, and runs as a trigger nothing waits on.
 */
export function debugMenuScript(menu: DebugMenu, triggerVariable: (name: string) => string): string {
  const buttons = orderedButtons(menu.buttons);
  const columns = menuColumns(menu.buttons);
  const width = 2 * PAD + COLUMN * columns.length;
  const height = TITLE + ROW * Math.max(...columns.map((column) => column.length)) + BUTTON + 2 * PAD;
  const anchor = menu.side === "left" ? "c_anchorTopLeft" : "c_anchorTopRight";
  const count = buttons.length;
  const rows = columns.flatMap((column, x) =>
    column.map((row, y) => {
      const at = `${PAD + COLUMN * x}, ${TITLE + ROW * y}`;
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

void DebugMenu_Open (bool open) {
    DialogSetVisible(dbgm_panel, PlayerGroupAll(), open);
    DialogSetVisible(dbgm_tab, PlayerGroupAll(), !open);
}

bool DebugMenu_Click (bool testConds, bool runActions) {
    int control = EventDialogControl();
    int i;
    if (control == dbgm_hide) { DebugMenu_Open(false); return true; }
    if (control == dbgm_show) { DebugMenu_Open(true); return true; }
    for (i = 0; i < ${count}; i += 1) {
        if (control == dbgm_button[i]) { TriggerExecute(dbgm_run[i], true, false); return true; }
    }
    return true;
}

bool DebugMenu_Start (bool testConds, bool runActions) {
    trigger t;
    dbgm_panel = DialogCreate(${width}, ${height}, ${anchor}, ${OFFSET_X}, ${OFFSET_Y}, false);
    DialogSetTitle(dbgm_panel, StringToText(${literal(menu.title)}));
    dbgm_tab = DialogCreate(${TAB_W}, ${TAB_H}, ${anchor}, ${OFFSET_X}, ${OFFSET_Y}, false);
${rows.join("\n")}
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
