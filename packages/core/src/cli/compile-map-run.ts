// What `npm run compile-map` does with its arguments, apart from loading the machine's Host: the
// compile (compileMission, which holds the package's lock and makes the Editor checks) and what it
// prints. Returns the exit code.

import type { Host } from "../host/host.js";
import { compileMission, describePlaceholders } from "../map/compile-mission.js";
import { EditorChangesError } from "../map/editor-changes.js";
import { EditorOpenError } from "../map/editor-refresh.js";
import { workspaceFor } from "../plugins/workspace.js";
import { type CompileMapArgs } from "./compile-map-args.js";

export type CompileMapOutput = {
  readonly log: (line: string) => void;
  readonly warn: (line: string) => void;
  readonly error: (line: string) => void;
};

export async function runCompileMap({ blueprintPath, outputDir, copy, refresh, decisions }: CompileMapArgs, host: Host, out: CompileMapOutput): Promise<number> {
  let compiled;
  try {
    compiled = await compileMission(await workspaceFor(blueprintPath), blueprintPath, outputDir, { host, decisions, ...(copy ? { copy } : {}), ...(refresh ? { refresh } : {}) });
  } catch (error) {
    // A compile stopped on the Editor, or on the author's Editor changes, says so plainly.
    if (error instanceof EditorOpenError) {
      out.error(error.message);
      out.error(refresh ? "Close the map in the StarCraft II Editor without saving, then compile again." : "Close the map in the StarCraft II Editor without saving, then compile again, or compile with --refresh to have it closed and opened again.");
      return 1;
    }
    if (error instanceof EditorChangesError) {
      out.error(error.message);
      return 1;
    }
    throw error;
  }
  out.log(`Map compiled in ${compiled.outputDir}`);
  if (compiled.reopened) out.log(compiled.reopened);
  const voices = describePlaceholders(compiled.placeholders);
  if (voices) out.log(voices);
  for (const warning of compiled.warnings) out.warn(`Warning: ${warning}`);
  return 0;
}
