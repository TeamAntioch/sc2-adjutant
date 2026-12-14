// build_test_map over MCP: a spec in the Workspace, its test map built and handed to the author, and paths outside it refused.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { withPackageLock } from "../../src/map/package-lock.js";
import { connect, copyOf, text } from "./harness.js";

async function setup(fields: Record<string, unknown> = {}) {
  const root = await copyOf("field");
  const dir = path.join(root, "missions", "lava-field");
  const client = await connect(root);
  const compiled = await client.callTool({ name: "compile_map", arguments: { mission: "lava-field" } });
  expect(compiled.isError).toBeFalsy();
  await mkdir(path.join(dir, "tests"), { recursive: true });
  await writeFile(
    path.join(dir, "tests", "waves.json"),
    JSON.stringify({ title: "Waves", base: "../Lava-Field.SC2Map", map: "../output/Waves.SC2Map", buttons: [{ label: "Pause", description: "Waits a second", run: "Wait(1.0, c_timeGame)" }], ...fields }),
  );
  return { dir, client };
}

describe("build_test_map", () => {
  it("builds the map and hands over playing it", async () => {
    const { dir, client } = await setup();
    const reply = await client.callTool({ name: "build_test_map", arguments: { spec: "missions/lava-field/tests/waves.json", play: true } });
    expect(reply.isError).toBeFalsy();
    const map = path.join(dir, "output", "Waves.SC2Map");
    expect(reply.structuredContent).toMatchObject({ map, buttons: 1, warnings: [] });
    expect((reply.structuredContent as { steps: string[] }).steps.at(-1)).toContain("hover over one");
    expect(await readFile(path.join(map, "MapScript.galaxy"), "utf8")).toContain("DebugMenu_Start");
    expect(await readFile(path.join(dir, "Lava-Field.SC2Map", "MapScript.galaxy"), "utf8")).not.toContain("DebugMenu");
  });

  it("writes a clip copy and its clip list beside the test map when the spec has clips", async () => {
    const { dir, client } = await setup({ clips: [{ label: "Pause", description: "Presses Pause", button: "Pause", seconds: 2 }] });
    const reply = await client.callTool({ name: "build_test_map", arguments: { spec: "missions/lava-field/tests/waves.json" } });
    expect(reply.isError).toBeFalsy();
    const clipMap = path.join(dir, "output", "Waves-clips.SC2Map");
    expect(reply.structuredContent).toMatchObject({ clips: 1, clipMap, clipList: path.join(dir, "output", "Waves-clips.json"), warnings: [] });
    expect(text(reply)).toContain("whose Clip Run plays 1 clip for a capture");
    expect(await readFile(path.join(clipMap, "MapScript.galaxy"), "utf8")).toContain("ClipRun_Start");
  });

  it("waits for another writer holding the test map's lock, or its clip copy's, as compile_map does", async () => {
    const { dir, client } = await setup({ clips: [{ label: "Pause", description: "Presses Pause", button: "Pause", seconds: 2 }] });
    for (const locked of ["Waves.SC2Map", "Waves-clips.SC2Map"]) {
      const events: string[] = [];
      let free!: () => void;
      const holding = withPackageLock(path.join(dir, "output", locked), () => new Promise<void>((resolve) => (free = resolve)));
      const building = client.callTool({ name: "build_test_map", arguments: { spec: "missions/lava-field/tests/waves.json" } }).then((reply) => {
        events.push("built");
        return reply;
      });
      await new Promise((resolve) => setTimeout(resolve, 400));
      expect(events, locked).toEqual([]);
      free();
      await holding;
      expect((await building).isError).toBeFalsy();
    }
  });

  it("refuses a path that leaves the Workspace", async () => {
    const { client } = await setup({ map: "../../../../output/Out.SC2Map" });
    const reply = await client.callTool({ name: "build_test_map", arguments: { spec: "missions/lava-field/tests/waves.json" } });
    expect(reply.isError).toBe(true);
    expect(text(reply)).toContain("must be inside the Workspace");
  });
});
