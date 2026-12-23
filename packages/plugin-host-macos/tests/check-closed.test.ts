// editor.checkClosed (index.ts) against a fake osascript on the PATH: what it says when System Events
// lists the Editor's windows, and when it can't, which core tells apart by the error's code.
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import type { HostContext } from "@team-antioch/sc2-adjutant/plugin-sdk";
import { afterEach, describe, expect, it } from "vitest";

import plugin from "../index.ts";

const MAP = "/Users/me/repos/campaign/missions/m1/output/Test.SC2Map";
const PATH = process.env.PATH;
const folders: string[] = [];
afterEach(async () => {
  process.env.PATH = PATH;
  await Promise.all(folders.splice(0).map((folder) => rm(folder, { recursive: true, force: true })));
});

/** Puts an osascript with this shell body first on the PATH. */
async function osascript(body: string): Promise<void> {
  const folder = await mkdtemp(path.join(tmpdir(), "sc2-adjutant-osascript-"));
  folders.push(folder);
  const file = path.join(folder, "osascript");
  await writeFile(file, `#!/bin/sh\n${body}\n`);
  await chmod(file, 0o755);
  process.env.PATH = `${folder}${path.delimiter}${PATH}`;
}

const check = () => plugin.capabilities!["editor.checkClosed"]!({ mapPath: MAP }, {} as HostContext);

describe.skipIf(process.platform === "win32")("editor.checkClosed", () => {
  it("passes while the Editor has only other maps open", async () => {
    await osascript(`echo "Terrain - [/Users/me/repos/campaign/missions/m1/M1.SC2Map/*] - StarCraft II Editor"`);
    await expect(check()).resolves.toBeUndefined();
  });

  it("says the map is open, with no code, when a window shows it", async () => {
    await osascript(`echo "Terrain - [${MAP}/] - StarCraft II Editor"`);
    const error = await check().catch((caught: unknown) => caught);
    expect(error).toMatchObject({ message: expect.stringContaining("the Editor has Test.SC2Map open") });
    expect(error).not.toHaveProperty("code");
  });

  it("says it couldn't tell when System Events times out", async () => {
    await osascript(`echo "execution error: System Events got an error: AppleEvent timed out. (-1712)" >&2; exit 1`);
    await expect(check()).rejects.toMatchObject({ code: "EDITOR_CHECK_FAILED", message: expect.stringMatching(/couldn't tell whether the Editor has Test\.SC2Map open: .*\(-1712\)/) });
  });

  it("gives up on an osascript that hangs, and says it couldn't tell", async () => {
    await osascript("exec sleep 60");
    await expect(check()).rejects.toMatchObject({ code: "EDITOR_CHECK_FAILED", message: expect.stringContaining("no answer within 12 s") });
  }, 20_000);
});
