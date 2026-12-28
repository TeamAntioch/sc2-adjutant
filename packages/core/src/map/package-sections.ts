// A Map Package compiled by Package Part sections (ADR-0032). Each section takes its own input, the
// ownership plan and a read-only view of the package, and returns what it would do as data:
// operations on the package, record entries, Editor changes it found, warnings, the Kept parts it
// converts, the map-local catalog entries and strings it contributes, and the components it adds.
// The orchestrator (write-map-package.ts) runs the sections in a declared order, checks one writer
// per file and per strings key over all their operations once (combineSections), and only then
// applies them to PackageOutput (applySections), which merges and writes them under its lock.

import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";

import type { CompileRecordEntry } from "../domain/compile-record.js";
import type { Removal } from "../domain/declared-content.js";
import type { MapTriggers } from "../triggers/map-triggers.js";
import { writeStringsFile } from "../triggers/write-trigger-strings.js";
import type { EditorChange } from "./editor-changes.js";
import type { MapCatalogs } from "./map-catalogs.js";
import type { PackagePart } from "./ownership-plan.js";
import { stringLines } from "./package-elements.js";
import type { PackageContent, PackageFileKind, PackageOutput } from "./package-output.js";

/** The sections: one per Package Part, and those for what changes no hands (objects, regions, cutscenes, the conversation, the Declared Content). */
export type SectionName = PackagePart | "objects" | "regions" | "cutscenes" | "conversation" | "declaredContent";

/** Who writes a part when a section names no one else: a refusal names it. */
export const MISSION_COMPILE = "the Mission's compile";

/** What a section does to the package, as PackageOutput's method of the same name does it. */
export type PackageOperation =
  /** Writes `content` at `file`, merged as `as` says ("file", whole, by default); `by` names the writer (the Mission's compile by default), `keyBy` a strings file's writer of each key. */
  | { readonly kind: "write"; readonly file: string; readonly content: PackageContent; readonly as?: PackageFileKind; readonly by?: string; readonly keyBy?: ReadonlyMap<string, string> }
  /** Writes a Kept file in which the compile owns some cells (a generating Zone's terrain), whole, the cells listed by `entries`. */
  | { readonly kind: "write-cells"; readonly file: string; readonly content: string | Uint8Array; readonly entries: readonly CompileRecordEntry[] }
  /** Writes a Kept file changed in place (a Kept MapInfo's playable area): it stays Kept, off the record. */
  | { readonly kind: "patch-kept"; readonly file: string; readonly content: Uint8Array }
  /** Changes a file's Kept Content as it is merged (a Kept doodad moving with the ground). */
  | { readonly kind: "amend"; readonly file: string; readonly change: (text: string) => string }
  /** Changes a Kept file the compile doesn't write, in place; `merged` when the compile may merge it as well (Triggers beside a held Kept trigger). */
  | { readonly kind: "amend-kept"; readonly file: string; readonly change: (text: string) => string; readonly merged?: boolean }
  /** Leaves `files` as the package has them: the ownership plan's Kept files of the section's part. */
  | { readonly kind: "keep"; readonly files: readonly string[] }
  /** Removes a file the compile doesn't write this time (with a record, only a recorded one). */
  | { readonly kind: "remove"; readonly file: string }
  /** Drops these Kept items (Accepted Removals, a converted conversation's orphans). */
  | { readonly kind: "remove-kept"; readonly removals: readonly Removal[] }
  /** Kept objects the Blueprint has taken over, by Id: written over where they stand. */
  | { readonly kind: "adopt-objects"; readonly ids: readonly number[] }
  /** The triggers model Triggers and MapScript.galaxy are saved through (triggers/map-triggers.ts): the Blueprint's elements placed where the package has them, the Kept triggers a hold switches off. */
  | { readonly kind: "map-triggers"; readonly triggers: MapTriggers };

/** A component of the package's ComponentList: its type, path and locale. */
export type PackageComponent = { readonly type: string; readonly path: string; readonly locale?: string };

