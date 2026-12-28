// What a capture does about focus, against a fake osascript on the PATH that logs each call.
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { returningFocus, startFocusGuard } from "../focus.ts";

const PATH = process.env.PATH;
let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(path.join(tmpdir(), "sc2-adjutant-focus-"));
});
afterEach(async () => {
  process.env.PATH = PATH;
  await rm(folder, { recursive: true, force: true });
});

/** An osascript that answers 42 for the frontmost process, and logs the pid it's told to bring back. */
async function fakeOsascript(front: string): Promise<() => Promise<string>> {
  const calls = path.join(folder, "calls");
  await writeFile(calls, "");
  const file = path.join(folder, "osascript");
  await writeFile(file, `#!/bin/sh\nif [ $# -eq 2 ]; then ${front}; else echo "back $3" >> "${calls}"; fi\n`);
  await chmod(file, 0o755);
  process.env.PATH = `${folder}:${PATH}`;
  return () => readFile(calls, "utf8");
}

describe.skipIf(process.platform === "win32")("returningFocus", () => {
  it("gives the front back to the app that had it, once the action is done", async () => {
    const calls = await fakeOsascript("echo 42");
    expect(
      await returningFocus(async () => {
        expect(await calls()).toBe("");
        return "done";
      }),
    ).toBe("done");
    expect(await calls()).toBe("back 42\n");
  });

  it("gives it back when the action fails too, and keeps the action's error", async () => {
    const calls = await fakeOsascript("echo 42");
    await expect(returningFocus(() => Promise.reject(new Error("no menu")))).rejects.toThrow("no menu");
    expect(await calls()).toBe("back 42\n");
  });

  it("still runs the action when the front app can't be read, and brings nothing forward", async () => {
    const calls = await fakeOsascript("exit 1");
    expect(await returningFocus(async () => "done")).toBe("done");
    expect(await calls()).toBe("");
  });
});

describe.skipIf(process.platform === "win32")("startFocusGuard", () => {
  it("gives the guard its life and hold, and tells it when the click is done, before it ends", async () => {
    const said = path.join(folder, "said");
    const bin = path.join(folder, "guard");
    await writeFile(bin, `#!/bin/sh\necho "$@" > "${said}.part"\ncat >> "${said}.part"\nmv "${said}.part" "${said}"\n`);
    await chmod(bin, 0o755);
    const guard = startFocusGuard(bin, 120, () => undefined, 5);
    guard.gameOnly();
    guard.giveBack();
    guard.stop();
    await vi.waitFor(async () => expect(await readFile(said, "utf8")).toBe("120 5\ngame\nback\n"), { timeout: 5000 });
  });
});
