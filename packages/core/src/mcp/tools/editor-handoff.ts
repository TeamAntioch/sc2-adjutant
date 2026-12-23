// What a tool hands the author when the Host Adapter can't do a step in the Editor, as reply text.

import { type Host } from "../../host/host.js";
import type { EditorOpenError } from "../../map/editor-refresh.js";
import type { Handoff } from "../../map/test-in-game.js";

/** A hand-off as reply lines: what the Host Adapter did, why it stopped short, and the author's steps. */
export function describeHandoff(handoff: Handoff): string[] {
  return [
    ...handoff.automated,
    ...(handoff.reason ? [handoff.reason] : []),
    ...(handoff.steps.length ? ["Over to the author:", ...handoff.steps.map((step, index) => `${index + 1}. ${step}`)] : []),
  ];
}

/**
 * When the Host Adapter can tell that the Editor has the Map Package open, the text (for `ctx.fail`) refusing a
 * tool that would rewrite it (rewriting a map the Editor has open can crash it), with the author's
 * steps; otherwise undefined. A host that can't tell lets the tool go ahead.
 */
export async function editorHasOpen(
  host: Host,
  mapPath: string,
  tool: string,
  refusal: string,
): Promise<{ readonly text: string; readonly steps: string[] } | undefined> {
  if (!host.has("editor.checkClosed")) return undefined;
  try {
    await host.run("editor.checkClosed", { mapPath });
    return undefined;
  } catch (error) {
    const steps = closeAndAskAgain(tool);
    const reason = `${refusal}: ${error instanceof Error ? error.message : String(error)}`;
    return { text: [reason, ...describeHandoff({ automated: [], steps })].join("\n"), steps };
  }
}

/** The author's steps when the Editor has a map open that `tool` would rewrite. */
export const closeAndAskAgain = (tool: string): string[] => ["Close the map in the StarCraft II Editor without saving.", `Ask for ${tool} again.`];

/**
 * The text (for `ctx.fail`) of a compile, or a test map's build, refused because of the Editor
 * (editor-refresh.ts): `refusal` and its reason, the author's steps, then what became of a map a refresh closed.
 */
export function editorOpenText(error: EditorOpenError, tool: string, refusal = "Not compiled"): string {
  return [`${refusal}: ${error.reason}`, ...describeHandoff({ automated: [], steps: closeAndAskAgain(tool) }), ...(error.reopened ? [error.reopened] : [])].join("\n");
}
