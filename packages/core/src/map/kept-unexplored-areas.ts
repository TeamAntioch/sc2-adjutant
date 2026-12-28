// A Kept map's Unexplored Areas (#312), set in place as its playable area is (patch-map-info.ts).
// Beside Kept terrain the package's MapInfo is Kept Content, and a Blueprint that sets
// `unexploredAreas` has the compile write its fog string alone. The record lists what the package
// has from the Blueprint and what was there before (`unexplored-areas`), so the next compile tells
// a change made in the Editor from one made in the Blueprint. Without `unexploredAreas` the
// package's setting is left alone, but for putting back what an earlier compile replaced.

import { type CompileRecord, type CompileRecordEntry, UNEXPLORED_AREAS_ENTRY_NAME } from "../domain/compile-record.js";
import { fogLabelOf, unexploredAreasOf } from "../domain/unexplored-areas.js";
import type { EditorChange } from "./editor-changes.js";

export type UnexploredAreasEntry = Extract<CompileRecordEntry, { kind: "unexplored-areas" }>;

/** The unexplored-areas entries `record` lists: one, or, after a compile cut short between its two saves, the one before it as well, oldest first. */
export const unexploredAreasEntries = (record: CompileRecord | undefined): UnexploredAreasEntry[] => (record?.entries ?? []).filter((entry): entry is UnexploredAreasEntry => entry.kind === "unexplored-areas");

/** Whether the author kept the package's Unexplored Areas from the Blueprint's (compile-map --keep). */
export const keptUnexploredAreas = (record: CompileRecord | undefined): boolean => (record?.kept ?? []).some((entry) => entry.kind === "unexplored-areas");

/**
 * Whether the Editor changed the fog string since the compile that recorded `previous`. After a
 * compile cut short (two entries), MapInfo may not have been written yet, so what was there before
 * is no change either.
 */
export function fogChangedInEditor(previous: readonly UnexploredAreasEntry[], current: string): boolean {
  return previous.length > 0 && !previous.some((entry) => entry.fog === current || (previous.length > 1 && entry.original === current));
}

export type KeptFogPlan = {
  /** The fog string to write into MapInfo; none when it stays as it is. */
  readonly write?: string;
  /** The record's entry; none when the Blueprint doesn't ask, or the author keeps the Editor's. */
  readonly entry?: UnexploredAreasEntry;
  readonly change?: EditorChange;
  /** The author keeps the Editor's, now or since an earlier compile, and the Blueprint still asks for another. */
  readonly kept?: true;
  readonly warning?: string;
};

/**
 * What a compile beside Kept terrain does with the package's fog string, from what MapInfo holds
 * (`current`), what the last compile recorded (`previous`), what the Blueprint asks for (`wanted`,
 * none when it sets no `unexploredAreas`), whether the author kept the Editor's before (`kept`)
 * and what they decide on an Editor change now:
 *
 * - Not asked for: left alone, or, where it is still what a compile wrote, the original put back.
 * - Asked for: written and recorded. The first time, over a setting no compile recorded, a warning
 *   says what it replaced, as nothing tells whether the author set that one in the Editor.
 * - Changed in the Editor since the last compile, to other than what the Blueprint asks: an Editor
 *   change, which stops the compile until it is synced, kept (the compile leaves it from then on)
 *   or discarded. Changed to what the Blueprint asks, it is the package's own, never put back.
 */
export function planKeptFog({
  current,
  previous,
  wanted,
  kept,
  decision,
}: {
  readonly current: string;
  readonly previous: readonly UnexploredAreasEntry[];
  readonly wanted: string | undefined;
  readonly kept: boolean;
  readonly decision: "keep" | "discard" | undefined;
}): KeptFogPlan {
  const edited = fogChangedInEditor(previous, current);
  const original = previous[0]?.original ?? current;
  if (wanted === undefined) return edited || original === current ? {} : { write: original };
  const entry = (from: string): UnexploredAreasEntry => ({ kind: "unexplored-areas", fog: wanted, original: from });
  if (current === wanted) return { entry: entry(edited ? current : original) };
  if (kept) return { kept: true };
  if (edited) {
    const change: EditorChange = {
      entry: previous.at(-1)!,
      name: UNEXPLORED_AREAS_ENTRY_NAME,
      change: "changed in the Editor",
      label: `Unexplored Areas, now ${fogLabelOf(current)}; the Blueprint's unexploredAreas is ${fogLabelOf(wanted)}`,
    };
    if (decision === "keep") return { change, kept: true };
    return decision === "discard" ? { change, write: wanted, entry: entry(original) } : { change };
  }
  const own = unexploredAreasOf(current);
  return {
    write: wanted,
    entry: entry(original),
    ...(previous.length === 0
      ? { warning: `Set the package's Unexplored Areas to ${fogLabelOf(wanted)}, the Blueprint's unexploredAreas, in place of its own, ${fogLabelOf(current)}. If you chose that one in the Editor, ${own ? `set unexploredAreas to "${own}", or ` : ""}remove unexploredAreas and compile again to put it back` }
      : {}),
  };
}