/** What a section returns: everything it would do to the package, done by the orchestrator. */
export type SectionResult = {
  readonly operations: readonly PackageOperation[];
  /** Record entries no file's merge makes (a held Kept call, a texture set). */
  readonly entries?: readonly CompileRecordEntry[];
  /** Changes the Editor made that the section found itself, decided with the rest. */
  readonly changes?: readonly EditorChange[];
  /** Entry names the Blueprint still declares that no written file shows (a Kept MapInfo's Unexplored Areas): one the author kept stays kept. */
  readonly declares?: readonly string[];
  readonly warnings?: readonly string[];
  /** The Kept parts the section writes over under the Equivalence Check, by entry name. */
  readonly converts?: Iterable<string>;
  /** The map-local catalog entries and strings the section contributes (map-catalogs.ts), which the missionData section writes. */
  readonly catalogs?: MapCatalogs;
  /** The components its files belong to. */
  readonly components?: readonly PackageComponent[];
  /** Accepted Removals the compile writes back all the same: the Equivalence Check fails each, naming its writer. */
  readonly gone?: readonly { readonly item: string; readonly reason: string; readonly by: string }[];
};

/** A section that has run: its name and what it returned. */
export type RanSection = { readonly name: SectionName; readonly result: SectionResult };

/** A read-only view of the package the sections read: each file read once. */
export type PackageView = {
  /** The package's folder, for the readers that take it. */
  readonly root: string;
  has(file: string): boolean;
  /** The file's bytes, or undefined when the package has none or it can't be read. */
  read(file: string): Promise<Buffer | undefined>;
  /** The file as text, or undefined. */
  text(file: string): Promise<string | undefined>;
};

/** The package at `root`, read once per file. */
export function packageView(root: string): PackageView {
  const reads = new Map<string, Promise<Buffer | undefined>>();
  const full = (file: string): string => path.join(root, ...file.split("/"));
  const read = (file: string): Promise<Buffer | undefined> => {
    let found = reads.get(file);
    if (!found) reads.set(file, (found = readFile(full(file)).catch(() => undefined)));
    return found;
  };
  return { root, has: (file) => existsSync(full(file)), read, text: async (file) => (await read(file))?.toString("utf8") };
}

type WriteOperation = Extract<PackageOperation, { readonly kind: "write" | "write-cells" | "patch-kept" }>;

const writes = (operation: PackageOperation): operation is WriteOperation => operation.kind === "write" || operation.kind === "write-cells" || operation.kind === "patch-kept";

const isStrings = (operation: WriteOperation): operation is Extract<PackageOperation, { readonly kind: "write" }> => operation.kind === "write" && operation.as === "strings";

/** A strings file's keys and values, `key=value` lines read as the game reads them. */
function stringsOf(content: PackageContent): Map<string, string> {
  const values = new Map<string, string>();
  for (const line of stringLines(Buffer.from(content as string | Uint8Array).toString("utf8")).lines) {
    if (line.key === "") continue;
    values.set(line.key, line.text.slice(line.text.indexOf("=") + 1).replace(/\r?\n$/, ""));
  }
  return values;
}

/**
 * Every section's operations, in the sections' order, once one writer per file is checked: two
 * sections writing one file, in any case, are refused, naming both, but for strings files, which
 * are merged by key as the first writer spells the file, a key written differently refused. A
 * section writing a file the package keeps is refused: the plan's Kept files are never written.
 * Returns the operations to apply and the union of the Kept parts the sections convert.
 */
