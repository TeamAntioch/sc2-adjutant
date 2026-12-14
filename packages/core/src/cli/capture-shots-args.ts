// The capture-shots CLI's target: a Mission's Blueprint or a Map Package, by its path as typed, and
// the Workspace it is in, whose known-error list (and a Blueprint's Mission's own) the game's logs
// are read against, as capture_shots reads them.

import path from "node:path";

import { workspaceRootFor } from "../plugins/workspace.js";

export type CaptureShotsTarget = {
  readonly source: { readonly blueprintPath: string } | { readonly mapPath: string };
  readonly workspaceRoot?: string;
};

/** The map `mapArg` names, resolved from `cwd`, and the Workspace holding it, when it is in one. */
export function captureShotsTarget(mapArg: string, cwd: string): CaptureShotsTarget {
  const target = path.resolve(cwd, mapArg);
  const source = target.endsWith(".SC2Map") ? { mapPath: target } : { blueprintPath: target };
  const workspaceRoot = workspaceRootFor(target);
  return { source, ...(workspaceRoot ? { workspaceRoot } : {}) };
}
