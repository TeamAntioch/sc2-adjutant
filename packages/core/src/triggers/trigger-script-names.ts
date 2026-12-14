// The Galaxy names the Editor gives a Triggers file's elements (gt_, gv_, gf_, gs_, ge_, a custom
// script's heading and init function), from their names in TriggerStrings or their Identifier, and
// the order its folder tree writes them in MapScript.galaxy.

import { ITEM_LINE } from "./splice-triggers.js";
import { editorGlobalName, editorTriggerName, galaxyIdentifier } from "./trigger-model.js";

/**
 * The Editor's names from TriggerStrings, by `<Type>:<Id>` (Trigger/Name/<Id>, Variable/Name/<Id>,
 * Category, FunctionDef, Structure, Preset …). The Editor starts the file with a byte-order mark,
 * sometimes two.
 */
export function triggerStringNames(strings: string): Map<string, string> {
  const names = new Map<string, string>();
  for (const match of strings.replace(/^\uFEFF+/, "").matchAll(/^(\w+)\/Name\/([0-9A-F]{8})=([^\r\n]*)/gm)) names.set(`${match[1]}:${match[2]}`, match[3]!);
  return names;
}

/** An element's `<Identifier>`, which names it in Galaxy in place of its name. */
export const elementIdentifier = (elementBody: string): string | undefined => /<Identifier>([^<]*)<\/Identifier>/.exec(elementBody)?.[1];

/** A Kept trigger or global in Triggers: its element Id, the Editor's name for it, and its Galaxy name. */
export type TriggerElement = { readonly kind: "trigger" | "variable"; readonly id: string; readonly name: string | undefined; readonly scriptName: string | undefined };

/**
 * The triggers and globals in a Triggers file, named from its TriggerStrings. A global is a
 * Variable item in Root or a trigger folder; a local or a struct member is a Variable element too,
 * but no item. An element with an Identifier is called by it in Galaxy; any other by its name, as
 * the Editor makes it; one with neither has no script name we can know.
 */
export function triggerElementsIn(triggers: string, strings: string): TriggerElement[] {
  const names = triggerStringNames(strings);
  const globals = new Set([...triggers.matchAll(/<Item Type="Variable" Id="([0-9A-F]{8})"\/>/g)].map((match) => match[1]!));
  const out: TriggerElement[] = [];
  for (const match of triggers.matchAll(/<Element Type="(Trigger|Variable)" Id="([0-9A-F]{8})"(\/?)>/g)) {
    const [, type, id] = match as unknown as [string, "Trigger" | "Variable", string];
    if (type === "Variable" && !globals.has(id)) continue;
    const close = match[3] ? match.index! : triggers.indexOf("</Element>", match.index!);
    const identifier = elementIdentifier(triggers.slice(match.index!, close < 0 ? undefined : close));
    const name = names.get(`${type}:${id}`);
    const scriptName = name === undefined && identifier === undefined ? undefined : type === "Trigger" ? editorTriggerName(name ?? "", identifier) : editorGlobalName(name ?? "", identifier);
    out.push({ kind: type === "Trigger" ? "trigger" : "variable", id, name, scriptName });
  }
  return out;
}

/**
 * The Galaxy names (gt_, gv_) of a Triggers file's triggers and globals in its folder tree's
 * depth-first order, Root first: the order the Editor writes MapScript.galaxy in. Each item has
 * every name `strings` (TriggerStrings files: the compile's, then one per locale) give it, first
 * file first, since its block may be under any of them: the Editor writes a new item's name to the
 * locale it is set to, and a Compiled item the author kept and renamed has its Blueprint name and
 * the Editor's. One no file names, with no Identifier, is left out.
 */