export function combineSections(sections: readonly RanSection[]): { readonly operations: readonly PackageOperation[]; readonly converts: ReadonlySet<string> } {
  const kept = new Set(sections.flatMap(({ result }) => result.operations.flatMap((operation) => (operation.kind === "keep" ? operation.files.map((file) => file.toLowerCase()) : []))));
  const converts = new Set(sections.flatMap(({ result }) => [...(result.converts ?? [])]));
  type First = { readonly section: SectionName; readonly operation: WriteOperation; strings?: Map<string, { readonly value: string; readonly by: string }> };
  const firsts = new Map<string, First>();
  const operations: PackageOperation[] = [];
  /** Where each merged strings file's first write stands in `operations`. */
  const merged = new Map<string, number>();
  const writerOf = (operation: WriteOperation): string => (operation.kind === "write" ? operation.by : undefined) ?? MISSION_COMPILE;
  const keyWriter = (operation: Extract<PackageOperation, { readonly kind: "write" }>, key: string): string => operation.keyBy?.get(key) ?? writerOf(operation);
  for (const { name, result } of sections) {
    for (const operation of result.operations) {
      if (!writes(operation)) {
        operations.push(operation);
        continue;
      }
      const key = operation.file.toLowerCase();
      if (operation.kind === "write" && kept.has(key)) throw new Error(`The ${name} section writes ${operation.file}, which the package keeps: a section writes nothing the ownership plan keeps`);
      const first = firsts.get(key);
      if (!first) {
        firsts.set(key, { section: name, operation });
        operations.push(operation);
        continue;
      }
      const [a, b] = [writerOf(first.operation), writerOf(operation)];
      const spelled = first.operation.file;
      if (isStrings(operation) && isStrings(first.operation)) {
        if (!first.strings) {
          const own = first.operation;
          first.strings = new Map([...stringsOf(own.content)].map(([line, value]) => [line, { value, by: keyWriter(own, line) }]));
          merged.set(key, operations.indexOf(own));
        }
        for (const [line, value] of stringsOf(operation.content)) {
          const other = first.strings.get(line);
          const by = keyWriter(operation, line);
          if (other && other.value !== value) throw new Error(`${line} in ${spelled} is written twice, differently: by ${other.by} and by ${by}; leave it to one of them`);
          if (!other) first.strings.set(line, { value, by });
          if (operation.file !== spelled && converts.has(`string:${operation.file}:${line}`)) converts.add(`string:${spelled}:${line}`);
        }
        continue;
      }
      if (isStrings(operation)) throw new Error(`${b} give strings in ${spelled}, which ${a} writes whole: leave it to one of them`);
      if (a === b) throw new Error(`${a.charAt(0).toUpperCase()}${a.slice(1)} writes ${spelled} in both its ${first.section} and ${name} sections: a file has one writer`);
      throw new Error(`${b} writes ${operation.file}, which ${a} writes${spelled === operation.file ? "" : ` (as ${spelled})`}: a file has one writer`);
    }
  }
  for (const [key, at] of merged) {
    const first = firsts.get(key)!;
    operations[at] = { ...(first.operation as Extract<PackageOperation, { readonly kind: "write" }>), content: writeStringsFile(Object.fromEntries([...first.strings!].map(([line, { value }]) => [line, value]))) };
  }
  return { operations, converts };
}

/**
 * Applies operations to `out`, in their order (the Kept files first, so nothing writes or removes
 * them), and the sections' record entries, declared names and Editor changes: PackageOutput merges and writes them all on finish.
 */
export async function applyOperations(out: PackageOutput, operations: readonly PackageOperation[], sections: readonly Pick<SectionResult, "entries" | "changes" | "declares">[] = []): Promise<void> {
  for (const operation of operations) if (operation.kind === "keep") out.keep(operation.files);
  for (const operation of operations) {
    switch (operation.kind) {
      case "write":
        out.write(operation.file, operation.content, operation.as);
        break;
      case "write-cells":
        out.writeCells(operation.file, operation.content, operation.entries);
        break;
      case "patch-kept":
        out.patchKept(operation.file, operation.content);
        break;
      case "amend":
        out.amend(operation.file, operation.change);
        break;
      case "amend-kept":
        out.amendKept(operation.file, operation.change, { merged: operation.merged ?? false });
        break;
      case "keep":
        break;
      case "remove":
        await out.remove(operation.file);
        break;
      case "remove-kept":
        out.removeKept(operation.removals);
        break;
      case "adopt-objects":
        out.adoptObjects(operation.ids);
        break;
      case "map-triggers":
        out.useTriggers(operation.triggers);
        break;
    }
  }
  for (const { entries = [], changes = [], declares = [] } of sections) {
    out.addChanges(changes);
    out.recordEntries(entries);
    out.declare(declares);
  }
}
