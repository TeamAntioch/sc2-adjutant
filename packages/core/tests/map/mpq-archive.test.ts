// Reading a packed .SC2Map or .SC2Mod (an MPQ archive) and unpacking it, for Import (#168). The
// archives are built in memory (tests/support/mpq-writer.ts) the way the Editor saves one, from this
// repo's own fixtures; the bzip2 streams are made from them too (tests/fixtures/bzip2/README.md).
// With SC2_PACKED_MAPS set to a folder (or several, joined as PATH is), every packed map and mod
// under it is unpacked and checked as well: Blizzard's and community maps aren't in the repo.
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import { bunzip2 } from "../../src/map/bunzip2.js";
import { deflateSync } from "node:zlib";

import { MAX_FILE_SIZE, MAX_PACKAGE_SIZE, MAX_SECTOR_SHIFT, openMpqArchive } from "../../src/map/mpq-archive.js";
import { checkUnpacked, unpackArchive } from "../../src/map/unpack-archive.js";
import { packageFilesOf, type PackedFile, packMpq, type PackOptions } from "../support/mpq-writer.js";

const FIXTURES = fileURLToPath(new URL("../fixtures/", import.meta.url));
const TEXTURE_SETS = path.join(FIXTURES, "editor-terrain", "texture-sets");

let root: string | undefined;
afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true });
  root = undefined;
});

async function scratch(): Promise<string> {
  root ??= await mkdtemp(path.join(tmpdir(), "sc2-adjutant-mpq-"));
  return root;
}

/** Writes an archive of `files` and gives its path. */
async function archiveOf(files: readonly PackedFile[], options: PackOptions = {}, name = "Packed.SC2Map"): Promise<string> {
  const file = path.join(await scratch(), name);
  await writeFile(file, packMpq(files, options));
  return file;
}

/** The fixture files a packed package here holds: text and binary, one bigger than a sector, one stored bzip2-compressed. */
async function fixtureFiles(): Promise<PackedFile[]> {
  const terrain = await readFile(path.join(TEXTURE_SETS, "t3Terrain.xml"));
  return [
    { name: "MapInfo", data: Uint8Array.from({ length: 300 }, (_, index) => (index * 37) % 256) },
    { name: "t3SyncTextureInfo", data: await readFile(path.join(TEXTURE_SETS, "t3SyncTextureInfo")) },
    { name: "Base.SC2Data/GameData/t3Terrain.xml", data: terrain, bzip2: await readFile(path.join(FIXTURES, "bzip2", "t3Terrain.xml.bz2")) },
    { name: "enUS.SC2Data/LocalizedData/GameStrings.txt", data: Buffer.from("DocInfo/Name=Packed\r\n", "utf8") },
    { name: "Empty.txt", data: new Uint8Array(0) },
  ];
}

