// The cutscenes section (ADR-0032): the Mission's Cinematics and Set cutscenes, as Cutscene Editor
// files under Base.SC2Data/Cutscenes, with the Editor's Index.version stamp.

import { INDEX_VERSION } from "../../cutscene/write-shot-cutscene.js";
import type { PackageOperation, SectionResult } from "../package-sections.js";

export type CutscenesInput = {
  /** Each cutscene's XML, by its name. */
  readonly cutscenes: Readonly<Record<string, string>>;
};

export function cutscenesSection({ cutscenes }: CutscenesInput): SectionResult {
  if (Object.keys(cutscenes).length === 0) return { operations: [] };
  const operations: PackageOperation[] = Object.entries(cutscenes).map(([name, xml]) => ({ kind: "write", file: `Base.SC2Data/Cutscenes/${name}.SC2Cutscene`, content: xml }));
  // The Editor's own stamp, not a component version (compile-cutscene writes the same).
  operations.push({ kind: "write", file: "Base.SC2Data/Cutscenes/Index.version", content: INDEX_VERSION, as: "version" });
  return { operations, components: [{ type: "cuts", path: "Cutscenes/Index" }] };
}
