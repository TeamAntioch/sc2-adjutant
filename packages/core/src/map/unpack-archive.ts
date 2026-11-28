// Unpacks a packed .SC2Map or .SC2Mod (an MPQ archive, read by mpq-archive.ts) into a folder: the
// unpacked package the Editor would save, each file the archive's (listfile) names written byte for
// byte at its path, and the archive's own bookkeeping files left out. Then checks the folder holds
// every listed file, at its size, and nothing else. Import (import-package.ts) unpacks this way.

import { readdir, stat, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { type MpqEntry, openMpqArchive } from "./mpq-archive.js";

/** Writes the package packed in `archive` into the new folder `folder`, as above; gives back the files it holds. */
export async function unpackArchive(archive: string, folder: string): Promise<readonly MpqEntry[]> {
  const opened = await openMpqArchive(archive);
  try {
    const entries = opened.entries;
    checkNames(archive, entries);
    await mkdir(folder);
    for (const entry of entries) {
      const file = path.join(folder, ...entry.name.split("/"));
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, await opened.read(entry.name), { flag: "wx" });
    }
    await checkUnpacked(folder, entries, archive);
    return entries;
  } finally {
    await opened.close();
  }
}

/**
 * Refuses names that can't be written as an unpacked package: one leaving the folder or with an
 * empty part, two that are one file on a disk that ignores case, or a file that is also a folder.
 */
function checkNames(archive: string, entries: readonly MpqEntry[]): void {
  const refuse = (why: string): never => {
    throw new Error(`${archive} can't be unpacked: ${why}`);
  };
  const files = new Map<string, string>();
  for (const { name } of entries) {
    const parts = name.split("/");
    if (/^[a-zA-Z]:/.test(name) || parts.some((part) => part === "" || part === "." || part === ".." || /[\0<>:"|?*]/.test(part))) refuse(`it names a file ${JSON.stringify(name)}, which isn't a path inside a package`);
    const key = name.toLowerCase();
    const other = files.get(key);
    if (other !== undefined) refuse(`it holds both ${other} and ${name}, which are one file on a disk that ignores case`);
    files.set(key, name);
  }
  for (const [key, name] of files) {
    const parts = key.split("/");
    for (let depth = 1; depth < parts.length; depth++) {
      const folder = files.get(parts.slice(0, depth).join("/"));
      if (folder !== undefined) refuse(`it holds a file ${folder} and ${name} inside it`);
    }
  }
}

/**
 * Checks that `folder` holds every file of `entries` at its size, and no other file: an unpacked
 * package that came out whole. `archive` is the archive it came from, for the message.
 */
export async function checkUnpacked(folder: string, entries: readonly MpqEntry[], archive: string): Promise<void> {
  const found = new Map<string, number>();
  for (const entry of await readdir(folder, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath, entry.name);
    found.set(path.relative(folder, file).split(path.sep).join("/"), (await stat(file)).size);
  }
  const problems: string[] = [];
  for (const entry of entries) {
    const size = found.get(entry.name);
    if (size === undefined) problems.push(`${entry.name} is missing`);
    else if (size !== entry.size) problems.push(`${entry.name} is ${size} bytes, not ${entry.size}`);
    found.delete(entry.name);
  }
  for (const name of found.keys()) problems.push(`${name} isn't in the archive`);
  if (problems.length > 0) throw new Error(`${folder}, unpacked from ${archive}, doesn't match the archive: ${problems.slice(0, 10).join("; ")}${problems.length > 10 ? `; and ${problems.length - 10} more` : ""}`);
}
