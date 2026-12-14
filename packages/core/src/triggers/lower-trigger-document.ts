// A TriggerDocument, the typed primitives' tree, lowered to GUI Bodies (ADR-0026): each call to
// the GuiCall a library function's body holds, each variable to a GuiVariable, each trigger to the
// body a Blueprint trigger has, each folder to a Blueprint folder. Its Triggers XML is then the one
// writer's (ElementWriter, by way of blueprintTriggerXml and folderXml), as the Editor writes it;
// its Galaxy is the template engine's, from the same calls (write-map-script.ts).

import type { BlueprintTriggerFolder } from "../domain/blueprint-trigger.js";
import { type GuiCall, type GuiParam, type GuiValue, type GuiVariable, LIBRARY_ITEM_TYPES, type LibraryItemKind, type TypeSpec } from "../domain/library-interface.js";
import { ElementWriter, type MapTrigger } from "../mods/library-xml.js";
import { blueprintTriggerXml, folderXml } from "./blueprint-triggers.js";
import type { SubFunctionDef } from "./trigger-catalog.js";
import { triggerCalls, triggerTree, type ParamValue, type TriggerCall, type TriggerDocument, type TriggerNode, type TriggerParam, type TriggerVariable } from "./trigger-model.js";

/** A fixed value as the Editor writes it: a whole number with its `.0`. */
export function formatFixed(value: number): string {
  return Number.isInteger(value) ? value.toFixed(1) : String(value);
}

/** The Editor's unit filter text, "<required>;<excluded>", "-" for an empty side ("-;Missile,Dead,Hidden"). */
export function unitFilterValue(require: readonly string[], exclude: readonly string[]): string {
  return `${require.length > 0 ? require.join(",") : "-"};${exclude.length > 0 ? exclude.join(",") : "-"}`;
}

/** NativeLib's preset types that variable types are: Timer Window, and Cutscene (as one Editor-saved map wrote one). */
const PRESET_TYPES: Partial<Record<TriggerVariable["type"], string>> = { timerwindow: "Ntve/00000100", cutscene: "Ntve/DF249F5E" };

/**
 * The primitives behind the GUI calls, parameters and variables a lowering gives, for a writer that
 * writes their values itself (the map script's, which the template engine hands each back to).
 */
export type LoweringSources = { readonly calls: Map<GuiCall, TriggerCall>; readonly params: Map<GuiParam, TriggerParam>; readonly variables: Map<string, TriggerVariable> };

/**
 * Who references each call, by call Id. The Editor gives a call one parent: where two parameters
 * point at one call it writes an empty argument (`f(a, , b)`) and the save won't compile, so a
 * document that references a call twice is refused, naming the Id and both parents.
 */
type CallParents = Map<string, string>;

function claimCall(parents: CallParents | undefined, id: string, parent: string): void {
  if (!parents) return;
  const first = parents.get(id);
  if (first !== undefined) {
    throw new Error(`The call ${id} is referenced from two places, ${first} and ${parent}: the Editor gives a call one parent, and writes an empty argument where two share one`);
  }
  parents.set(id, parent);
}

type Lowering = { readonly sources?: LoweringSources; readonly parents?: CallParents };

/** A value as a GUI Body holds it, as the Editor writes it in a Param. */
function lowerValue(value: ParamValue, at: Lowering, param: string): GuiValue {
  switch (value.kind) {
    case "int":
    case "bool":
      return { type: value.kind, value: String(value.value) };
    case "fixed":
      return { type: "fixed", value: formatFixed(value.value) };
    case "string":
      return value.value === "" ? { type: "string" } : { type: "string", value: value.value };
    case "convline":
    case "water":
    case "actormsg":
    case "color":
      return { type: value.kind, value: value.value };
    case "modelanim":
      // The Editor keeps an animation name quoted.
      return { type: "modelanim", value: `"${value.value}"` };
    case "preset":
      return value.preset.form === "element" ? { presetElement: `${value.preset.library}/${value.preset.id}` } : { preset: `${value.preset.library}/${value.preset.id}` };
    case "text":
      return { type: "text" };
    case "gamelink":
      return { type: "gamelink", value: value.value, gameType: value.gameType };
    case "soundlink":
      return { type: "soundlink", value: value.sound };
    case "point":
    case "unit":
    case "camerainfo":
      return { type: value.kind, valueId: String(value.objectId) };
    case "filepath":
      // Type info 5 is an image, as the Editor wrote it for Create Tip's icon; 1 a cutscene, as one Editor-saved map wrote one.
      return { type: "filepath", value: value.value, typeInfo: value.asset === "cutscene" ? "1" : "5" };
    case "unitfilter":
      return { type: "unitfilter", value: unitFilterValue(value.require, value.exclude) };
    case "region":
      return { type: "region", valueId: String(value.regionId) };
    case "abilcmd":
      return { type: "abilcmd", value: value.ability, typeInfo: value.target === "none" ? "0" : value.target === "unit" ? "1" : "2" };
    case "variable":
      at.sources?.variables.set(value.variable.id, value.variable);
      return { variable: value.variable.id };
    case "trigger":
      return { trigger: value.trigger.id };
    case "call":
      claimCall(at.parents, value.call.id, param);
      return { call: lowerCall(value.call, at) };
  }
}

