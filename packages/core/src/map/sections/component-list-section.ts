// The componentList section (ADR-0032): ComponentList.SC2Components, listing the components the
// other sections' files belong to in the order an Editor-saved map lists them, and each component's
// .version. Beside Kept terrain the package's list gains only what the compile adds, and the Kept
// components' versions stay the package's.

import type { OwnershipPlan } from "../ownership-plan.js";
import type { PackageComponent, PackageOperation, SectionResult } from "../package-sections.js";
import { componentVersionFileName, writeComponentVersion } from "../write-component-version.js";

/** The component types in an Editor-saved map's ComponentList order. */
const EDITOR_ORDER = ["gada", "text", "info", "mapi", "trig", "terr", "cuts", "plob", "regi"];

export type ComponentListInput = {
  /** The components the other sections' files belong to, in any order, any of them more than once. */
  readonly components: readonly PackageComponent[];
  /** Timestamp recorded in each component's .version file. */
  readonly savedAt: Date;
};

export function componentListSection({ components, savedAt }: ComponentListInput, plan: OwnershipPlan): SectionResult {
  const listed = [...new Map(components.map((component) => [component.type, component])).values()].sort((a, b) => order(a.type) - order(b.type));
  const kept = new Set(plan.keptFiles);
  const operations: PackageOperation[] = [];
  for (const component of listed) {
    // Cutscenes/Index.version is the Editor's own stamp, which the cutscenes section writes.
    if (component.type === "cuts") continue;
    const file = componentVersionFileName(component.path);
    if (!kept.has(file)) operations.push({ kind: "write", file, content: writeComponentVersion({ type: component.type, savedAt }), as: "version" });
  }
  const lines = listed.map((component) => `  <DataComponent Type="${component.type}"${component.locale ? ` Locale="${component.locale}"` : ""}>${component.path}</DataComponent>`);
  operations.push({ kind: "write", file: "ComponentList.SC2Components", content: `<?xml version="1.0" encoding="utf-8"?>\n<Components>\n  <Optimized/>\n${lines.join("\n")}\n</Components>\n`, as: plan.componentListKind });
  return { operations };
}

function order(type: string): number {
  const at = EDITOR_ORDER.indexOf(type);
  if (at < 0) throw new Error(`No section knows where the component ${type} goes in ComponentList`);
  return at;
}
