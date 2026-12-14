// The declaredContent section (sections/declared-content-section.ts) leaves the Mission's Declared
// Content as it was, so a second compile with it (compile-mission's dry run after an Editor change)
// writes the same, and names each part it writes for the Equivalence Check.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, expect, it } from "vitest";

import type { MissionDeclared } from "../../src/map/mission-declared.js";
import { packageView } from "../../src/map/package-sections.js";
import { declaredContentSection } from "../../src/map/sections/declared-content-section.js";
import { StringsTable } from "../../src/mods/declared-parts.js";

const OBJECT_STRINGS = "enUS.SC2Data/LocalizedData/ObjectStrings.txt";

let root: string | undefined;
afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true });
  root = undefined;
});

it("writes the Declared strings by key, as the compile spells their file, naming each part it wrote, and leaves the Declared Content as it was", async () => {
  root = await mkdtemp(path.join(tmpdir(), "sc2-adjutant-declared-rest-"));
  const strings = { [OBJECT_STRINGS.toLowerCase()]: { "Unit/Name/Gull": "Gull" } };
  const declared: MissionDeclared = { catalogs: new Map(), catalogWriters: new Map(), strings: new StringsTable(strings), files: [], setCutscenes: [], includes: undefined, removals: [], warnings: [] };
  const written = new Map([[OBJECT_STRINGS, { kind: "write" as const, file: OBJECT_STRINGS, content: "Model/Name/Ring=Ring\r\n", as: "strings" as const }]]);
  const run = () => declaredContentSection({ declared, written }, packageView(root!));

  const result = await run();

  expect(result.operations.filter((operation) => operation.kind === "write").map((operation) => operation.kind === "write" && [operation.file, operation.as, operation.by])).toEqual([[OBJECT_STRINGS, "strings", `strings["${OBJECT_STRINGS.toLowerCase()}"]`]]);
  expect([...(result.converts ?? [])]).toContain(`string:${OBJECT_STRINGS}:Unit/Name/Gull`);
  expect(declared.strings.files).toEqual(strings);
  expect([...((await run()).converts ?? [])]).toEqual([...(result.converts ?? [])]);
});
