// Playing a compiled Map Package in the game through the Editor's Test Document, by the Host
// Adapter where it can and as the author's steps where it can't: the hand-off of test_mission,
// build_test_map and the capture tools. In core since #242, so testMission can use it.

import path from "node:path";
import { EditorBusyError, runEditorAction } from "../capture/editor-broker-client.js";
import { type Host } from "../host/host.js";

export type Handoff = {
  /** What the Host Adapter did, as sentences. */
  readonly automated: string[];
  /** Why the Host Adapter stopped short, when it tried and failed. */
  readonly reason?: string;
  readonly steps: string[];
};

/**
 * How long test_mission may spend from the start of its compile to the game starting, in seconds:
 * under an MCP client's usual 60 s request timeout. Test Document gets what the compile leaves,
 * but never less than the minimum, so a slow compile still gets a try.
 */
const TEST_BUDGET_SECONDS = 50;
const TEST_MIN_SECONDS = 15;

/** What is left of the budget for Test Document, in seconds, for a request that began at `started` (Date.now()). */
export const secondsLeft = (started: number): number => Math.max(TEST_MIN_SECONDS, TEST_BUDGET_SECONDS - Math.ceil((Date.now() - started) / 1000));

/**
 * Plays a compiled Map Package in the game through the Editor's Test Document: all of it by the
 * Host Adapter when it can, else whatever it can't do as steps for the author. A capability that
 * fails hands its part over too, with the reason. On a machine that captures it goes through the
 * Editor Broker, refused at once while a capture runs or waits (the reason says which), since it
 * can't wait one out; and no capture starts until the game it starts has quit.
 */
export async function testInGame(
  host: Host,
  mapPath: string,
  seconds: number,
  bankFixture?: { readonly name: string; readonly dir: string },
  /** The author's step once the game runs; by default, playing the Mission. */
  play = "Play the Mission, then quit the game and say what you saw.",
): Promise<Handoff> {
  const components = path.join(mapPath, "ComponentList.SC2Components");
  const openStep = `Open the Map Package in the StarCraft II Editor: File > Open, then choose ${components} (an unpacked Map Package opens through that file, not its folder). If the Editor already has this map open, close it without saving and open it again, since the Editor tests the copy it loaded.`;
  const testSteps = ["Wait until the map has finished loading.", "Choose File > Test Document. The game starts on the map.", play];
  const failed = (what: string, error: unknown) => `The Host Adapter couldn't ${what}: ${error instanceof Error ? error.message : String(error)}`;
  // Busy with a capture: doing it by hand would land in the middle of the capture too.
  const busy = (error: EditorBusyError): Handoff => ({ automated: [], reason: error.message, steps: ["Wait for the Editor to be free, then ask for the test again."] });

  if (host.has("editor.testDocument")) {
    try {
      await runEditorAction(host, "editor.testDocument", { mapPath, seconds, ...(bankFixture ? { bankFixture } : {}) }, { ifIdle: true });
      return { automated: [`Opened it in the Editor and ran Test Document: the game is starting on it${bankFixture ? `, with the banks of the fixture ${bankFixture.name} copied in; your own banks are put back when the game quits` : ""}.`], steps: [testSteps[2]!] };
    } catch (error) {
      if (error instanceof EditorBusyError) return busy(error);
      // A refusal that comes with a fixture is the banks', not the Editor's: doing it by hand would play on the wrong banks.
      if (bankFixture) return { automated: [], reason: failed("run Test Document on the bank fixture", error), steps: ["Fix that, then ask for the test again."] };
      return { automated: [], reason: failed("run Test Document", error), steps: [openStep, ...testSteps] };
    }
  }
  if (host.has("editor.open")) {
    try {
      await runEditorAction(host, "editor.open", { mapPath }, { ifIdle: true });
      return { automated: ["Opened it in the Editor."], steps: testSteps };
    } catch (error) {
      if (error instanceof EditorBusyError) return busy(error);
      return { automated: [], reason: failed("open the Editor", error), steps: [openStep, ...testSteps] };
    }
  }
  return { automated: [], steps: [openStep, ...testSteps] };
}
