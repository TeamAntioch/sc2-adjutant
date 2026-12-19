// compileMission holds the Map Package's lock from its first read to its last write (#241), so a
// Kept edit started in between waits for it and lands after it, never lost under the compile's write.
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it, vi } from "vitest";

import { compileMission } from "../../src/map/compile-mission.js";
import { withMissionPackageLock } from "../../src/map/kept-session.js";
import { PackageOutput } from "../../src/map/package-output.js";
import { loadWorkspace } from "../../src/plugins/workspace.js";

const CROSSING = fileURLToPath(new URL("../fixtures/workspaces/crossing/", import.meta.url));
const savedAt = new Date("2026-01-01T00:00:00Z");
const KEPT = `    <ObjectDoodad Id="4444" Position="30,30,8" Rotation="0" Scale="1,1,1" Type="MeinhoffCraterLarge"/>`;

let root: string | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  if (root) await rm(root, { recursive: true, force: true });
  root = undefined;
});

async function crossing() {
  root = await mkdtemp(path.join(tmpdir(), "sc2-adjutant-compile-lock-"));
  await cp(CROSSING, root, { recursive: true });
  const blueprintPath = path.join(root, "missions", "ashen-crossing", "blueprint.json");
  return { workspace: await loadWorkspace(root), blueprintPath };
}

/** Stops every compile just before it writes (PackageOutput.finish): `reached` settles there, `go` lets it write. */
function pauseBeforeWrite() {
  let reach!: () => void;
  const reached = new Promise<void>((resolve) => (reach = resolve));
  let go!: () => void;
  const gate = new Promise<void>((resolve) => (go = resolve));
  const finish = PackageOutput.prototype.finish;
  vi.spyOn(PackageOutput.prototype, "finish").mockImplementation(async function (this: PackageOutput, ...args: Parameters<PackageOutput["finish"]>) {
    reach();
    await gate;
    return finish.apply(this, args);
  });
  return { reached, go };
}

describe("a compile and a Kept edit of the same package", () => {
  it("makes an edit started between the compile's first read and its write wait, then land after it", async () => {
    const { workspace, blueprintPath } = await crossing();
    const { outputDir } = await compileMission(workspace, blueprintPath, undefined, { savedAt });
    const objects = path.join(outputDir, "Objects");

    const { reached, go } = pauseBeforeWrite();
    const events: string[] = [];
    const compiling = compileMission(workspace, blueprintPath, undefined, { savedAt }).then(() => events.push("compiled"));
    await reached;
    // Started from outside the compile, as another session's edit would be.
    const editing = withMissionPackageLock(blueprintPath, async () => {
      events.push("edited");
      await writeFile(objects, (await readFile(objects, "utf8")).replace("</PlacedObjects>", `${KEPT}\n</PlacedObjects>`));
    });
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(events).toEqual([]);

    go();
    await Promise.all([compiling, editing]);
    expect(events).toEqual(["compiled", "edited"]);
    expect(await readFile(objects, "utf8")).toContain(KEPT);
  }, 60_000);

  it("makes an edit of the committed package wait for a compile into a copy of it, which is taken from it", async () => {
    const { workspace, blueprintPath } = await crossing();
    const { outputDir } = await compileMission(workspace, blueprintPath, undefined, { savedAt });
    const objects = path.join(outputDir, "Objects");

    const { reached, go } = pauseBeforeWrite();
    const events: string[] = [];
    const copyDir = path.join(path.dirname(blueprintPath), "output", "1", "Ashen-Crossing-a.SC2Map");
    const compiling = compileMission(workspace, blueprintPath, copyDir, { savedAt, copy: true }).then(() => events.push("copied"));
    await reached;
    const editing = withMissionPackageLock(blueprintPath, async () => {
      events.push("edited");
      await writeFile(objects, (await readFile(objects, "utf8")).replace("</PlacedObjects>", `${KEPT}\n</PlacedObjects>`));
    });
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(events).toEqual([]);

    go();
    await Promise.all([compiling, editing]);
    expect(events).toEqual(["copied", "edited"]);
    expect(await readFile(objects, "utf8")).toContain(KEPT);
    expect(await readFile(path.join(copyDir, "Objects"), "utf8")).not.toContain(KEPT);
  }, 60_000);
});
