// A lock across processes for writing a Map Package. oneAtATime (mcp/tools/mission-files.ts) only
// queues the writes of one process, so two sessions on one package could each read it, then each
// write, and the second would lose the first's changes. This holds a lock file while a compile or a
// Kept edit reads and writes the package.
//
// The lock file is `sc2-adjutant-locks/<hash of the package's real path>.lock` in the machine's
// temp folder, not in the package (nothing to ignore, nothing for a compile to mistake for Kept
// Content). It is made with the exclusive-create flag, so exactly one process makes it, and says
// who made it: `{ pid, startedAt, token }`.
//
// A waiter takes the lock over when its owner can't still be writing: the owner's process is gone
// (signal 0 finds no such pid), or it began longer ago than `staleMs`, or the file is torn (half
// written) and older than `tornMs`. Otherwise it polls until `waitMs` passes, then refuses naming
// the owner. The lock is freed in a `finally`, only if the file is still ours, so a lock taken over
// from a hung owner isn't released from under its new holder.
//
// The writers of one process queue in front of the file, first come first served, with no deadline
// (an MCP server's calls run in the order they came), so only the first in the queue polls the
// file. The tokens this process holds are kept in memory: a lock file naming this process's pid
// with a token it doesn't hold was left by a dead process whose pid was reused, and is taken over.
//
// Taking over has a small race: two waiters can both judge one lock stale. Each moves the stale
// file aside by renaming it, and only one rename finds it; the other then fails to create the lock
// and polls again. A third process that created a fresh lock between a waiter's check and its rename
// could lose it; the window is a few milliseconds and the check re-reads the file just before.
//
// Within one process the lock is re-entrant, so a task that takes a package's lock again (a compile
// that calls a Kept edit) doesn't wait on itself.

import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readFile, realpath, rename, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

export type LockOptions = {
  /** How long to wait for another writer before refusing. Default 30 s. */
  readonly waitMs?: number;
  /** How often to look again. Default 100 ms. */
  readonly pollMs?: number;
  /** A lock begun this long ago is taken over whatever its owner's process is doing. Default 2 hours. */
  readonly staleMs?: number;
  /** A lock file that doesn't parse is taken over once it is this old. Default 2 s. */
  readonly tornMs?: number;
};

type Owner = { readonly pid: number; readonly startedAt: string; readonly token: string };

/** What an option left out is, kept in one place so a test can shorten the wait for every caller. */
export const lockDefaults: Required<LockOptions> = { waitMs: 30_000, pollMs: 100, staleMs: 2 * 3_600_000, tornMs: 2_000 };

const LOCK_DIR = "sc2-adjutant-locks";
const held = new AsyncLocalStorage<ReadonlySet<string>>();
/** The tokens of the lock files this process holds now. */
const heldTokens = new Set<string>();
/** The last writer queued in this process for each lock file. */
const queues = new Map<string, Promise<unknown>>();
/** The last lock path being worked out. */
let naming: Promise<unknown> = Promise.resolve();

/** The lock file for the package at `mapPackage` (made or not): named from the package's real path, so two spellings of it share one. */
export async function lockFileFor(mapPackage: string): Promise<string> {
  const real = await realOf(path.resolve(mapPackage));
  return path.join(tmpdir(), LOCK_DIR, `${createHash("sha256").update(real).digest("hex").slice(0, 32)}.lock`);
}

/** The real path of `file`, made or not: its nearest folder that exists, resolved, then the rest, so a package's lock is the same before and after its folders are made. */
async function realOf(file: string): Promise<string> {
  try {
    return await realpath(file);
  } catch {
    const parent = path.dirname(file);
    return parent === file ? file : path.join(await realOf(parent), path.basename(file));
  }
}

/** Runs `task` holding the cross-process lock on `mapPackage`; frees it however the task ends. */
export async function withPackageLock<T>(mapPackage: string, task: () => Promise<T>, options: LockOptions = {}): Promise<T> {
  // Lock paths are worked out one after another, so writers join their queue in the order they called.
  const named = naming.then(() => lockFileFor(mapPackage));
  naming = named.catch(() => undefined);
  const lock = await named;
  const mine = held.getStore();
  if (mine?.has(lock)) return task();
  return inTurn(lock, async () => {
    const token = await acquire(lock, mapPackage, options);
    heldTokens.add(token);
    try {
      return await held.run(new Set([...(mine ?? []), lock]), task);
    } finally {
      heldTokens.delete(token);
      await release(lock, token);
    }
  });
}

/** Runs `task` after every earlier writer of this process for `lock` has settled. */
function inTurn<T>(lock: string, task: () => Promise<T>): Promise<T> {
  const run = (queues.get(lock) ?? Promise.resolve()).then(task);
  const settled = run.then(
    () => undefined,
    () => undefined,
  );
  queues.set(lock, settled);
  void settled.then(() => {
    if (queues.get(lock) === settled) queues.delete(lock);
  });
  return run;
}

async function acquire(lock: string, mapPackage: string, options: LockOptions): Promise<string> {
  const { waitMs, pollMs, staleMs, tornMs } = { ...lockDefaults, ...options };
  await mkdir(path.dirname(lock), { recursive: true });
  const deadline = Date.now() + waitMs;
  for (;;) {
    const token = randomUUID();
    try {
      const file = await open(lock, "wx");
      try {
        await file.writeFile(JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString(), token } satisfies Owner));
      } finally {
        await file.close();
      }
      return token;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    const owner = await readOwner(lock);
    if (await stale(lock, owner, staleMs, tornMs)) {
      await takeOver(lock, owner);
      continue;
    }
    if (Date.now() >= deadline) {
      const who = owner ? `process ${owner.pid} since ${owner.startedAt}` : "another process";
      throw new Error(`${path.basename(mapPackage)} is being written by ${who}: wait for it to finish, then try again (lock ${lock})`);
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}

/** The lock's owner, or undefined when the file is gone or doesn't parse. */
async function readOwner(lock: string): Promise<Owner | undefined> {
  try {
    const owner = JSON.parse(await readFile(lock, "utf8")) as Partial<Owner>;
    return typeof owner.pid === "number" && typeof owner.startedAt === "string" && typeof owner.token === "string" ? (owner as Owner) : undefined;
  } catch {
    return undefined;
  }
}

async function stale(lock: string, owner: Owner | undefined, staleMs: number, tornMs: number): Promise<boolean> {
  if (!owner) {
    // Torn, or freed between the failed create and this read: only a torn one that has sat is taken.
    const age = await stat(lock).then((info) => Date.now() - info.mtimeMs, () => undefined);
    return age === undefined ? true : age >= tornMs;
  }
  if (Date.now() - Date.parse(owner.startedAt) > staleMs) return true;
  // This process's pid with a token it doesn't hold: a dead process whose pid this one now has.
  if (owner.pid === process.pid) return !heldTokens.has(owner.token);
  try {
    process.kill(owner.pid, 0);
    return false;
  } catch (error) {
    // EPERM means the process exists but isn't ours to signal: it is alive.
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

/** Moves a stale lock aside, if it is still the one judged stale, and removes it. */
async function takeOver(lock: string, judged: Owner | undefined): Promise<void> {
  const now = await readOwner(lock);
  if ((now?.token ?? undefined) !== (judged?.token ?? undefined)) return;
  const aside = `${lock}.stale-${process.pid}-${randomUUID()}`;
  try {
    await rename(lock, aside);
  } catch {
    return;
  }
  await rm(aside, { force: true });
}

async function release(lock: string, token: string): Promise<void> {
  if ((await readOwner(lock))?.token === token) await rm(lock, { force: true });
}
