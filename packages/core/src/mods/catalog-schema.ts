// The game's data schema (data/catalog-schema.json, docs/reference/catalog-schema.md): its
// catalogs, the classes in each, each class's fields, and the shape of each field (its attributes
// with the kind of value each holds, and its nested fields), read from the install's own catalogs
// by scripts/build-catalog-schema.mjs. A generic catalog entry is checked against it before a mod
// compile writes anything: its class must be one of its catalog's, each field one its class has,
// and each value of the kind the field holds.

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { type FieldStruct, type FieldValue, isCommentItem, isCommentKey } from "../domain/catalog-fields.js";
import { GAME_DATA_DIR } from "../domain/mod-blueprint.js";
import { enumNames, NUMBER } from "./catalog-enums.js";
import { type GenericEntry, genericEntryKey } from "./generic-entries.js";

/** A field's shape: its attributes, each with its kind of value, and its nested fields; any when only its name is known. */
export type FieldShape = { readonly attributes?: Readonly<Record<string, ValueKind>>; readonly fields?: Readonly<Record<string, FieldShape>>; readonly text?: ValueKind; readonly any?: true };

/**
 * number, asset (a file path), link:<Catalog> (an entry id), enum:<Enum> (a name, or a list of
 * names, of that enum, when it's sure and the game's headers list it), names:<Enum>+<Enum>… (names
 * of any of those enums, when which one, or its list, isn't sure), string (anything else), any (seen only empty or as a token).
 */
export type ValueKind = "number" | "asset" | "string" | "any" | `link:${string}` | `enum:${string}` | `names:${string}`;

export type CatalogSchema = {
  readonly build: string;
  readonly catalogs: Readonly<Record<string, { readonly file: string; readonly classes: readonly string[]; readonly fields: Readonly<Record<string, FieldShape>> }>>;
  readonly classes: Readonly<Record<string, { readonly catalog: string; readonly fields: readonly string[] }>>;
  /** The names of each enum a kind names. */
  readonly enums: Readonly<Record<string, readonly string[]>>;
  /** The names the Warcraft III co-op mods write in an enum's fields that the enum hasn't. */
  readonly coopNames: Readonly<Record<string, readonly string[]>>;
};

const SCHEMA_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../data/catalog-schema.json");
let loaded: CatalogSchema | undefined;

/** The game's data schema. */
export const catalogSchema = (): CatalogSchema => (loaded ??= JSON.parse(readFileSync(SCHEMA_PATH, "utf8")) as CatalogSchema);

/** The catalog whose own file is `name` (`WaterData.xml` → Water, in any case), if any: the files the game loads from GameData by name. */
export function catalogOfFile(name: string, schema = catalogSchema()): string | undefined {
  const lower = name.toLowerCase();
  return Object.entries(schema.catalogs).find(([, catalog]) => catalog.file.toLowerCase() === lower)?.[0];
}

/** The GameData file `entry` goes in: the one it names, else its catalog's own; undefined for a catalog the game hasn't. */
export function entryFile(entry: Pick<GenericEntry, "catalog" | "file">, schema = catalogSchema()): string | undefined {
  const own = schema.catalogs[entry.catalog]?.file;
  return entry.file ?? (own === undefined ? undefined : `${GAME_DATA_DIR}${own}`);
}

/** A value standing for another until the game reads it: a ##token##, a $const, or empty. Shared with scripts/build-catalog-schema.mjs. */
export const token = (value: string): boolean => value === "" || value.includes("##") || value.startsWith("$") || value.includes("{");

/** What a check finds: the problems, which refuse the entry, and the warnings, which don't. */
export type SchemaFindings = { readonly problems: string[]; readonly warnings: string[] };

/** Why `value` isn't of kind `kind`, or undefined when it is. */
function wrongKind(kind: ValueKind, value: string | number): string | undefined {
  const text = String(value);
  if (token(text)) return undefined;
  if (kind === "number" && !NUMBER.test(text)) return `is a number, not ${JSON.stringify(value)}`;
  if (kind.startsWith("link:") && /[\s\\/]/.test(text)) return `is a link to a ${kind.slice(5)} entry, by its id, not ${JSON.stringify(value)}`;
  return undefined;
}

/**
 * Checks `value` at `where` against an enum kind: each name it holds (one, or a list) must be one of
 * the enum's. Another name is refused only for enum:<Enum>, and not when it differs only in case,
 * is names of the enum with spaces between, or is one the Warcraft III co-op mods write in the
 * enum's fields: those are warned of, as any other is for names:<Enum>+…. A number passes, as an
 * array's index by number, and so does a token.
 */
