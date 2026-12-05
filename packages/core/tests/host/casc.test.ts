// The CASC extractor's game-file reads (host/casc.ts), through a stand-in for stormex that copies
// matching files out of a folder standing in for the install's storage.
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { CASC_TOOL_VARIABLE, cascTool, readGameFile } from "../../src/host/casc.js";

const folders: string[] = [];
afterEach(async () => {
  await Promise.all(folders.splice(0).map((folder) => rm(folder, { recursive: true, force: true })));
});

const FAKE_STORMEX = `#!/usr/bin/env node
import { cpSync, readdirSync } from "node:fs";
import path from "node:path";
const args = process.argv.slice(2);
const value = (flag) => args[args.indexOf(flag) + 1];
const [storage, pattern, out] = [value("-S"), new RegExp(value("-I"), "i"), value("-o")];
for (const file of readdirSync(storage, { recursive: true, withFileTypes: true })) {
  if (!file.isFile()) continue;
  const relative = path.relative(storage, path.join(file.parentPath, file.name));
  if (pattern.test(relative.split(path.sep).join("\\\\"))) cpSync(path.join(storage, relative), path.join(out, relative));
}
`;

async function fakeInstall(files: Record<string, string>): Promise<{ install: string; tool: string }> {
  const root = await mkdtemp(path.join(tmpdir(), "sc2-adjutant-casc-test-"));
  folders.push(root);
  const install = path.join(root, "install");
  for (const [relative, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(install, relative)), { recursive: true });
    await writeFile(path.join(install, relative), text);
  }
  const tool = path.join(root, "fake-stormex.mjs");
  await writeFile(tool, FAKE_STORMEX);
  await chmod(tool, 0o755);
  return { install, tool };
}

describe("readGameFile", () => {
  it("reads a file by its storage path, in any case, the last mod's when two have it", async () => {
    const { install, tool } = await fakeInstall({
      "mods/liberty.sc2mod/base.sc2assets/Assets/Textures/Stone_Normal.dds": "liberty's",
      "mods/void.sc2mod/base.sc2assets/Assets/Textures/Stone_Normal.dds": "void's",
    });
    expect((await readGameFile(install, "Assets\\Textures\\stone_normal.dds", tool)).toString()).toBe("void's");
  });

  it("says when the storage has no such file", async () => {
    const { install, tool } = await fakeInstall({ "mods/core.sc2mod/base.sc2assets/Assets/Textures/Other.dds": "x" });
    await expect(readGameFile(install, "Assets/Textures/Stone_Normal.dds", tool)).rejects.toThrow(/has no Assets\/Textures\/Stone_Normal\.dds/);
  });
});

describe("cascTool", () => {
  it("says how to install an extractor when none is named, or the one named isn't there", () => {
    expect(() => cascTool({})).toThrow(new RegExp(`${CASC_TOOL_VARIABLE} isn't set.*tools/README\\.md#a-casc-extractor`));
    expect(() => cascTool({ [CASC_TOOL_VARIABLE]: "/no/such/stormex" })).toThrow(/\/no\/such\/stormex, which doesn't exist/);
  });
});
