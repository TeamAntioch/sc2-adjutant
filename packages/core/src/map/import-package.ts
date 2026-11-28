// What Import does alike for a Map Package (ADR-0010) and a mod package (ADR-0011): unpacks a packed
// package first, claims the new folder, copies the package into it byte for byte, and leaves nothing
// half-imported when a later step fails. The source is only read.

import { Buffer } from "node:buffer";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, open, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { isMpqArchive, type MpqEntry } from "./mpq-archive.js";
import { checkUnpacked, unpackArchive } from "./unpack-archive.js";

/** The unpacked package an import reads and copies. */
export type SourcePackage = {
  /** The unpacked package's folder: the source itself, or the folder a packed one was unpacked into. */
  readonly dir: string;
  /** The archive `dir` was unpacked from, with the files it holds; undefined for an unpacked source. */
  readonly packed?: { readonly archive: string; readonly entries: readonly MpqEntry[] };
};

/**
 * Runs `work` on the package at `source`: an unpacked package's folder as it is, or a packed one (an
 * MPQ archive file) unpacked into a folder of the same name in a temporary folder, removed after.
 * A file that isn't an MPQ archive is refused, saying what `kind` (".SC2Map" or ".SC2Mod") Import takes.
 */
export async function withSourcePackage<T>(source: string, kind: string, work: (source: SourcePackage) => Promise<T>): Promise<T> {
  if (!existsSync(source) || !(await stat(source)).isFile()) return work({ dir: source });
  const handle = await open(source, "r");
  const head = Buffer.alloc(4);
  try {
    await handle.read(head, 0, 4, 0);
  } finally {
    await handle.close();
  }
  if (!isMpqArchive(head)) throw new Error(`${source} is a file but not a packed ${kind} (an MPQ archive): Import takes a ${kind}, packed or unpacked`);
  const staging = await mkdtemp(path.join(tmpdir(), "sc2-adjutant-unpack-"));
  try {
    const dir = path.join(staging, path.basename(source));
    const entries = await unpackArchive(source, dir);
    return await work({ dir, packed: { archive: source, entries } });
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

/**
 * Makes `dir` (refused with `alreadyThere` when it's there), copies the unpacked package `source`
 * to `target` inside it, checks a packed one's files all came out, then runs `rest`. Made here or
 * refused, so an import running beside this one under the same id is never removed by its cleanup.
 * When the copy or `rest` fails, `dir` is removed and that failure rethrown.
 */
export async function importPackage<T>(source: SourcePackage, dir: string, target: string, alreadyThere: string, rest: () => Promise<T>): Promise<T> {
  await mkdir(path.dirname(dir), { recursive: true });
  try {
    await mkdir(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new Error(alreadyThere);
    throw error;
  }
  try {
    await cp(source.dir, target, { recursive: true, preserveTimestamps: true, errorOnExist: true, force: false });
    if (source.packed) await checkUnpacked(target, source.packed.entries, source.packed.archive);
    return await rest();
  } catch (error) {
    throw await undoing(error, () => rm(dir, { recursive: true, force: true }));
  }
}

/** What an import's note says it did with the package: copied it, or unpacked it. */
export function copiedNote(source: string, packed: SourcePackage["packed"], target: string): string {
  return packed ? `Unpacked ${source} (${packed.entries.length} files, each checked by name and size) to ${target}` : `Copied ${source} to ${target}`;
}

/**
 * Runs every undo step, even after one fails, and gives back the failure that called for them; one
 * that can't be undone is named in its message, so the author knows what's left to clear by hand.
 */
export async function undoing(failure: unknown, ...steps: (() => Promise<unknown>)[]): Promise<unknown> {
  const undone = await Promise.allSettled(steps.map((step) => step()));
  const left = undone.flatMap((result) => (result.status === "rejected" ? [result.reason instanceof Error ? result.reason.message : String(result.reason)] : []));
  if (left.length === 0) return failure;
  const message = failure instanceof Error ? failure.message : String(failure);
  return new Error(`${message} (and it couldn't be undone: ${left.join("; ")})`, { cause: failure });
}