function checkEnum(where: string, kind: ValueKind, value: string | number, schema: CatalogSchema, found: SchemaFindings): void {
  const certain = kind.startsWith("enum:");
  if (!certain && !kind.startsWith("names:")) return;
  const text = String(value);
  if (token(text) || NUMBER.test(text)) return;
  const names = kind.slice(kind.indexOf(":") + 1).split("+");
  const allowed = names.flatMap((name) => schema.enums[name] ?? []);
  const exact = new Set(allowed);
  const spelling = new Map(allowed.map((name) => [name.toLowerCase(), name]));
  for (const name of enumNames(text)) {
    if (exact.has(name)) continue;
    const held = `${where} holds ${JSON.stringify(name)}`;
    const spelt = spelling.get(name.toLowerCase());
    const parts = name.split(/\s+/).map((part) => spelling.get(part.toLowerCase()));
    if (spelt !== undefined) found.warnings.push(`${held}, which ${list(names)} spells ${spelt}: write it as the game's data does`);
    else if (parts.length > 1 && parts.every((part) => part !== undefined)) found.warnings.push(`${held}, names of ${list(names)} with spaces between: elsewhere the game's data writes ${parts.join(",")}`);
    else {
      const outside = `${held}, which isn't a name of ${list(names)} (nearest: ${closest(name, allowed).join(", ")})`;
      if (!certain) found.warnings.push(`${outside}: the game's data writes ${names.length === 1 ? "its" : "their"} names here; if it isn't a typo, the field may take a name the schema lacks`);
      else if (schema.coopNames[names[0]!]?.includes(name)) found.warnings.push(`${outside}: only the Warcraft III co-op mods write it`);
      else found.problems.push(outside);
    }
  }
}

const list = (names: readonly string[]): string => (names.length === 1 ? names[0]! : `${names.slice(0, -1).join(", ")} or ${names.at(-1)}`);

/** The three of `known` nearest `name`, by edit distance in any case, then alphabetically. */
function closest(name: string, known: readonly string[]): string[] {
  const lower = name.toLowerCase();
  return [...new Set(known)]
    .map((other) => ({ other, distance: editDistance(lower, other.toLowerCase()) }))
    .sort((a, b) => a.distance - b.distance || (a.other < b.other ? -1 : a.other > b.other ? 1 : 0))
    .slice(0, 3)
    .map(({ other }) => other);
}

/** Levenshtein distance: the fewest one-letter insertions, deletions and substitutions from `a` to `b`. */
function editDistance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next.push(Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)));
    row = next;
  }
  return row[b.length]!;
}

const nearest = (name: string, known: readonly string[]): string => {
  const match = known.find((other) => other.toLowerCase() === name.toLowerCase());
  return match ? ` (did you mean ${match}?)` : "";
};

/** Each way `entry` doesn't fit the schema, as `<Class>:<id>: …`; empty when it fits. */
export const schemaProblems = (entry: GenericEntry, schema = catalogSchema()): string[] => schemaCheck(entry, schema).problems;

/** Each doubt the schema raises about `entry` without refusing it, as `<Class>:<id>: …`: a name outside an enum whose list may be incomplete, or one spelt in another case. */
export const schemaWarnings = (entry: GenericEntry, schema = catalogSchema()): string[] => schemaCheck(entry, schema).warnings;

/** The problems and warnings of `entry` against the schema. */
export function schemaCheck(entry: GenericEntry, schema = catalogSchema()): SchemaFindings {
  const name = genericEntryKey(entry);
  const catalog = schema.catalogs[entry.catalog];
  if (!catalog) return { problems: [`${name}: ${entry.catalog} isn't one of the game's catalogs${nearest(entry.catalog, Object.keys(schema.catalogs))}`], warnings: [] };
  const cls = schema.classes[entry.class];
  if (!cls) return { problems: [`${name}: ${entry.class} isn't a class the game has${nearest(entry.class, Object.keys(schema.classes))}`], warnings: [] };
  if (cls.catalog !== entry.catalog) return { problems: [`${name}: ${entry.class} is a class of the ${cls.catalog} catalog, not ${entry.catalog}`], warnings: [] };
  const found: SchemaFindings = { problems: [], warnings: [] };
  for (const [field, value] of Object.entries(entry.fields)) {
    if (isCommentKey(field)) {
      found.problems.push(...commentProblems(`${name}: ${field}`, value));
      continue;
    }
    if (!cls.fields.includes(field)) {
      found.problems.push(`${name}: ${entry.class} has no field ${field}${nearest(field, cls.fields)}`);
      continue;
    }
    checkValue(`${name}: ${field}`, value, catalog.fields[field] ?? { any: true }, schema, found);
  }
  return found;
}

