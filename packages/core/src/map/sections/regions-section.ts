// The regions section (ADR-0032): the Mission's regions in Regions, numbered as the orchestrator
// numbered them (numberRegions: compiled ones keep theirs unless a Kept region holds one), merged by
// region beside the Kept ones.

import type { SectionResult } from "../package-sections.js";
import { type WriteRegionsOptions, writeRegionsXml } from "../write-regions-xml.js";

export type RegionsInput = WriteRegionsOptions;

export function regionsSection(input: RegionsInput): SectionResult {
  return { operations: [{ kind: "write", file: "Regions", content: writeRegionsXml(input), as: "regions" }], components: [{ type: "regi", path: "Regions" }] };
}
