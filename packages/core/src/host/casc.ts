// The game's own files read straight from the install's CASC storage, through the extractor
// SC2_CASC_TOOL names, called as stormex is (tools/README.md):
//
//   $SC2_CASC_TOOL -S <install folder> -I <case-insensitive regex> -x -o <folder>
//
// What it extracts is made on this machine and never committed (ADR-0027). An Asset Mod's game
// file that isn't a model comes this way (asset-sources.ts), and the height-tuner Utility reads the
// stock terrain catalogs and normal maps with it.

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

export const CASC_TOOL_VARIABLE = "SC2_CASC_TOOL";

/** Where installing an extractor is explained. */
const INSTALL_HELP = "https://github.com/TeamAntioch/sc2-adjutant/blob/main/tools/README.md#a-casc-extractor";

/** The mods whose files the game loads in this order: where two have one path, the later one's wins. */
export const STOCK_MODS = ["core", "liberty", "swarm", "void"] as const;

/** The extractor SC2_CASC_TOOL names. Throws, saying how to install one, when it's unset or missing. */
export function cascTool(env: NodeJS.ProcessEnv = process.env): string {
  const tool = env[CASC_TOOL_VARIABLE];
  if (!tool) throw new Error(`${CASC_TOOL_VARIABLE} isn't set. A game file that isn't a model is read from your StarCraft II install with a CASC extractor: install stormex and set ${CASC_TOOL_VARIABLE} to it (${INSTALL_HELP})`);
  if (!existsSync(tool)) throw new Error(`${CASC_TOOL_VARIABLE} is ${tool}, which doesn't exist (${INSTALL_HELP})`);
  return tool;
}

/** A regex source matching a storage path ending in `parts`, any separator between them, any case. */
export const storagePattern = (...parts: string[]): string => `(^|[\\\\/])${parts.map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[\\\\/]")}$`;

/** Extracts every storage path matching one of `patterns` into `folder`. */
export async function extract(install: string, patterns: readonly string[], folder: string, tool = cascTool()): Promise<void> {
  await mkdir(folder, { recursive: true });
  const regex = patterns.length === 1 ? patterns[0]! : `(?:${patterns.join("|")})`;
  const args = ["-S", install, "-I", regex, "-x", "-o", folder];
  try {
    // A JavaScript tool runs through node: Windows starts only programs, never a script by its shebang.
    if (/\.[cm]?js$/i.test(tool)) await promisify(execFile)(process.execPath, [tool, ...args], { maxBuffer: 64 * 1024 * 1024 });
    else await promisify(execFile)(tool, args, { maxBuffer: 64 * 1024 * 1024 });
  } catch (error) {
    const reason = (error as { stderr?: string }).stderr || (error as Error).message;
    throw new Error(`${CASC_TOOL_VARIABLE} (${tool}) couldn't extract ${regex} from ${install}: ${String(reason).trim()}`, { cause: error });
  }
}

/** Every file under `folder`, by its path below it lower-cased with / separators: extractors write paths in any case. */
export async function filesByLowerPath(folder: string): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  if (!existsSync(folder)) return found;
  for (const entry of await readdir(folder, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const full = path.join(entry.parentPath, entry.name);
    found.set(path.relative(folder, full).split(path.sep).join("/").toLowerCase(), full);
  }
  return found;
}

/** A game path (`Assets\Textures\X.dds`) as a storage path pattern and as the lower-case tail an extracted file's path ends in. */
export function gameFile(gamePath: string): { readonly pattern: string; readonly tail: string } {
  const parts = gamePath.split(/[\\/]+/).filter(Boolean);
  return { pattern: storagePattern(...parts), tail: parts.join("/").toLowerCase() };
}

/** The extracted file whose lower-case path ends in `tail`, from the last mod that has it. */
export function findExtracted(files: Map<string, string>, tail: string): string | undefined {
  const matches = [...files.keys()].filter((key) => key === tail || key.endsWith(`/${tail}`));
  const rank = (key: string): number => STOCK_MODS.findIndex((mod) => key.includes(`mods/${mod}.sc2mod/`));
  matches.sort((a, b) => rank(a) - rank(b));
  const last = matches.at(-1);
  return last === undefined ? undefined : files.get(last);
}

/** Reads one game file (`Assets/Textures/X.dds`) from the install, the last mod's that has it. Throws when the storage has none. */
export async function readGameFile(install: string, gamePath: string, tool = cascTool()): Promise<Buffer> {
  const scratch = await mkdtemp(path.join(tmpdir(), "sc2-adjutant-casc-"));
  try {
    const { pattern, tail } = gameFile(gamePath);
    await extract(install, [pattern], scratch, tool);
    const found = findExtracted(await filesByLowerPath(scratch), tail);
    if (!found) throw new Error(`the game's storage in ${install} has no ${gamePath}`);
    return await readFile(found);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
