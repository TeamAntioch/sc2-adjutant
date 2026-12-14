// The capture tour's logic on Windows, apart from the Editor and the game: where the game saves the
// bank, and which documents are capture copies. Pure, so it's tested without SC2. The watch itself
// is core's (watchTour, ADR-0031), driven through the TourWorld in capture-tour.ts.

import path from "node:path";

import { elidedMatches, type EditorState } from "./editor-windows.ts";

/** Where the game saves a bank: `<Documents>\StarCraft II\Banks\<bank>.SC2Bank`, Documents being wherever the shell says. */
export const bankFile = (documents: string, bank: string): string => path.join(documents, "StarCraft II", "Banks", `${bank}.SC2Bank`);

/**
 * The Map Packages in this cache's capture folder (`maps`) that the Editor has open. A document
 * counts when the path it shows can stand for `<maps>\<its name>`, and either shows that path
 * whole or the copy is on disk: an elided path (`C:/.../capture/maps/X.SC2Map`) could be another
 * cache's copy, which isn't this machine's to close.
 */
export function captureCopies(state: EditorState, maps: string, exists: (file: string) => boolean): string[] {
  const copies = new Set<string>();
  for (const document of state.documents) {
    const copy = path.join(maps, path.posix.basename(document.path));
    if (!/\.SC2Map$/i.test(copy) || !elidedMatches(document.path, copy)) continue;
    if (document.path.includes("...") && !exists(copy)) continue;
    copies.add(copy);
  }
  return [...copies];
}
