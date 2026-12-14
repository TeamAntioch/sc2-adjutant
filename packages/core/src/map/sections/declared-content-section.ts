// The declaredContent section (ADR-0032): the rest of a Mission's Declared Content (mission-declared.ts),
// its entries being the missionData section's. Its strings by key into the strings files, beside the
// keys the compile writes there (the orchestrator merges them, refusing a key written differently);
// its files whole, and the DescIndex loading their layouts; the includes list; its Accepted
// Removals dropped. Every part it writes over a Kept one is converted under the Equivalence Check,
// and each Accepted Removal the compile writes back fails it.

import type { CompileRecord } from "../../domain/compile-record.js";
import { removalOfLine } from "../../domain/declared-content.js";
import { includesListFor } from "../../mods/declared-parts.js";
import { includedCatalogs, includesFile, INCLUDES_FILE, listedCatalogs, packageFiles, standardCatalogFile } from "../../mods/game-data-files.js";
import { DESC_INDEX, descIndexLayouts, isDescIndex } from "../../mods/mod-package-files.js";
import { writeStringsFile } from "../../triggers/write-trigger-strings.js";
import { descIndex } from "../../ui/layout-writer.js";
import { declaredItemNames, type MissionDeclared } from "../mission-declared.js";
import { stringLines } from "../package-elements.js";
import { MISSION_COMPILE, type PackageOperation, type PackageView, type SectionResult } from "../package-sections.js";

/** A file a section writes: what it writes there, and who. */
type Written = Extract<PackageOperation, { readonly kind: "write" }>;

export type DeclaredContentInput = {
  readonly declared: MissionDeclared;
  /** The files the sections before this one write, by their path: the includes list lists their catalogs, and an Accepted Removal of one fails. */
  readonly written: ReadonlyMap<string, Written>;
  readonly previousRecord?: CompileRecord;
};

