// A map's Triggers component written from a TriggerDocument: lowered to GUI Bodies
// (lower-trigger-document.ts), then each element written by the one writer, ElementWriter, as a
// Blueprint's own triggers and folders are (ADR-0026).

import { LIBRARY_ITEM_TYPES } from "../domain/library-interface.js";
import { ElementWriter } from "../mods/library-xml.js";
import { blueprintTriggerXml, folderXml } from "./blueprint-triggers.js";
import { filing, type LoweredNode, lowerTriggerDocument } from "./lower-trigger-document.js";
import type { TriggerDocument } from "./trigger-model.js";

const INDENT = "    ";

/** Writes a Triggers component the way Editor 5.0.17 does (CRLF, no trailing newline): its Root, then each element, depth first, as the Editor reaches them. */
export function writeTriggersXml(doc: TriggerDocument): string {
  const root = lowerTriggerDocument(doc);
  const writer = new ElementWriter(undefined, INDENT);
  const visit = (node: LoweredNode): void => {
    if (node.kind === "folder") {
      writer.elements.push(folderXml(node.folder));
      node.items.forEach(visit);
    } else if (node.kind === "variable") writer.variable(node.variable);
    else writer.elements.push(...blueprintTriggerXml(node.trigger));
  };
  root.forEach(visit);
  const items = root.map(filing).map(({ kind, id }) => `${INDENT}${INDENT}<Item Type="${LIBRARY_ITEM_TYPES[kind]}" Id="${id}"/>`);
  return ['<?xml version="1.0" encoding="utf-8"?>', "<TriggerData>", `${INDENT}<Root>`, ...items, `${INDENT}</Root>`, ...writer.elements, "</TriggerData>"].join("\n").replace(/\n/g, "\r\n");
}
