// The Editor checks a compile into a Map Package makes, inside the package's lock (compileMission):
// refuse while the Editor has the package open, since rewriting a map the Editor has open can crash
// it and it keeps the copy it loaded; or, for `refresh` (#739), close the map from the Editor's File
// menu first and open it again once the package is written.

import path from "node:path";

import { runEditorAction } from "../capture/editor-broker-client.js";
import type { Host } from "../host/host.js";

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

/**
 * Opens a map a refresh closed again, and returns the line telling the author so, or that the step
 * is theirs. `compiled` false is a compile that didn't run, so the map opens again as it was.
 */
export async function reopenMap(host: Host, mapPath: string, compiled = true): Promise<string> {
  try {
    await runEditorAction(host, "editor.open", { mapPath }, { ifIdle: true });
    return compiled
      ? "The Editor had the map open: it was closed before the compile and opened again on the new package."
      : "The Editor had the map open: it was closed for the compile, which didn't run, and opened again as it was.";
  } catch (error) {
    const components = path.join(mapPath, "ComponentList.SC2Components");
    return `The Editor had the map open and it was closed for the compile, but the Host Adapter couldn't open it again (${messageOf(error)}): open ${components} in the Editor yourself.`;
  }
}
