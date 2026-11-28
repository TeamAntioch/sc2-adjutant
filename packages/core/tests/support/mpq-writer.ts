// A packed .SC2Map or .SC2Mod built in memory, laid out as the Editor saves one (seen in packed maps
// it saved, 2026-11-28): a 208-byte format-3 header at the start, encrypted hash and block tables,
// small files whole and larger ones in sectors with a sector CRC table, each compressed with zlib or
// (from bytes a test gives) bzip2, a (listfile) with backslashes and CRLF, and an (attributes) with
// each file's CRC32 and MD5. Options break it the ways the reader must refuse. Tests only: core
// reads archives and never writes one.
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { crc32, deflateSync } from "node:zlib";

import { mpqEncrypt, mpqHash } from "../../src/map/mpq-archive.js";

const FILE_COMPRESS = 0x200;
const FILE_ENCRYPTED = 0x10000;
const FILE_SINGLE_UNIT = 0x1000000;
const FILE_SECTOR_CRC = 0x4000000;
const FILE_EXISTS = 0x80000000;

export type PackedFile = {
  readonly name: string;
  readonly data: Uint8Array;
  /** A bzip2 stream of `data`, to store it bzip2-compressed whole; else it's zlib, whole or in sectors by size. */
  readonly bzip2?: Uint8Array;
  /** Stored with this compression byte in front of its zlib data instead of zlib's own, as an archive compressed some other way. */
  readonly mask?: number;
  /** Flagged as encrypted, as archive protectors do. */
  readonly encrypted?: boolean;
  /** Left out of the (listfile), though the archive holds it. */
  readonly unlisted?: boolean;
  /** Its bytes changed after its CRC32 and MD5 are recorded. */
  readonly corrupt?: boolean;
  /** A zlib stream to store whole in place of `data`'s, as a decompression bomb does. */
  readonly zlib?: Uint8Array;
  /** The size the block table lists, in place of `data`'s. */
  readonly size?: number;
  /** Changes the stored bytes (sector table and sectors, or the whole unit) before they're written. */
  readonly alter?: (stored: Buffer) => Buffer;
};

export type PackOptions = {
  /** Sector size as a shift of 512: the Editor uses 5 (16 KiB); small here so a test file spans several. */
  readonly sectorShift?: number;
  /** Header format version: 3 as the Editor writes it (208 bytes), 1 (44 bytes, with a hi-block table) or 0 (32 bytes). */
  readonly formatVersion?: 0 | 1 | 3;
  /** Format 1: each block's high 16 bits of position, in the hi-block table (all 0 by default). */
  readonly hiPositions?: readonly number[];
  /** Format 1 and up: the high 16 bits of the hash and block tables' offsets (0 by default). */
  readonly tableOffsetHigh?: { readonly hash?: number; readonly block?: number };
  /** The sector shift the header gives, in place of the one the files were written with. */
  readonly headerSectorShift?: number;
  readonly listfile?: boolean;
  /** Names in the (listfile) the archive doesn't hold. */
  readonly extraListed?: readonly string[];
  readonly attributes?: boolean;
  /** The hash table's entry count; by default a power of two with room. */
  readonly hashEntries?: number;
};

/** The files of the unpacked package at `dir`, by path with forward slashes, in path order. */
export async function packageFilesOf(dir: string): Promise<PackedFile[]> {
  const files: PackedFile[] = [];
  for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath, entry.name);
    files.push({ name: path.relative(dir, file).split(path.sep).join("/"), data: await readFile(file) });
  }
  return files.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** An MPQ archive of `files`, as above. */