/** Checks `value` at `where` against `shape`, into `found`; a field given as a value is its value attribute. */
function checkValue(where: string, value: FieldValue, shape: FieldShape, schema: CatalogSchema, found: SchemaFindings): void {
  if (shape.any) return;
  if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) {
      if (isCommentItem(item)) found.problems.push(...commentProblems(`${where}[${index}]`, item.$comment));
      else checkValue(`${where}[${index}]`, item, shape, schema, found);
    }
    return;
  }
  if (typeof value === "string" || typeof value === "number") {
    const kind = shape.attributes?.value ?? shape.fields?.value?.attributes?.value;
    if (kind === undefined) found.problems.push(`${where} is a structure (${describe(shape)}), not a value: give it as an object`);
    else checkScalar(where, kind, value, schema, found);
    return;
  }
  for (const [key, member] of Object.entries(value as FieldStruct)) {
    if (key === "$text") {
      if (shape.text === undefined) found.problems.push(`${where} has no text`);
      else if (typeof member === "string" || typeof member === "number") checkEnum(where, shape.text, member, schema, found);
      continue;
    }
    if (isCommentKey(key)) {
      found.problems.push(...commentProblems(`${where}.${key}`, member));
      continue;
    }
    // A structure's value is written as an attribute or as a field of its own (<Height value="…"/>), either way.
    const asAttribute = shape.attributes?.[key] ?? shape.fields?.[key]?.attributes?.value ?? (shape.fields?.[key]?.any ? "any" : undefined) ?? ARRAY_ATTRIBUTES[key];
    if (typeof member === "string" || typeof member === "number") {
      if (asAttribute === undefined) found.problems.push(`${where} has no field ${key}${nearest(key, known(shape))}`);
      else checkScalar(key === "value" ? where : `${where}.${key}`, asAttribute, member, schema, found);
      continue;
    }
    const nested = shape.fields?.[key] ?? (asAttribute === undefined ? undefined : { attributes: { value: asAttribute } });
    if (!nested) {
      found.problems.push(`${where} has no field ${key}${nearest(key, known(shape))}`);
      continue;
    }
    checkValue(`${where}.${key}`, member, nested, schema, found);
  }
}

/** Checks a scalar `value` at `where` against `kind`: of the kind, then, for an enum, one of its names. */
function checkScalar(where: string, kind: ValueKind, value: string | number, schema: CatalogSchema, found: SchemaFindings): void {
  const wrong = wrongKind(kind, value);
  if (wrong) found.problems.push(`${where} ${wrong}`);
  else checkEnum(where, kind, value, schema, found);
}

/** The problems of a comment's text `value` at `where`: one XML lets a comment hold, with no -- and no - at its end. */
function commentProblems(where: string, value: FieldValue): string[] {
  if (typeof value !== "string") return [`${where} is a comment's text, not ${JSON.stringify(value)}`];
  if (value.includes("-->")) return [`${where} holds -->, which would end the comment early`];
  if (value.includes("--") || value.endsWith("-")) return [`${where} holds --, or ends in -, which a comment can't`];
  return [];
}

/** What any field element may carry: its place in an array, and that it removes the parent's. */
const ARRAY_ATTRIBUTES: Readonly<Record<string, ValueKind>> = { index: "string", removed: "number" };

const known = (shape: FieldShape): string[] => [...Object.keys(shape.attributes ?? {}), ...Object.keys(shape.fields ?? {})];

const describe = (shape: FieldShape): string => known(shape).slice(0, 6).join(", ") || "nothing";

/** The generic entries failed the schema: each problem, naming its entry. */
export class CatalogSchemaError extends Error {
  readonly problems: readonly string[];
  constructor(problems: readonly string[]) {
    super([`${problems.length} generic catalog entr${problems.length === 1 ? "y problem" : "y problems"} against the game's data schema, so nothing is compiled:`, ...problems.map((problem) => `  ${problem}`)].join("\n"));
    this.problems = problems;
    this.name = "CatalogSchemaError";
  }
}
