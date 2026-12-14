// What `npm run compile-map` does on a machine whose Editor has the package open: it refuses as the
// MCP tool does, writing nothing, and with --refresh closes the map, compiles, and opens it again (#241).
import { cp, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import { parseCompileMapArgs } from "../../src/cli/compile-map-args.js";
import { runCompileMap } from "../../src/cli/compile-map-run.js";
import type { Host } from "../../src/host/host.js";
import { emptyMachineConfig } from "../../src/host/machine-config.js";

const CROSSING = fileURLToPath(new URL("../fixtures/workspaces/crossing/", import.meta.url));

let root: string | undefined;
afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true });
  root = undefined;
});

async function crossing() {
  root = await mkdtemp(path.join(tmpdir(), "sc2-adjutant-compile-map-cli-"));
  await cp(CROSSING, root, { recursive: true });
  const mission = path.join(root, "missions", "ashen-crossing");
  return { mission, blueprintPath: path.join(mission, "blueprint.json") };
}

/** An Editor with the map open until editor.refresh closes it; every capability it's asked for is logged. */
function editorHost({ refresh = true } = {}): Host & { calls: string[] } {
  const calls: string[] = [];
  let open = true;
  const capabilities = ["editor.checkClosed", ...(refresh ? ["editor.refresh", "editor.open"] : [])];
  return {
    machine: emptyMachineConfig(),
    adapter: undefined,
    has: (name) => capabilities.includes(name),
    run: (async (name: string) => {
      calls.push(name);
      if (name === "editor.checkClosed" && open) throw new Error("the Editor has Ashen-Crossing.SC2Map open");
      if (name === "editor.refresh") open = false;
      if (name === "editor.open") open = true;
    }) as Host["run"],
    calls,
  };
}

function output() {
  const lines: { log: string[]; warn: string[]; error: string[] } = { log: [], warn: [], error: [] };
  return { lines, out: { log: (line: string) => lines.log.push(line), warn: (line: string) => lines.warn.push(line), error: (line: string) => lines.error.push(line) } };
}

describe("compile-map", () => {
  it("refuses a package the Editor has open, as compile_map does, writing nothing", async () => {
    const { mission, blueprintPath } = await crossing();
    const { lines, out } = output();

    expect(await runCompileMap(parseCompileMapArgs([blueprintPath]), editorHost({ refresh: false }), out)).toBe(1);
    expect(lines.error[0]).toBe("Not compiled: the Editor has Ashen-Crossing.SC2Map open");
    expect(lines.error[1]).toMatch(/Close the map in the StarCraft II Editor without saving.*--refresh/);
    expect(await readdir(mission)).not.toContain("Ashen-Crossing.SC2Map");
  });

  it("with --refresh, closes the map in the Editor, compiles, and opens it again", async () => {
    const { mission, blueprintPath } = await crossing();
    const host = editorHost();
    const { lines, out } = output();

    expect(await runCompileMap(parseCompileMapArgs([blueprintPath, "--refresh"]), host, out)).toBe(0);
    expect(host.calls).toEqual(["editor.checkClosed", "editor.refresh", "editor.checkClosed", "editor.open"]);
    expect(lines.log).toContain("The Editor had the map open: it was closed before the compile and opened again on the new package.");
    expect(await readdir(mission)).toContain("Ashen-Crossing.SC2Map");
  }, 30_000);
});
