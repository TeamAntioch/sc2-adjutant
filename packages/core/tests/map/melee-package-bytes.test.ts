// Every file of a compiled melee map, byte for byte: what the melee orchestrator (ADR-0032, #247)
// writes. The snapshot was taken from the single writer it replaced, so a change in it is a change
// in what a mapper's melee map is, not a move.
import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, describe, expect, it } from "vitest";

import { readMeleeMapBlueprint, writeMeleeMap } from "../../src/map/compile-melee-map.js";

const FIXTURE = fileURLToPath(new URL("../fixtures/melee/two-spawns.json", import.meta.url));
const savedAt = new Date("2026-10-31T00:00:00Z");
const dirs: string[] = [];

afterAll(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

/** Each file of the package at `root`, by its path, as its SHA-256. */
async function fingerprints(root: string): Promise<Record<string, string>> {
  const files = (await readdir(root, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile()).map((entry) => path.relative(root, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"));
  const hashes = await Promise.all(files.sort().map(async (file) => [file, createHash("sha256").update(await readFile(path.join(root, file))).digest("hex")] as const));
  return Object.fromEntries(hashes);
}

async function compiled(change: (blueprint: Awaited<ReturnType<typeof readMeleeMapBlueprint>>) => object = (blueprint) => blueprint) {
  const dir = await mkdtemp(path.join(tmpdir(), "sc2-adjutant-melee-bytes-"));
  dirs.push(dir);
  const outputDir = path.join(dir, "map.SC2Map");
  const { warnings } = await writeMeleeMap(change(await readMeleeMapBlueprint(FIXTURE)) as never, outputDir, { savedAt });
  return { warnings, files: await fingerprints(outputDir) };
}

describe("a melee map's package", { timeout: 60_000 }, () => {
  it("is written byte for byte as before", async () => {
    expect(await compiled()).toMatchSnapshot();
  });

  it("with lighting and its own textures, carries the tileset's CTerrain override, byte for byte as before", async () => {
    const textures = ["KorhalCityEx2_8", "KorhalCityEx2_7", "KorhalCityEx2_6", "KorhalCityEx2_5", "KorhalCityEx2_4", "KorhalCityEx2_3", "KorhalCityEx2_2", "KorhalCityEx2_1"];
    expect(await compiled((blueprint) => ({ ...blueprint, lighting: "AiurDay", textures }))).toMatchSnapshot();
  });
});
