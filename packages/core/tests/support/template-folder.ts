// A fixture folder built once per test file, for tests that each change a copy of their own. A
// crossing compile takes most of a second and its copy a few hundredths, so a file whose every
// test starts from the same compiled or imported Mission builds it once.
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll } from "vitest";

/**
 * A function that gives each caller its own copy of one folder: `build` fills a new temp folder
 * the first time a copy is asked for, and every call copies that into another, named from
 * `prefix`. The copy is the caller's to remove; the template is removed when the file's tests end.
 * What `build` writes must hold no path of its own folder, as a copy sits elsewhere.
 *
 * Call it while the test file is being collected (at the top of the file, or of a module it
 * imports), which is when vitest takes the afterAll.
 */
export function templateFolder(prefix: string, build: (root: string) => Promise<void>): () => Promise<string> {
  let folder: string | undefined;
  let built: Promise<string> | undefined;
  afterAll(async () => {
    // A build still running would write into a folder being removed.
    await built?.catch(() => undefined);
    if (folder) await rm(folder, { recursive: true, force: true });
  });
  return async () => {
    built ??= (async () => {
      folder = await mkdtemp(path.join(tmpdir(), `${prefix}template-`));
      await build(folder);
      return folder;
    })();
    const copy = await mkdtemp(path.join(tmpdir(), prefix));
    await cp(await built, copy, { recursive: true });
    return copy;
  };
}