/**
 * A call as a GUI Body holds it: its parameters in the order the Editor writes them, and the calls
 * in its blocks, each marked with its slot (as an Editor-saved map's If Then Else and Pick Each are).
 * With `sources`, each call and parameter is noted with the primitive it came from.
 */
export function lowerCall(call: TriggerCall, at: Lowering = {}, sub?: SubFunctionDef): GuiCall {
  const paramNames = Object.keys(call.def.params);
  const missing = paramNames.filter((name) => !call.params[name]);
  if (missing.length > 0) {
    throw new Error(`Call ${call.id} (${call.def.library}/${call.def.id}) is missing params: ${missing.join(", ")}`);
  }
  const blocks = call.blocks ?? [];
  for (const block of blocks) for (const child of block.calls) claimCall(at.parents, child.id, `a block of the call ${call.id}`);
  const params = paramNames.map((name): GuiParam => {
    const param = call.params[name]!;
    const gui: GuiParam = { id: param.id, def: `${call.def.library}/${call.def.params[name]!.id}`, ...lowerValue(param.value, at, `the parameter ${param.id} of the call ${call.id}`) };
    at.sources?.params.set(gui, param);
    return gui;
  });
  const body = blocks.flatMap((block) => block.calls.map((nested) => lowerCall(nested, at, block.type)));
  const gui: GuiCall = {
    id: call.id,
    function: `${call.def.library}/${call.def.id}`,
    ...(sub ? { sub: `${sub.library}/${sub.id}` } : {}),
    ...(params.length ? { params } : {}),
    ...(body.length ? { body } : {}),
  };
  at.sources?.calls.set(gui, call);
  return gui;
}

/** A global as a GUI Body declares it: its type (a preset type, such as Timer Window, by its preset) and its initial value. */
function lowerVariable(variable: TriggerVariable, at: Lowering): GuiVariable {
  const preset = PRESET_TYPES[variable.type];
  const type: TypeSpec = preset ? { type: "preset", element: preset } : { type: variable.type };
  return { id: variable.id, name: variable.name, type, value: { id: variable.initial.id, ...lowerValue(variable.initial.value, at, `the initial value ${variable.initial.id} of the variable ${variable.id}`) } };
}

/** A document's item lowered: a global, a trigger's body, or a folder and its items. */
export type LoweredNode =
  | { readonly kind: "variable"; readonly variable: GuiVariable }
  | { readonly kind: "trigger"; readonly trigger: MapTrigger }
  | { readonly kind: "category"; readonly folder: BlueprintTriggerFolder; readonly items: readonly LoweredNode[] };

/** A filed item as a Blueprint folder names it, `<kind>:<id>`. */
const itemRef = (node: LoweredNode): string => (node.kind === "variable" ? `variable:${node.variable.id}` : node.kind === "trigger" ? `trigger:${node.trigger.id}` : `category:${node.folder.id}`);

/**
 * The document's Root lowered to GUI Bodies, in the order it files them. A call referenced from two
 * places, or missing a parameter, is refused.
 */
export function lowerTriggerDocument(doc: TriggerDocument): readonly LoweredNode[] {
  const at: Lowering = { parents: new Map() };
  const lower = (node: TriggerNode): LoweredNode => {
    if (node.type === "Category") {
      const { folder } = node;
      const items = node.items.map(lower);
      return { kind: "category", folder: { id: folder.id, name: folder.name, ...(folder.label ? { label: `Ntve/${folder.label}` } : {}), items: items.map(itemRef) }, items };
    }
    if (node.type === "Variable") return { kind: "variable", variable: lowerVariable(node.variable, at) };
    const { trigger } = node;
    for (const call of triggerCalls(trigger)) claimCall(at.parents, call.id, `the trigger ${trigger.id}`);
    const calls = (list: readonly TriggerCall[] | undefined): GuiCall[] => (list ?? []).map((call) => lowerCall(call, at));
    return {
      kind: "trigger",
      trigger: { id: trigger.id, name: trigger.name, ...(trigger.initiallyOff ? { initiallyOff: true } : {}), variables: [], events: calls(trigger.events), conditions: calls(trigger.conditions), actions: calls(trigger.actions) },
    };
  };
  return triggerTree(doc).map(lower);
}

const INDENT = "    ";

/** Writes a Triggers component the way Editor 5.0.17 does (CRLF, no trailing newline): its Root, then each element, depth first, as the Editor reaches them. */
export function writeTriggersXml(doc: TriggerDocument): string {
  const root = lowerTriggerDocument(doc);
  const writer = new ElementWriter(undefined, INDENT);
  const visit = (node: LoweredNode): void => {
    if (node.kind === "category") {
      writer.elements.push(folderXml(node.folder));
      node.items.forEach(visit);
    } else if (node.kind === "variable") writer.variable(node.variable);
    else writer.elements.push(...blueprintTriggerXml(node.trigger));
  };
  root.forEach(visit);
  const items = root.map((node) => {
    const [kind, id] = itemRef(node).split(":") as [LibraryItemKind, string];
    return `${INDENT}${INDENT}<Item Type="${LIBRARY_ITEM_TYPES[kind]}" Id="${id}"/>`;
  });
  return ['<?xml version="1.0" encoding="utf-8"?>', "<TriggerData>", `${INDENT}<Root>`, ...items, `${INDENT}</Root>`, ...writer.elements, "</TriggerData>"].join("\n").replace(/\n/g, "\r\n");
}
