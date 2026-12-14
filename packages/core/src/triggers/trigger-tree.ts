// A Triggers file's folder tree as the Editor's Trigger Editor shows it: Root, then each folder
// (Category) depth first, each with the items filed in it, named from TriggerStrings.

import { elementIdentifier, triggerStringNames } from "./trigger-script-names.js";
import { editorTriggerName } from "./trigger-model.js";

/** A trigger as the tree shows it: its Galaxy name where one can be known, its flags, and how many of its events are switched on. */
export type TreeTrigger = {
  /** gt_ and its Identifier, else its name's; undefined with neither. */
  readonly scriptName: string | undefined;
  readonly disabled: boolean;
  readonly initiallyOff: boolean;
  /** Its events whose calls aren't disabled. */
  readonly enabledEvents: number;
};

/** An item filed in a folder (a trigger, global, function, preset type, record …), by its element type and Id, with its name or its Id. */
export type TreeItem = { readonly type: string; readonly id: string; readonly name: string; readonly trigger?: TreeTrigger };

/** A folder of the tree, by the names of the folders down to it (Root: none), with the items it files other than folders, in order. */
export type TreeFolder = { readonly path: readonly string[]; readonly items: readonly TreeItem[] };

/** The folders of `triggersXml`, Root first, each before the folders it holds, named from `strings` (TriggerStrings). */
export function triggerTree(triggersXml: string, strings: string): TreeFolder[] {
  if (!triggersXml) return [];
  const elements = new Map([...triggersXml.matchAll(/<Element Type="(\w+)" Id="(\w+)"(?:\/>|>([\s\S]*?)<\/Element>)/g)].map((match) => [`${match[1]}:${match[2]}`, match[3] ?? ""]));
  const labels = triggerStringNames(strings);
  const nameOf = (type: string, id: string): string => labels.get(`${type}:${id}`) ?? id;
  const items = (body: string): { type: string; id: string }[] => [...body.matchAll(/<Item Type="(\w+)" Id="([0-9A-F]{8})"\/>/g)].map(([, type, id]) => ({ type: type!, id: id! }));
  const out: TreeFolder[] = [];
  const visit = (folderPath: readonly string[], body: string): void => {
    const filed: TreeItem[] = [];
    out.push({ path: folderPath, items: filed });
    const below: { type: string; id: string }[] = [];
    for (const item of items(body)) {
      if (item.type === "Category") {
        below.push(item);
        continue;
      }
      const name = nameOf(item.type, item.id);
      if (item.type !== "Trigger") {
        filed.push({ type: item.type, id: item.id, name });
        continue;
      }
      const element = elements.get(`Trigger:${item.id}`) ?? "";
      const label = labels.get(`Trigger:${item.id}`);
      const identifier = elementIdentifier(element);
      const enabledEvents = [...element.matchAll(/<Event Type="FunctionCall" Id="([0-9A-F]{8})"\/>/g)].filter(([, id]) => !/<Disabled\/>/.test(elements.get(`FunctionCall:${id}`) ?? "")).length;
      filed.push({
        type: item.type,
        id: item.id,
        name,
        trigger: {
          scriptName: label === undefined && identifier === undefined ? undefined : editorTriggerName(label ?? "", identifier),
          disabled: /<Disabled\/>/.test(element),
          initiallyOff: /<InitOff\/>/.test(element),
          enabledEvents,
        },
      });
    }
    for (const item of below) visit([...folderPath, nameOf("Category", item.id)], elements.get(`Category:${item.id}`) ?? "");
  };
  visit([], /<Root>([\s\S]*?)<\/Root>/.exec(triggersXml)?.[1] ?? "");
  return out;
}
