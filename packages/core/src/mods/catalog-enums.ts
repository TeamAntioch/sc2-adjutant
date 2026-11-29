// The game's enums, for its data schema (docs/reference/catalog-schema.md, "Enum names"): read from
// the install's GameData headers and Editor strings, and told of a field from the names Blizzard
// writes in it. scripts/build-catalog-schema.mjs builds the schema with these, and the check
// (catalog-schema.ts) splits a value into names as the builder does.

/** An enum's names, and whether the headers list them or only the Editor's strings do. */
export type GameEnum = { readonly names: Set<string>; readonly header: boolean };
export type GameEnums = Map<string, GameEnum>;

/** A number as the game reads one: an integer or a decimal, with an exponent or not. */
export const NUMBER = /^-?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i;

/** The names a value holds: one, or a list split at , and ; with - (a target filter's empty side) left out. */
export const enumNames = (value: string): string[] =>
  value
    .split(/[,;]/)
    .map((part) => part.trim())
    .filter((part) => part !== "" && part !== "-");

/** Adds the enums a header lists to `enums`: each `//  E<Enum>` section's `const string c_…Name = "<name>";` lines, the classes' (EClassId…) aside. */
export function addHeaderEnums(header: string, enums: GameEnums): void {
  let current: string | undefined;
  for (const line of header.split(/\r?\n/)) {
    const section = /^\/\/\s+(E\w+)\s*$/.exec(line)?.[1];
    if (section) {
      current = section.startsWith("EClassId") ? undefined : section;
      continue;
    }
    const name = /^const string c_\w+Name = "(\w+)";/.exec(line)?.[1];
    if (!current || !name) continue;
    if (!enums.has(current)) enums.set(current, { names: new Set(), header: true });
    enums.get(current)!.names.add(name);
  }
}

/**
 * Adds the names the Editor's strings show to `enums`: EDSTR_ENUMNAME_E<Enum> names an enum, and
 * EDSTR_ENUMVAL_e_<enum><Name> a name of it, by the longest enum it starts with. Returns the enums
 * left with no names: most shorten the enum in their names' keys (EAbilArmMagazineFlag's are
 * e_abilArmMagFlag…), with no rule to say how.
 */
export function addEditorEnums(strings: string, enums: GameEnums): string[] {
  const editor = [...strings.matchAll(/^EDSTR_ENUMNAME_E(\w+)=/gm)].map((match) => ({ name: `E${match[1]}`, prefix: `e_${match[1]![0]!.toLowerCase()}${match[1]!.slice(1)}` }));
  editor.sort((a, b) => b.prefix.length - a.prefix.length);
  for (const match of strings.matchAll(/^EDSTR_ENUMVAL_(e_\w+)=/gm)) {
    const value = match[1]!;
    const owner = editor.find(({ prefix }) => value.startsWith(prefix) && value.length > prefix.length);
    if (!owner) continue;
    if (!enums.has(owner.name)) enums.set(owner.name, { names: new Set(), header: false });
    enums.get(owner.name)!.names.add(value.slice(owner.prefix.length));
  }
  return editor.map(({ name }) => name).filter((name) => !enums.has(name));
}

/** The fewest names Blizzard must write in a field before one enum is sure enough to refuse by. */
const CERTAIN = 3;

/**
 * The kind of a field Blizzard writes `names` in, and the enums it names: the enums holding every
 * one of them, when at least two aren't numbers (EAnimProp's 00 to 99 aren't a vector's 56,48).
 * enum:<Enum> when only one does, the headers list it and at least three names say so; otherwise
 * names:<Enum>+<Enum>…. Undefined when no enum holds them all.
 */
export function enumKind(names: Iterable<string>, enums: GameEnums): { readonly kind: `enum:${string}` | `names:${string}`; readonly enums: readonly string[] } | undefined {
  const written = [...new Set(names)];
  const words = written.filter((name) => !NUMBER.test(name)).length;
  if (words < 2) return undefined;
  const could = [...enums].filter(([, { names: held }]) => written.every((name) => held.has(name)));
  if (could.length === 0) return undefined;
  const found = could.map(([name]) => name).sort();
  const certain = found.length === 1 && could[0]![1].header && words >= CERTAIN;
  return { kind: certain ? `enum:${found[0]!}` : `names:${found.join("+")}`, enums: found };
}
