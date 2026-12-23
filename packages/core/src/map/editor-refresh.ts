// The Editor checks a compile into a Map Package makes, inside the package's lock (compileMission):
// refuse while the Editor has the package open, since rewriting a map the Editor has open can crash
// it and it keeps the copy it loaded; or, for `refresh` (#739), close the map from the Editor's File
// menu first and open it again once the package is written. A test map's build makes the same checks,
// but goes ahead with a warning when the Host can't tell what is open (closeTestMaps).

import path from "node:path";

import { runEditorAction } from "../capture/editor-broker-client.js";
import type { Host } from "../host/host.js";
import type { EditorCheckFailed } from "../plugins/plugin-api.js";

/**
 * A compile that didn't run because of the Editor: it has the package open, or a refresh couldn't
 * close it. `reason` is the Host's; `reopened` is the line saying what became of a map the refresh
 * closed, opened again as it was. The message is "Not compiled: <reason>", then that line.
 */
export class EditorOpenError extends Error {
  readonly reason: string;
  readonly reopened: string | undefined;

  constructor(reason: string, reopened?: string) {
    super([`Not compiled: ${reason}`, ...(reopened ? [reopened] : [])].join("\n"));
    this.name = "EditorOpenError";
    this.reason = reason;
    this.reopened = reopened;
  }
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * For `refresh`: when the Editor has the package open, closes it from the File menu through the
 * Host Adapter's editor.refresh, which refuses (closing nothing) while the document has unsaved
 * changes, so the author's work is never lost. True when a map was closed, to be opened again with
 * `reopenMap`; throws EditorOpenError when it can't close it.
 */
export async function closeForRefresh(host: Host, mapPath: string): Promise<boolean> {
  if (!host.has("editor.refresh")) throw new EditorOpenError("this machine's Host Adapter can't close and reopen a map in the Editor (editor.refresh)");
  const open = host.has("editor.checkClosed") ? await host.run("editor.checkClosed", { mapPath }).then(() => false, () => true) : true;
  if (!open) return false;
  try {
    await runEditorAction(host, "editor.refresh", { mapPath }, { ifIdle: true });
    return true;
  } catch (error) {
    throw new EditorOpenError(messageOf(error));
  }
}

/** Throws EditorOpenError when the Host can tell the Editor has `mapPath` open; a host that can't tell lets the compile go ahead. */
export async function refuseEditorOpen(host: Host, mapPath: string, reopened?: () => Promise<string>): Promise<void> {
  if (!host.has("editor.checkClosed")) return;
  try {
    await host.run("editor.checkClosed", { mapPath });
  } catch (error) {
    throw new EditorOpenError(messageOf(error), reopened ? await reopened() : undefined);
  }
}

/** Whether an editor.checkClosed rejection says it couldn't tell, rather than that the map is open. */
const couldNotTell = (error: unknown): error is EditorCheckFailed => error instanceof Error && (error as Partial<EditorCheckFailed>).code === "EDITOR_CHECK_FAILED";

/**
 * Makes sure the Editor has none of a build's throwaway maps open before they are rewritten.
 * Throws EditorOpenError when it has one, unless `refresh` closes it (never one with unsaved
 * changes); a map already closed is opened again if a later one refuses. When the Host can't tell,
 * the build goes ahead, since only a throwaway copy is at stake: `warning` says what to do if one
 * was open after all. `closed` lists the maps it closed.
 */
export async function closeTestMaps(host: Host, maps: readonly string[], refresh: boolean): Promise<{ readonly closed: readonly string[]; readonly warning?: string }> {
  const closed: string[] = [];
  if (!host.has("editor.checkClosed")) return { closed };
  for (const map of maps) {
    try {
      await host.run("editor.checkClosed", { mapPath: map });
    } catch (error) {
      // The next check would most likely fail as slowly, so one failure answers for the rest.
      if (couldNotTell(error)) {
        return { closed, warning: `${messageOf(error)}. It was built anyway: if the Editor does have it open, close it there without saving and open it again, since the Editor keeps the copy it loaded and saving that would overwrite this build` };
      }
      try {
        if (!refresh) throw error;
        if (await closeForRefresh(host, map)) closed.push(map);
      } catch (refusal) {
        const first = closed[0];
        throw new EditorOpenError(refusal instanceof EditorOpenError ? refusal.reason : messageOf(refusal), first !== undefined ? await reopenMap(host, first, false, "build") : undefined);
      }
    }
  }
  return { closed };
}

/**
 * Opens a map a refresh closed again, and returns the line telling the author so, or that the step
 * is theirs. `compiled` false is a compile that didn't run, so the map opens again as it was.
 * `work` is what the map was closed for.
 */
export async function reopenMap(host: Host, mapPath: string, compiled = true, work: "compile" | "build" = "compile"): Promise<string> {
  try {
    await runEditorAction(host, "editor.open", { mapPath }, { ifIdle: true });
    return compiled
      ? `The Editor had the map open: it was closed before the ${work} and opened again on the new package.`
      : `The Editor had the map open: it was closed for the ${work}, which didn't run, and opened again as it was.`;
  } catch (error) {
    const components = path.join(mapPath, "ComponentList.SC2Components");
    return `The Editor had the map open and it was closed for the ${work}, but the Host Adapter couldn't open it again (${messageOf(error)}): open ${components} in the Editor yourself.`;
  }
}
