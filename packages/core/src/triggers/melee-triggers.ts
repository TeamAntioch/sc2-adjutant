// The one trigger a melee map has: the Editor's default "Melee Initialization", as on every ladder
// map (melee research §4). Any other trigger, or this one changed, makes the Editor call the map
// Custom ("Trigger does not match default melee trigger").

import { NTVE_FUNCTIONS as F } from "./trigger-catalog.js";
import type { TriggerDocument } from "./trigger-model.js";

export function meleeInitializationTriggers(): TriggerDocument {
  return {
    variables: [],
    triggers: [
      {
        id: "B1162226",
        name: "Melee Initialization",
        events: [{ id: "989E936D", def: F.mapInit, params: {} }],
        actions: [
          { id: "6D07971E", def: F.meleeInitResources, params: {} },
          { id: "F39CCD6B", def: F.meleeInitUnits, params: {} },
          { id: "81663ED0", def: F.meleeInitAI, params: {} },
          { id: "82D647D6", def: F.meleeInitOptions, params: {} },
        ],
      },
    ],
  };
}

/** The stock Melee Initialization trigger's Ntve functions: on map init, then the four MeleeInit calls in order. */
const MELEE_TRIGGER_EVENT = "00000120";
const MELEE_TRIGGER_ACTIONS = ["00000143", "00000145", "00000150", "00000148"];

/** The Triggers file against the stock Melee Initialization: one trigger, Ntve calls only, no libraries or other elements. */
export function meleeTriggerReasons(triggers: string | undefined): string[] {
  const elements = [...(triggers ?? "").matchAll(/<Element Type="(\w+)" Id="(\w+)"(?:\/>|>([\s\S]*?)<\/Element>)/g)].map((match) => ({
    type: match[1]!,
    id: match[2]!,
    body: match[3] ?? "",
  }));
  const found = elements.filter((element) => element.type === "Trigger");
  if (found.length === 0) return ["No triggers exist"];
  const reasons: string[] = [];
  if (/<Library\b/.test(triggers!)) reasons.push("Custom trigger libraries exist");
  if (elements.some((element) => element.type !== "Trigger" && element.type !== "FunctionCall")) reasons.push("Custom trigger elements exist");
  if (found.length > 1) reasons.push("Custom triggers exist");
  // The trigger's calls by Id: an older save numbers each element type apart, so only a FunctionCall is one.
  const byId = new Map(elements.filter((element) => element.type === "FunctionCall").map((element) => [element.id, element]));
  const call = (id: string): string | undefined => {
    const def = /<FunctionDef Type="FunctionDef" Library="Ntve" Id="(\w+)"\/>/.exec(byId.get(id)?.body ?? "");
    return def?.[1];
  };
  const trigger = found[0]!.body;
  const events = [...trigger.matchAll(/<Event Type="FunctionCall" Id="(\w+)"\/>/g)].map((match) => call(match[1]!));
  const actions = [...trigger.matchAll(/<Action Type="FunctionCall" Id="(\w+)"\/>/g)].map((match) => call(match[1]!));
  const onlyCalls = [...trigger.matchAll(/<(\w+)/g)].every((match) => match[1] === "Event" || match[1] === "Action");
  if (events.join() !== MELEE_TRIGGER_EVENT || actions.join() !== MELEE_TRIGGER_ACTIONS.join() || !onlyCalls) {
    reasons.push("Trigger does not match default melee trigger (use Data > Reset All Data to reset)");
  }
  return reasons;
}