export function packMpq(files: readonly PackedFile[], options: PackOptions = {}): Buffer {
  const sectorSize = 512 << (options.sectorShift ?? 1);
  const formatVersion = options.formatVersion ?? 3;
  const headerSize = formatVersion === 3 ? 0xd0 : formatVersion === 1 ? 0x2c : 0x20;
  const listed = files.filter((file) => !file.unlisted).map((file) => file.name.replaceAll("/", "\\"));
  const all: PackedFile[] = [...files];
  if (options.listfile !== false) all.push({ name: "(listfile)", data: Buffer.from([...listed, ...(options.extraListed ?? [])].map((name) => `${name}\r\n`).join(""), "utf8") });
  const withAttributes = options.attributes !== false;
  const blockCount = all.length + (withAttributes ? 1 : 0);

  const chunks: Buffer[] = [];
  let offset = headerSize;
  const blocks: { position: number; packedSize: number; size: number; flags: number }[] = [];
  const store = (file: PackedFile) => {
    const data = Buffer.from(file.data);
    let flags = FILE_EXISTS | FILE_COMPRESS | (file.encrypted ? FILE_ENCRYPTED : 0);
    let stored: Buffer;
    if (file.bzip2 || file.zlib) {
      flags |= FILE_SINGLE_UNIT;
      stored = Buffer.concat([Buffer.from([file.bzip2 ? 0x10 : 0x02]), Buffer.from(file.bzip2 ?? file.zlib!)]);
    } else if (data.length <= sectorSize) {
      flags |= FILE_SINGLE_UNIT;
      stored = unit(data, file.mask);
    } else {
      flags |= FILE_SECTOR_CRC;
      const sectors: Buffer[] = [];
      for (let at = 0; at < data.length; at += sectorSize) sectors.push(unit(data.subarray(at, at + sectorSize), file.mask));
      const table = Buffer.alloc((sectors.length + 2) * 4);
      let position = table.length;
      sectors.forEach((sector, index) => {
        table.writeUInt32LE(position, index * 4);
        position += sector.length;
      });
      table.writeUInt32LE(position, sectors.length * 4);
      const crcs = Buffer.alloc(sectors.length * 4);
      table.writeUInt32LE(position + crcs.length, (sectors.length + 1) * 4);
      stored = Buffer.concat([table, ...sectors, crcs]);
    }
    if (file.corrupt) stored[stored.length - 1]! ^= 0xff;
    if (file.alter) stored = file.alter(stored);
    blocks.push({ position: offset, packedSize: stored.length, size: file.size ?? data.length, flags });
    chunks.push(stored);
    offset += stored.length;
  };
  for (const file of all) store(file);
  if (withAttributes) {
    const attributes = Buffer.alloc(8 + blockCount * 20);
    attributes.writeUInt32LE(100, 0);
    attributes.writeUInt32LE(1 | 4, 4);
    all.forEach((file, index) => {
      attributes.writeUInt32LE(crc32(file.data), 8 + index * 4);
      createHash("md5").update(file.data).digest().copy(attributes, 8 + blockCount * 4 + index * 16);
    });
    all.push({ name: "(attributes)", data: attributes });
    store(all.at(-1)!);
  }

  const hashEntries = options.hashEntries ?? Math.max(16, 2 ** Math.ceil(Math.log2(all.length * 2)));
  const hashTable = Buffer.alloc(hashEntries * 16, 0xff);
  all.forEach((file, blockIndex) => {
    const mask = hashEntries - 1;
    let slot = mpqHash(file.name, 0) & mask;
    while (hashTable.readUInt32LE(slot * 16 + 12) !== 0xffffffff) slot = (slot + 1) & mask;
    hashTable.writeUInt32LE(mpqHash(file.name, 1), slot * 16);
    hashTable.writeUInt32LE(mpqHash(file.name, 2), slot * 16 + 4);
    hashTable.writeUInt32LE(0, slot * 16 + 8);
    hashTable.writeUInt32LE(blockIndex, slot * 16 + 12);
  });
  const blockTable = Buffer.alloc(blocks.length * 16);
  blocks.forEach((block, index) => {
    blockTable.writeUInt32LE(block.position, index * 16);
    blockTable.writeUInt32LE(block.packedSize, index * 16 + 4);
    blockTable.writeUInt32LE(block.size, index * 16 + 8);
    blockTable.writeUInt32LE(block.flags >>> 0, index * 16 + 12);
  });
  mpqEncrypt(hashTable, mpqHash("(hash table)", 3));
  mpqEncrypt(blockTable, mpqHash("(block table)", 3));
  const hashTableOffset = offset;
  const blockTableOffset = offset + hashTable.length;
  const hiTable = formatVersion === 1 ? Buffer.alloc(blocks.length * 2) : Buffer.alloc(0);
  (options.hiPositions ?? []).forEach((high, index) => hiTable.writeUInt16LE(high, index * 2));
  const hiTableOffset = blockTableOffset + blockTable.length;
  const archiveSize = hiTableOffset + hiTable.length;

  const header = Buffer.alloc(headerSize);
  header.writeUInt32LE(0x1a51504d, 0);
  header.writeUInt32LE(headerSize, 4);
  header.writeUInt32LE(archiveSize, 8);
  header.writeUInt16LE(formatVersion, 12);
  header.writeUInt16LE(options.headerSectorShift ?? options.sectorShift ?? 1, 14);
  header.writeUInt32LE(hashTableOffset, 16);
  header.writeUInt32LE(blockTableOffset, 20);
  header.writeUInt32LE(hashEntries, 24);
  header.writeUInt32LE(blocks.length, 28);
  if (formatVersion >= 1) {
    if (formatVersion === 1) header.writeBigUInt64LE(BigInt(hiTableOffset), 0x20);
    header.writeUInt16LE(options.tableOffsetHigh?.hash ?? 0, 0x28);
    header.writeUInt16LE(options.tableOffsetHigh?.block ?? 0, 0x2a);
  }
  if (formatVersion === 3) {
    header.writeBigUInt64LE(BigInt(archiveSize), 0x2c);
    header.writeBigUInt64LE(BigInt(hashTable.length), 0x44);
    header.writeBigUInt64LE(BigInt(blockTable.length), 0x4c);
  }
  return Buffer.concat([header, ...chunks, hashTable, blockTable, hiTable]);
}

/** One sector or whole file: zlib after its compression byte, or as it is when that's no smaller. */
function unit(data: Buffer, mask = 0x02): Buffer {
  const packed = Buffer.concat([Buffer.from([mask]), deflateSync(data)]);
  return packed.length < data.length ? packed : data;
}