export async function declaredContentSection({ declared, written, previousRecord: record }: DeclaredContentInput, pkg: PackageView): Promise<SectionResult> {
  const operations: PackageOperation[] = [{ kind: "remove-kept", removals: declared.removals.map(({ removal }) => removal) }];
  const items = declaredItemNames(declared);
  const table = declared.strings;
  /** `file` as a section writes it, in any case: the game reads its files in any case. */
  const writtenAs = (file: string, files: Iterable<string> = written.keys()): string | undefined => [...files].find((other) => other.toLowerCase() === file.toLowerCase());
  for (const [asked, keys] of Object.entries(table.files)) {
    if (Object.keys(keys).length === 0) continue;
    const whole = declared.files.find(({ path: other }) => other.toLowerCase() === asked.toLowerCase());
    if (whole) throw new Error(`${table.writerOf(asked)} give strings in ${asked}, which ${whole.by} writes whole: leave it to one of them`);
    const file = writtenAs(asked) ?? asked;
    operations.push({ kind: "write", file, content: writeStringsFile(keys), as: "strings", by: table.writerOf(asked), keyBy: new Map(Object.keys(keys).map((key) => [key, table.keyWriter(asked, key) ?? table.writerOf(asked)])) });
    for (const key of Object.keys(keys)) items.add(`string:${file}:${key}`);
  }
  for (const { path: file, content, by } of declared.files) {
    operations.push({ kind: "write", file, content, by });
    items.add(`file:${file}`);
  }
  const layouts = descIndexLayouts(declared.files.map(({ path: file }) => file));
  const existing = await packageFiles(pkg.root).catch(() => [] as string[]);
  if (layouts.length > 0) {
    // As the package spells it, so a Kept one is replaced.
    const file = existing.find((name) => isDescIndex(name)) ?? DESC_INDEX;
    operations.push({ kind: "write", file, content: descIndex(layouts), by: "the DescIndex the Blueprint's layouts need" });
    items.add(`file:${file}`);
  }

  // Every file the compile writes, the other sections' and this one's so far.
  const writes = new Map(written);
  for (const operation of operations) if (operation.kind === "write" && !writes.has(operation.file)) writes.set(operation.file, operation);
  // The includes list, from the Blueprint's includes and the catalog files it writes outside the standard ones, as a mod's.
  const warnings: string[] = [];
  const listFile = includesFile(existing);
  const wroteList = listFile !== undefined && (record?.entries ?? []).some((entry) => entry.kind === "file" && entry.path === listFile);
  const listWriter = declared.files.find(({ path: file }) => includesFile([file]) !== undefined);
  const ownsList = declared.includes !== undefined || (listWriter === undefined && (listFile === undefined || wroteList));
  const catalogWriters = new Map([...declared.catalogs].map(([file]) => [file, declared.catalogWriters.get(file)!] as const));
  let wroteIncludes = false;
  if (!ownsList) {
    // The list the Blueprint's files write, else the package's own.
    const kept = listWriter ? new Set(listedCatalogs(Buffer.from(listWriter.content).toString("utf8")).map((file) => file.toLowerCase())) : await includedCatalogs(pkg.root, existing);
    for (const [file, by] of catalogWriters) {
      if ((!listWriter && existing.includes(file)) || standardCatalogFile(file) || kept.has(file.toLowerCase())) continue;
      throw new Error(`${by} writes ${file}, which the package's includes list doesn't name: give the Blueprint its includes (the catalog files the list names, in load order), and the compile adds it to the list`);
    }
  } else {
    const queued = new Map([...writes.keys()].map((file) => [file, catalogWriters.get(file) ?? MISSION_COMPILE] as const));
    const removed = [
      ...declared.removals.flatMap(({ removal }) => (removal.kind === "file" ? [removal.path] : [])),
      ...(record?.entries ?? []).flatMap((entry) => (entry.kind === "file" && !queued.has(entry.path) ? [entry.path] : [])),
    ];
    const list = await includesListFor(declared.includes ?? [], { pkg: pkg.root, listFile, existing, queued, removed });
    if (list.files.length > 0) {
      const file = listFile ?? INCLUDES_FILE;
      const includes: Written = { kind: "write", file, content: list.text, by: "the Blueprint's includes" };
      operations.push(includes);
      if (!writes.has(file)) writes.set(file, includes);
      items.add(`file:${file}`);
      wroteIncludes = true;
    }
    warnings.push(...list.warnings);
  }

  // The check expects each removal gone: a part the compile still writes there fails it, the
  // Blueprint's or the Mission's own, in any spelling of a file.
  const listName = (listFile ?? INCLUDES_FILE).toLowerCase();
  const writerOf = (file: string): string =>
    declared.files.find(({ path: other }) => other.toLowerCase() === file.toLowerCase())?.by ?? (wroteIncludes && file.toLowerCase() === listName ? "the Blueprint's includes" : (written.get(file)?.by ?? MISSION_COMPILE));
  const gone: { item: string; reason: string; by: string }[] = [];
  for (const { item, reason, removal } of declared.removals) {
    const file = writtenAs(removal.kind === "file" ? removal.path : removal.file, writes.keys());
    if (file === undefined) continue;
    if (removal.kind === "file") {
      gone.push({ item, reason, by: writerOf(file) });
      continue;
    }
    // A key or keyless line in a strings file the compile writes, merged by key or whole: by another section or by this one.
    const contents = [written.get(file), ...operations.filter((operation): operation is Written => operation.kind === "write" && operation.file.toLowerCase() === file.toLowerCase())]
      .flatMap((operation) => (operation && (typeof operation.content === "string" || operation.content instanceof Uint8Array) ? [Buffer.from(operation.content).toString("utf8")] : []));
    if (!contents.some((content) => stringLines(content, { keyless: true }).lines.some((line) => removalOfLine(removal.file, line, [removal]) !== undefined))) continue;
    const keyWriter = removal.kind === "string" ? (table.keyWriter(removal.file, removal.key) ?? written.get(file)?.keyBy?.get(removal.key)) : undefined;
    gone.push({ item, reason, by: keyWriter ?? writerOf(file) });
  }
  return {
    operations,
    converts: items,
    gone,
    warnings: [...declared.warnings, ...warnings],
    components: Object.keys(table.files).length > 0 ? [{ type: "text", path: "GameText", locale: "enUS" }] : [],
  };
}
