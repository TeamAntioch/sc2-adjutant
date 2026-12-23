// build_test_map over MCP: a spec in the Workspace, its test map built and handed to the author, and paths outside it refused.
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { describe, expect, it } from "vitest";

import type { Host } from "../../src/host/host.js";
import { emptyMachineConfig } from "../../src/host/machine-config.js";
import { withPackageLock } from "../../src/map/package-lock.js";
import { connect, copyOf, text } from "./harness.js";

async function setup(fields: Record<string, unknown> = {}, host?: Host) {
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
  return { dir, client: host ? await connect(root, { host }) : client };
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

  describe("with the Editor open", () => {
    const SPEC = { spec: "missions/lava-field/tests/waves.json" };
    const CLIPS = { clips: [{ label: "Pause", description: "Presses Pause", button: "Pause", seconds: 2 }] };

    /** A Host whose Editor has the maps named in `open`; each call is logged as `<capability> <map>`. */
    function editor(open: string[], fails: { readonly check?: string; readonly refresh?: string } = {}) {
      const calls: string[] = [];
      const run = async (name: string, { mapPath }: { mapPath: string }) => {
        const map = path.basename(mapPath);
        calls.push(`${name} ${map}`);
        if (name === "editor.checkClosed") {
          if (fails.check) throw Object.assign(new Error(fails.check), { code: "EDITOR_CHECK_FAILED" });
          if (open.includes(map)) throw new Error(`the Editor has ${map} open`);
        } else if (name === "editor.refresh") {
          if (fails.refresh === map) throw new Error(`the Editor shows unsaved changes in ${map}`);
          open.splice(open.indexOf(map), 1);
        } else open.push(map);
      };
      const has = (name: string) => ["editor.checkClosed", "editor.refresh", "editor.open", "editor.testDocument"].includes(name);
      return { calls, open, host: { machine: emptyMachineConfig(), adapter: undefined, has, run } as unknown as Host };
    }

    it("builds while the Editor has the base map and another map open", async () => {
      const { host, calls } = editor(["Lava-Field.SC2Map", "Other.SC2Map"]);
      const { client } = await setup({}, host);
      const reply = await client.callTool({ name: "build_test_map", arguments: SPEC });
      expect(reply.isError).toBeFalsy();
      expect(reply.structuredContent).toMatchObject({ warnings: [] });
      expect(calls).toEqual(["editor.checkClosed Waves.SC2Map", "editor.checkClosed Waves-clips.SC2Map"]);
    });

    it.each(["Waves.SC2Map", "Waves-clips.SC2Map"])("refuses, writing nothing, while the Editor has %s open", async (map) => {
      const { host } = editor([map]);
      const { dir, client } = await setup(CLIPS, host);
      const reply = await client.callTool({ name: "build_test_map", arguments: SPEC });
      expect(reply.isError).toBe(true);
      expect(text(reply)).toBe(`Not built: the Editor has ${map} open\nOver to the author:\n1. Close the map in the StarCraft II Editor without saving.\n2. Ask for build_test_map again.`);
      expect(existsSync(path.join(dir, "output"))).toBe(false);
    });

    it.each([false, true])("builds with a warning when the check can't tell what is open (refresh %s)", async (refresh) => {
      const { host, calls } = editor([], { check: "couldn't tell whether the Editor has Waves.SC2Map open: AppleEvent timed out. (-1712)" });
      const { dir, client } = await setup({}, host);
      const reply = await client.callTool({ name: "build_test_map", arguments: { ...SPEC, refresh } });
      expect(reply.isError).toBeFalsy();
      const { warnings } = reply.structuredContent as { warnings: string[] };
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toMatch(/timed out\. \(-1712\)\. It was built anyway: if the Editor does have it open, close it there without saving/);
      expect(text(reply)).toContain(`Warning: ${warnings[0]}`);
      expect(existsSync(path.join(dir, "output", "Waves.SC2Map"))).toBe(true);
      // One failure answers for the clip copy too, and nothing is closed on a guess.
      expect(calls).toEqual(["editor.checkClosed Waves.SC2Map"]);
    });

    it("with refresh, closes the open maps, builds, and opens only the test map again", async () => {
      const { host, open } = editor(["Waves.SC2Map", "Waves-clips.SC2Map", "Other.SC2Map"]);
      const { client } = await setup(CLIPS, host);
      const reply = await client.callTool({ name: "build_test_map", arguments: { ...SPEC, refresh: true } });
      expect(reply.isError).toBeFalsy();
      expect(text(reply)).toContain("closed before the build and opened again");
      expect(text(reply)).toContain("clip copy open: it was closed before the build, and left closed");
      expect(open).toEqual(["Other.SC2Map", "Waves.SC2Map"]);
    });

    it("with refresh and play, leaves opening the map to Test Document", async () => {
      const { host, calls } = editor(["Waves.SC2Map"]);
      const { client } = await setup({}, host);
      const reply = await client.callTool({ name: "build_test_map", arguments: { ...SPEC, refresh: true, play: true } });
      expect(reply.isError).toBeFalsy();
      expect(calls).toContain("editor.refresh Waves.SC2Map");
      expect(calls).not.toContain("editor.open Waves.SC2Map");
      expect(calls.at(-1)).toBe("editor.testDocument Waves.SC2Map");
    });

    it("with refresh, builds nothing over unsaved changes, and opens again a map it had closed", async () => {
      const { host, open } = editor(["Waves.SC2Map", "Waves-clips.SC2Map"], { refresh: "Waves-clips.SC2Map" });
      const { dir, client } = await setup(CLIPS, host);
      const reply = await client.callTool({ name: "build_test_map", arguments: { ...SPEC, refresh: true } });
      expect(reply.isError).toBe(true);
      expect(text(reply)).toMatch(/^Not built: the Editor shows unsaved changes in Waves-clips\.SC2Map\n[\s\S]*closed for the build, which didn't run, and opened again as it was/);
      expect(open).toEqual(["Waves-clips.SC2Map", "Waves.SC2Map"]);
      expect(existsSync(path.join(dir, "output"))).toBe(false);
    });

    it("with refresh, opens the map again as it was when the build fails", async () => {
      const { host, open } = editor(["Waves.SC2Map"]);
      const { client } = await setup({ buttons: [{ label: "Go", description: "Runs a trigger", trigger: "No Such Trigger" }] }, host);
      const reply = await client.callTool({ name: "build_test_map", arguments: { ...SPEC, refresh: true } });
      expect(reply.isError).toBe(true);
      expect(text(reply)).toContain("The map has no trigger named No Such Trigger");
      expect(open).toEqual(["Waves.SC2Map"]);
    });
  });
});