export function triggerTreeScriptNames(triggers: string, strings: readonly string[]): string[][] {
  const named = new Map<string, string[]>();
  const add = (element: TriggerElement): void => {
    if (element.scriptName === undefined) return;
    const key = `${element.kind === "trigger" ? "Trigger" : "Variable"}:${element.id}`;
    const names = named.get(key) ?? named.set(key, []).get(key)!;
    if (!names.includes(element.scriptName)) names.push(element.scriptName);
  };
  for (const text of strings) for (const element of triggerElementsIn(triggers, text)) if (element.name !== undefined) add(element);
  // A name only an Identifier gives is the same in every locale.
  for (const element of triggerElementsIn(triggers, "")) add(element);
  // A function (gf_ and its Identifier, else its name's), which a Mission Blueprint may convert (ADR-0026).
  const tables = strings.map(triggerStringNames);
  // The map's own, outside every library it embeds.
  const libraries = [...triggers.matchAll(/<Library Id="[^"]*">[\s\S]*?<\/Library>/g)].map((match) => [match.index!, match.index! + match[0].length] as const);
  for (const match of triggers.matchAll(/<Element Type="FunctionDef" Id="([0-9A-F]{8})"(\/?)>/g)) {
    if (libraries.some(([start, end]) => match.index! >= start && match.index! < end)) continue;
    const close = match[2] ? match.index! : triggers.indexOf("</Element>", match.index!);
    const identifier = elementIdentifier(triggers.slice(match.index!, close < 0 ? undefined : close));
    const names = [...new Set([...tables.map((table) => table.get(`FunctionDef:${match[1]}`)).filter((name) => name !== undefined), ...(identifier === undefined ? [] : [""])])];
    const scriptNames = [...new Set(names.map((name) => `gf_${identifier ?? galaxyIdentifier(name)}`))];
    if (scriptNames.length > 0) named.set(`FunctionDef:${match[1]}`, scriptNames);
  }
  // A record (gs_ and its name's identifier), each of a preset type's values (its constant, ge_<preset>_<value>, an item of its own, since
  // each is a block), and custom script (its section's heading, its name, and the init function InitCustomScript calls), which a Mission
  // Blueprint may convert (ADR-0026).
  const nameIn = (type: string, id: string): string[] => [...new Set(tables.flatMap((table) => table.get(`${type}:${id}`) ?? []))];
  const outside = (index: number): boolean => !libraries.some(([start, end]) => index >= start && index < end);
  /** An element's Galaxy identifiers: its Identifier, else its name's in each strings file. */
  const identifiers = (type: string, id: string): string[] => {
    const element = new RegExp(`<Element Type="${type}" Id="${id}">([\\s\\S]*?)</Element>`).exec(triggers)?.[1];
    const identifier = element === undefined ? undefined : elementIdentifier(element);
    return identifier !== undefined ? [identifier] : [...new Set(nameIn(type, id).map(galaxyIdentifier))];
  };
  for (const match of triggers.matchAll(/<Element Type="Structure" Id="([0-9A-F]{8})">/g)) {
    if (outside(match.index!)) named.set(`Structure:${match[1]}`, identifiers("Structure", match[1]!).map((identifier) => `gs_${identifier}`));
  }
  const presetValues = new Map<string, string[][]>();
  for (const match of triggers.matchAll(/<Element Type="Preset" Id="([0-9A-F]{8})">([\s\S]*?)<\/Element>/g)) {
    if (!outside(match.index!)) continue;
    const presets = identifiers("Preset", match[1]!);
    const values = [...match[2]!.matchAll(/<Item Type="PresetValue" Id="([0-9A-F]{8})"\/>/g)].map((value) => presets.flatMap((preset) => identifiers("PresetValue", value[1]!).map((identifier) => `ge_${preset}_${identifier}`)));
    presetValues.set(match[1]!, values);
  }
  for (const match of triggers.matchAll(/<Element Type="CustomScript" Id="([0-9A-F]{8})">([\s\S]*?)<\/Element>/g)) {
    if (!outside(match.index!)) continue;
    const init = /<InitFunc>([^<]*)<\/InitFunc>/.exec(match[2]!)?.[1]?.trim();
    named.set(`CustomScript:${match[1]}`, [...nameIn("CustomScript", match[1]!), ...(init ? [init] : [])]);
  }
  const items = (body: string): [string, string][] => [...body.matchAll(ITEM_LINE())].map((match) => [match[1]!, match[2]!]);
  const folders = new Map([...triggers.matchAll(/<Element Type="Category" Id="([0-9A-F]{8})">([\s\S]*?)<\/Element>/g)].map((match) => [match[1]!, items(match[2]!)]));
  const root = /<Root>([\s\S]*?)<\/Root>/.exec(triggers);
  const out: string[][] = [];
  const seen = new Set<string>();
  const visit = ([type, id]: [string, string]): void => {
    if (seen.has(`${type}:${id}`)) return;
    seen.add(`${type}:${id}`);
    if (type === "Category") (folders.get(id) ?? []).forEach(visit);
    else if (type === "Preset") for (const names of presetValues.get(id) ?? []) out.push(names);
    else {
      const names = named.get(`${type}:${id}`);
      if (names !== undefined) out.push(names);
    }
  };
  if (root) items(root[1]!).forEach(visit);
  return out;
}
