// The capture-shots CLI's target (src/cli/capture-shots-args.ts): a Blueprint or a Map Package, and
// the Workspace it sits in, whose known-error list (and its Mission's) the game's logs are read against.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { captureShotsTarget } from "../../src/cli/capture-shots-args.js";
import { WORKSPACE_FILE } from "../../src/plugins/workspace.js";

const folders: string[] = [];
afterEach(async () => {
  await Promise.all(folders.splice(0).map((folder) => rm(folder, { recursive: true, force: true })));
});

async function workspace(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "sc2-adjutant-capture-shots-args-"));
  folders.push(root);
  await writeFile(path.join(root, WORKSPACE_FILE), "{}\n");
  await mkdir(path.join(root, "missions", "m01"), { recursive: true });
  return root;
}

describe("the capture-shots CLI's target", () => {
  it("reads a Blueprint's game logs against its Workspace's known errors", async () => {
    const root = await workspace();
    expect(captureShotsTarget("missions/m01/blueprint.json", root)).toEqual({ source: { blueprintPath: path.join(root, "missions", "m01", "blueprint.json") }, workspaceRoot: root });
  });

  it("reads a Map Package's against the Workspace it is in", async () => {
    const root = await workspace();
    expect(captureShotsTarget("m01/M01.SC2Map/", path.join(root, "missions"))).toEqual({ source: { mapPath: path.join(root, "missions", "m01", "M01.SC2Map") }, workspaceRoot: root });
  });

  it("has no Workspace for a map outside one", async () => {
    const folder = await mkdtemp(path.join(tmpdir(), "sc2-adjutant-capture-shots-args-"));
    folders.push(folder);
    expect(captureShotsTarget("Map.SC2Map", folder)).toEqual({ source: { mapPath: path.join(folder, "Map.SC2Map") } });
  });
});