describe("bunzip2", () => {
  it("decodes bzip2 streams byte for byte, in one block or several", async () => {
    for (const [stream, original] of [
      ["t3Terrain.xml.bz2", "t3Terrain.xml"],
      ["t3SyncTextureInfo.bz2", "t3SyncTextureInfo"],
    ]) {
      const decoded = bunzip2(await readFile(path.join(FIXTURES, "bzip2", stream!)));
      expect(decoded.equals(await readFile(path.join(TEXTURE_SETS, original!)))).toBe(true);
    }
  });

  it("refuses a stream whose CRC doesn't hold, or that isn't bzip2", async () => {
    const stream = Buffer.from(await readFile(path.join(FIXTURES, "bzip2", "t3Terrain.xml.bz2")));
    // The first block's CRC: after BZh9 and the block's 6-byte magic.
    stream[10]! ^= 0x01;
    expect(() => bunzip2(stream)).toThrow(/block CRC doesn't match/);
    expect(() => bunzip2(Buffer.from("not bzip2"))).toThrow(/no BZh header/);
  });
});

describe("openMpqArchive", () => {
  it("reads each file the (listfile) names, byte for byte, whole, in sectors and bzip2-compressed", async () => {
    const files = await fixtureFiles();
    for (const formatVersion of [3, 0] as const) {
      const archive = await openMpqArchive(await archiveOf(files, { formatVersion }, `v${formatVersion}.SC2Map`));
      try {
        expect(archive.entries).toEqual(files.map((file) => ({ name: file.name, size: file.data.length })));
        for (const file of files) expect((await archive.read(file.name)).equals(Buffer.from(file.data))).toBe(true);
      } finally {
        await archive.close();
      }
    }
  });

  it("keeps one name for a file the (listfile) names again in another case, as MPQ names ignore case", async () => {
    const files = await fixtureFiles();
    const archive = await openMpqArchive(await archiveOf(files, { extraListed: ["MAPINFO"] }));
    try {
      expect(archive.entries.map((entry) => entry.name)).toEqual(files.map((file) => file.name));
    } finally {
      await archive.close();
    }
  });

  it("finds the header after SC2's user-data block, as in a map from Battle.net", async () => {
    const files = await fixtureFiles();
    const userData = Buffer.alloc(0x200);
    userData.writeUInt32LE(0x1b51504d, 0);
    userData.writeUInt32LE(0x100, 4);
    userData.writeUInt32LE(0x200, 8);
    userData.writeUInt32LE(0x10, 12);
    const file = path.join(await scratch(), "Downloaded.SC2Map");
    await writeFile(file, Buffer.concat([userData, packMpq(files)]));
    const archive = await openMpqArchive(file);
    try {
      expect(archive.entries.map((entry) => entry.name)).toEqual(files.map((entry) => entry.name));
      expect((await archive.read("t3SyncTextureInfo")).equals(Buffer.from(files[1]!.data))).toBe(true);
    } finally {
      await archive.close();
    }
  });

  it("refuses what it can't read or would leave out, by name", async () => {
    const files = await fixtureFiles();
    const refused = async (packed: readonly PackedFile[], options: PackOptions = {}) => {
      const file = await archiveOf(packed, options);
      const archive = await openMpqArchive(file);
      try {
        for (const entry of archive.entries) await archive.read(entry.name);
      } finally {
        await archive.close();
      }
    };
    await expect(refused(files, { listfile: false })).rejects.toThrow(/has no \(listfile\)/);
    await expect(refused([...files, { name: "Secret.galaxy", data: Buffer.alloc(64), encrypted: true }])).rejects.toThrow(/Secret\.galaxy is encrypted/);
    await expect(refused([...files, { name: "Lzma.txt", data: Buffer.alloc(4096, 7), mask: 0x12 }])).rejects.toThrow(/Lzma\.txt is compressed with LZMA, and only zlib and bzip2 are read/);
    await expect(refused([...files, { name: "Hidden.txt", data: Buffer.alloc(64, 1), unlisted: true }])).rejects.toThrow(/holds 1 file\(s\) its \(listfile\) doesn't name/);
    await expect(refused(files, { extraListed: ["Gone.txt"] })).rejects.toThrow(/names 1 file\(s\) the archive doesn't hold: Gone\.txt/);
    await expect(refused(files, { hashEntries: 24 })).rejects.toThrow(/not a power of two/);
    const noise = Uint8Array.from({ length: 200 }, (_, index) => (index * 151 + 17) % 256);
    await expect(refused([...files, { name: "Changed.bin", data: noise, corrupt: true }])).rejects.toThrow(/Changed\.bin doesn't match the CRC32 the archive keeps for it/);

    const notMpq = path.join(await scratch(), "Not.SC2Map");
    await writeFile(notMpq, Buffer.alloc(64, 0x41));
    await expect(openMpqArchive(notMpq)).rejects.toThrow(/isn't an MPQ archive/);
  });
});

describe("openMpqArchive against forged sizes and tables", () => {
  /** Opens `file` and reads every entry, as an import does. */
  const readAll = async (file: string) => {
    const archive = await openMpqArchive(file);
    try {
      for (const entry of archive.entries) await archive.read(entry.name);
    } finally {
      await archive.close();
    }
  };
  const noise = (length: number) => Uint8Array.from({ length }, (_, index) => (index * 151 + 17 + (index >> 8)) % 256);

  it("stops a bzip2 or zlib part at its listed size, fast and in little memory", async () => {
    const bomb = await readFile(path.join(FIXTURES, "bzip2", "zeros-200m.bz2"));
    const started = Date.now();
    const rss = process.memoryUsage().rss;
    await expect(readAll(await archiveOf([{ name: "Bomb.bin", data: Buffer.alloc(1), bzip2: bomb, size: 1024 }]))).rejects.toThrow(/Bomb\.bin decompresses to more than its listed 1024 bytes/);
    await expect(readAll(await archiveOf([{ name: "Bomb.bin", data: Buffer.alloc(1), zlib: deflateSync(Buffer.alloc(8 * 2 ** 20)), size: 16384 }]))).rejects.toThrow(/Bomb\.bin decompresses to more than its listed 16384 bytes/);
    expect(Date.now() - started).toBeLessThan(5000);
    expect(process.memoryUsage().rss - rss).toBeLessThan(64 * 2 ** 20);
  });

  it("refuses a listed size over the limits before reading, and a sector size the Editor wouldn't write", async () => {
    const data = Buffer.from("x");
    await expect(readAll(await archiveOf([{ name: "Huge.bin", data, size: 0xfffffff0 }]))).rejects.toThrow(/Huge\.bin would unpack to 4096\.0 MiB, over the 256\.0 MiB a file is read up to/);
    const many = Array.from({ length: Math.ceil(MAX_PACKAGE_SIZE / MAX_FILE_SIZE) + 1 }, (_, index) => ({ name: `Part${index}.bin`, data, size: MAX_FILE_SIZE }));
    await expect(readAll(await archiveOf(many))).rejects.toThrow(/its files would unpack to .* MiB, over the 4096\.0 MiB a package is read up to/);
    await expect(readAll(await archiveOf([{ name: "MapInfo", data }], { headerSectorShift: MAX_SECTOR_SHIFT + 1 }))).rejects.toThrow(/its sector size is 512 << 16/);
  });

  it("refuses a sector table that runs backwards, past its data, or past the file's stored size", async () => {
    const data = noise(4096);
    const altered = (alter: (stored: Buffer) => Buffer) => archiveOf([{ name: "Sectors.bin", data, alter }]);
    await expect(readAll(await altered((stored) => (stored.writeUInt32LE(stored.readUInt32LE(4) + 1, 0), stored)))).rejects.toThrow(/Sectors\.bin's sector table points outside its data/);
    await expect(readAll(await altered((stored) => (stored.writeUInt32LE(stored.length + 100, 4), stored)))).rejects.toThrow(/Sectors\.bin's sector table points outside its data/);
    await expect(readAll(await altered((stored) => stored.subarray(0, 8)))).rejects.toThrow(/Sectors\.bin's sector table is longer than its data/);
  });

  it("refuses a user-data block that points past the end of the file", async () => {
    const userData = Buffer.alloc(0x200);
    userData.writeUInt32LE(0x1b51504d, 0);
    userData.writeUInt32LE(0x10000, 8);
    const file = path.join(await scratch(), "Pointing.SC2Map");
    await writeFile(file, userData);
    await expect(openMpqArchive(file)).rejects.toThrow(/its MPQ header isn't where its user-data block says/);
  });

  it("reads a format-1 header's hi-block table and 64-bit table offsets, and refuses them pointing past the end", async () => {
    const files = await fixtureFiles();
    const archive = await openMpqArchive(await archiveOf(files, { formatVersion: 1 }, "v1.SC2Map"));
    try {
      for (const file of files) expect((await archive.read(file.name)).equals(Buffer.from(file.data))).toBe(true);
    } finally {
      await archive.close();
    }
    await expect(readAll(await archiveOf(files, { formatVersion: 1, hiPositions: [1] }))).rejects.toThrow(/MapInfo's data lies past the end of the file/);
    await expect(openMpqArchive(await archiveOf(files, { formatVersion: 1, tableOffsetHigh: { hash: 1 } }))).rejects.toThrow(/its hash table lies outside the file/);
    await expect(openMpqArchive(await archiveOf(files, { formatVersion: 1, tableOffsetHigh: { block: 1 } }))).rejects.toThrow(/its block table lies outside the file/);
  });
});

describe("unpackArchive", () => {
  it("writes the package each file at its path, then finds every listed file at its size", async () => {
    const files = await fixtureFiles();
    const folder = path.join(await scratch(), "Unpacked.SC2Map");
    const entries = await unpackArchive(await archiveOf(files), folder);
    expect(entries.map((entry) => entry.name)).toEqual(files.map((file) => file.name));
    const written = await packageFilesOf(folder);
    expect(written.map((file) => file.name).sort()).toEqual(files.map((file) => file.name).sort());
    for (const file of files) expect(Buffer.from(written.find((other) => other.name === file.name)!.data).equals(Buffer.from(file.data))).toBe(true);
    expect(existsSync(path.join(folder, "(listfile)"))).toBe(false);
    expect(existsSync(path.join(folder, "(attributes)"))).toBe(false);
  });

  it("refuses names that leave the folder, or that one disk would make one file", async () => {
    const data = Buffer.from("x");
    const folder = path.join(await scratch(), "Bad.SC2Map");
    await expect(unpackArchive(await archiveOf([{ name: "../Outside.txt", data }]), folder)).rejects.toThrow(/isn't a path inside a package/);
    // MPQ names ignore ASCII case only, so these are two files in the archive, and one on a disk that ignores case.
    await expect(unpackArchive(await archiveOf([{ name: "Café.txt", data }, { name: "CAFÉ.txt", data }]), folder)).rejects.toThrow(/both Café\.txt and CAFÉ\.txt/);
    await expect(unpackArchive(await archiveOf([{ name: "Assets", data }, { name: "Assets/Model.m3", data }]), folder)).rejects.toThrow(/a file Assets and Assets\/Model\.m3 inside it/);
    for (const name of ["Assets/CON", "Assets/aux.txt", "Lpt9.dds", "com1.Galaxy", "Folder./MapInfo", "Trailing "]) {
      await expect(unpackArchive(await archiveOf([{ name, data }]), folder), name).rejects.toThrow(/isn't a path inside a package/);
    }
    expect(existsSync(folder)).toBe(false);
  });

  it("writes a folder the archive spells two ways once, in its first spelling, on any disk", async () => {
    const data = Buffer.from("x");
    const folder = path.join(await scratch(), "Folded.SC2Map");
    const entries = await unpackArchive(
      await archiveOf([
        { name: "Base.SC2Data/GameData/A.xml", data },
        { name: "base.SC2Data/gamedata/B.xml", data },
        { name: "BASE.SC2DATA/C.txt", data },
      ]),
      folder,
    );
    expect(entries.map((entry) => entry.name)).toEqual(["Base.SC2Data/GameData/A.xml", "Base.SC2Data/GameData/B.xml", "Base.SC2Data/C.txt"]);
    expect(await readdir(folder)).toEqual(["Base.SC2Data"]);
    expect((await readdir(path.join(folder, "Base.SC2Data"))).sort()).toEqual(["C.txt", "GameData"]);
    expect((await packageFilesOf(folder)).map((file) => file.name)).toEqual(["Base.SC2Data/C.txt", "Base.SC2Data/GameData/A.xml", "Base.SC2Data/GameData/B.xml"]);
  });

  it("checkUnpacked names each file missing, of another size or not in the archive", async () => {
    const folder = path.join(await scratch(), "Checked.SC2Map");
    await unpackArchive(await archiveOf(await fixtureFiles()), folder);
    await checkUnpacked(folder, [...(await fixtureFiles()).map((file) => ({ name: file.name, size: file.data.length }))], "Packed.SC2Map");
    await rm(path.join(folder, "Empty.txt"));
    await writeFile(path.join(folder, "MapInfo"), "short");
    await writeFile(path.join(folder, "Extra.txt"), "extra");
    await expect(checkUnpacked(folder, (await fixtureFiles()).map((file) => ({ name: file.name, size: file.data.length })), "Packed.SC2Map")).rejects.toThrow(
      /doesn't match the archive: MapInfo is 5 bytes, not 300; Empty\.txt is missing; Extra\.txt isn't in the archive/,
    );
  });
});

/** Every file under `dir` whose name ends .SC2Map or .SC2Mod: a packed package. */
async function packedUnder(dir: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (entry.isFile() && /\.sc2(map|mod)$/i.test(entry.name)) found.push(path.join(entry.parentPath, entry.name));
  }
  return found.sort();
}

const PACKED_MAPS = process.env.SC2_PACKED_MAPS;
describe.skipIf(!PACKED_MAPS)("real packed maps and mods (SC2_PACKED_MAPS)", () => {
  it("unpacks each one whole, every file checked against the archive's CRC32 and MD5 and found at its size", { timeout: 3_600_000 }, async () => {
    const archives = (await Promise.all(PACKED_MAPS!.split(path.delimiter).filter(Boolean).map(packedUnder))).flat();
    expect(archives.length).toBeGreaterThan(0);
    for (const archive of archives) {
      const folder = path.join(await scratch(), `${archives.indexOf(archive)}-${path.basename(archive)}`);
      const entries = await unpackArchive(archive, folder);
      expect(entries.length, archive).toBeGreaterThan(0);
      expect((await stat(folder)).isDirectory()).toBe(true);
      await rm(folder, { recursive: true });
    }
  });
});
