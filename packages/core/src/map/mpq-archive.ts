// Reads a packed .SC2Map or .SC2Mod: an MPQ archive. Only reading, of what the Editor writes: a
// header of format version 0 to 3 (at the start, or after the user-data block a Battle.net map has),
// the encrypted hash and block tables, the files the (listfile) names, each one whole or in
// sectors, stored or compressed with zlib or bzip2, checked against the CRC32 and MD5 its
// (attributes) keeps. Anything else is refused by name: an encrypted file, another compression, a
// patch file, tables or offsets outside the archive (as archive protectors leave them), a file the
// (listfile) doesn't name, or a missing (listfile). Written from the MPQ format's public
// description (StormLib, MIT, is the reference reader); no other reader's code was used.
// docs/reference/packed-packages.md says what the Editor's archives hold.

import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import { crc32, inflateSync } from "node:zlib";

import { BunzipLimitError, bunzip2 } from "./bunzip2.js";

/** The files an MPQ archive keeps about itself, which are not part of the package. */
export const MPQ_INTERNAL_FILES = ["(listfile)", "(attributes)", "(signature)"] as const;

export type MpqEntry = {
  /** Its path in the package, with forward slashes, as the (listfile) names it. */
  readonly name: string;
  /** Its size unpacked, in bytes. */
  readonly size: number;
};

export type MpqArchive = {
  /** The package's files, internal ones left out, in the (listfile)'s order. */
  readonly entries: readonly MpqEntry[];
  /** One file's bytes, unpacked and checked against the archive's own CRC32 and MD5 when its (attributes) has them. */
  read(name: string): Promise<Buffer>;
  close(): Promise<void>;
};

const HEADER_MAGIC = 0x1a51504d; // "MPQ\x1A"
const USER_DATA_MAGIC = 0x1b51504d; // "MPQ\x1B"

const FILE_IMPLODE = 0x100;
const FILE_COMPRESS = 0x200;
const FILE_ENCRYPTED = 0x10000;
const FILE_PATCH_FILE = 0x100000;
const FILE_SINGLE_UNIT = 0x1000000;
const FILE_DELETE_MARKER = 0x2000000;
const FILE_SECTOR_CRC = 0x4000000;
const FILE_EXISTS = 0x80000000;

const COMPRESSION_ZLIB = 0x02;
const COMPRESSION_BZIP2 = 0x10;
const COMPRESSION_NAMES: Record<number, string> = { 0x01: "Huffman", 0x02: "zlib", 0x08: "PKWARE implode", 0x10: "bzip2", 0x12: "LZMA", 0x20: "sparse", 0x40: "ADPCM mono", 0x80: "ADPCM stereo" };

/**
 * The most one file may unpack to. The largest file in any Editor-saved archive checked (2026-11-28)
 * was 16 MiB, so this leaves room while keeping a forged size from claiming gigabytes.
 */
export const MAX_FILE_SIZE = 256 * 2 ** 20;
/** The most a whole package may unpack to: the largest checked, a community campaign's mod, is 952 MiB. */
export const MAX_PACKAGE_SIZE = 4 * 2 ** 30;
/** The largest sector-size shift read (512 << 15 is 16 MiB): the Editor writes 3 to 5. */
export const MAX_SECTOR_SHIFT = 15;

const HASH_EMPTY = 0xffffffff;
const HASH_DELETED = 0xfffffffe;

/** MPQ's encryption table: 0x500 values from one seed. */
const CRYPT_TABLE = (() => {
  const table = new Uint32Array(0x500);
  let seed = 0x00100001;
  for (let index = 0; index < 0x100; index++) {
    for (let step = 0, at = index; step < 5; step++, at += 0x100) {
      seed = (seed * 125 + 3) % 0x2aaaab;
      const high = (seed & 0xffff) << 16;
      seed = (seed * 125 + 3) % 0x2aaaab;
      table[at] = (high | (seed & 0xffff)) >>> 0;
    }
  }
  return table;
})();

/**
 * MPQ's hash of a file name, over its UTF-8 bytes: ASCII case and slash direction don't count.
 * `type` 0 places it in the hash table, 1 and 2 check it, 3 is a key.
 */
export function mpqHash(name: string, type: 0 | 1 | 2 | 3): number {
  let seed1 = 0x7fed7fed;
  let seed2 = 0xeeeeeeee;
  for (const char of Buffer.from(name.replaceAll("/", "\\"), "utf8")) {
    const upper = char >= 0x61 && char <= 0x7a ? char - 0x20 : char;
    seed1 = (CRYPT_TABLE[type * 0x100 + upper]! ^ ((seed1 + seed2) >>> 0)) >>> 0;
    seed2 = (upper + seed1 + seed2 + ((seed2 << 5) >>> 0) + 3) >>> 0;
  }
  return seed1;
}

/** Decrypts `data` in place, a whole number of 32-bit words read little-endian, with `key`. */
export function mpqDecrypt(data: Buffer, key: number): void {
  let seed = 0xeeeeeeee;
  for (let at = 0; at + 4 <= data.length; at += 4) {
    seed = (seed + CRYPT_TABLE[0x400 + (key & 0xff)]!) >>> 0;
    const plain = (data.readUInt32LE(at) ^ ((key + seed) >>> 0)) >>> 0;
    data.writeUInt32LE(plain, at);
    key = ((((~key << 21) >>> 0) + 0x11111111) | (key >>> 11)) >>> 0;
    seed = (plain + seed + ((seed << 5) >>> 0) + 3) >>> 0;
  }
}

/** The inverse of mpqDecrypt, for tests that build an archive. */
export function mpqEncrypt(data: Buffer, key: number): void {
  let seed = 0xeeeeeeee;
  for (let at = 0; at + 4 <= data.length; at += 4) {
    seed = (seed + CRYPT_TABLE[0x400 + (key & 0xff)]!) >>> 0;
    const plain = data.readUInt32LE(at);
    data.writeUInt32LE((plain ^ ((key + seed) >>> 0)) >>> 0, at);
    key = ((((~key << 21) >>> 0) + 0x11111111) | (key >>> 11)) >>> 0;
    seed = (plain + seed + ((seed << 5) >>> 0) + 3) >>> 0;
  }
}

type Block = { readonly position: number; readonly packedSize: number; readonly size: number; readonly flags: number };
type Checks = { readonly crc32?: number; readonly md5?: Buffer };

/** Whether the file at the start of `head` (its first bytes) is an MPQ archive, by its header or SC2's user-data block. */
export function isMpqArchive(head: Buffer): boolean {
  if (head.length < 4) return false;
  const magic = head.readUInt32LE(0);
  return magic === HEADER_MAGIC || magic === USER_DATA_MAGIC;
}

/** Opens the MPQ archive at `file` and reads its tables and (listfile); refuses what isn't supported, as above. */
export async function openMpqArchive(file: string): Promise<MpqArchive> {
  const handle = await open(file, "r");
  try {
    const fileSize = (await handle.stat()).size;
    const readAt = async (position: number, length: number): Promise<Buffer> => {
      if (position < 0 || length < 0 || position + length > fileSize) throw new Error(`${file} is damaged or protected: it points past its end (${length} bytes at ${position}, in a file of ${fileSize})`);
      const buffer = Buffer.alloc(length);
      let done = 0;
      while (done < length) {
        const { bytesRead } = await handle.read(buffer, done, length - done, position + done);
        if (bytesRead === 0) throw new Error(`${file} ended early, reading ${length} bytes at ${position}`);
        done += bytesRead;
      }
      return buffer;
    };
    const archive = await readArchive(file, fileSize, readAt);
    return { ...archive, close: () => handle.close() };
  } catch (error) {
    await handle.close();
    throw error;
  }
}

async function readArchive(file: string, fileSize: number, readAt: (position: number, length: number) => Promise<Buffer>): Promise<Omit<MpqArchive, "close">> {
  const refuse = (why: string): never => {
    throw new Error(`${file} can't be imported: ${why}`);
  };
  if (fileSize < 32) refuse("it's too short to be an MPQ archive");
  // The header: at the start, as the Editor saves it, or where SC2's user-data block says, as in a map from Battle.net.
  let base = -1;
  const first = await readAt(0, 16);
  if (first.readUInt32LE(0) === USER_DATA_MAGIC) base = first.readUInt32LE(8);
  else if (first.readUInt32LE(0) === HEADER_MAGIC) base = 0;
  else refuse("it isn't an MPQ archive (a packed .SC2Map or .SC2Mod starts with MPQ)");
  if (base + 32 > fileSize || (await readAt(base, 4)).readUInt32LE(0) !== HEADER_MAGIC) refuse("its MPQ header isn't where its user-data block says (a protected or damaged archive)");
  // Up to the longest header, the rest zero when the file is shorter.
  const header = Buffer.alloc(0xd0);
  (await readAt(base, Math.min(0xd0, fileSize - base))).copy(header);
  const headerSize = header.readUInt32LE(4);
  const version = header.readUInt16LE(12);
  const sectorShift = header.readUInt16LE(14);
  if (sectorShift > MAX_SECTOR_SHIFT) refuse(`its sector size is 512 << ${sectorShift} (a protected or damaged archive)`);
  const sectorSize = 512 << sectorShift;
  if (version > 3) refuse(`its MPQ header is format version ${version}, and only versions 0 to 3 are read`);
  let hashTableOffset = header.readUInt32LE(16);
  let blockTableOffset = header.readUInt32LE(20);
  const hashEntries = header.readUInt32LE(24);
  const blockEntries = header.readUInt32LE(28);
  let hiBlockTableOffset = 0;
  if (version >= 1 && headerSize >= 0x2c) {
    hiBlockTableOffset = Number(header.readBigUInt64LE(32));
    hashTableOffset += header.readUInt16LE(40) * 2 ** 32;
    blockTableOffset += header.readUInt16LE(42) * 2 ** 32;
  }
  if (version >= 2 && headerSize >= 0x44) {
    const het = header.readBigUInt64LE(52);
    const bet = header.readBigUInt64LE(60);
    if ((het !== 0n || bet !== 0n) && hashEntries === 0) refuse("it has only HET and BET tables, which only newer MPQ tools write");
  }
  if (version >= 3 && headerSize >= 0x54) {
    // Version 3 headers give each table's size on disk: one smaller than its entries is compressed, which the Editor doesn't do.
    const hashSize = Number(header.readBigUInt64LE(0x44));
    const blockSize = Number(header.readBigUInt64LE(0x4c));
    if ((hashSize !== 0 && hashSize < hashEntries * 16) || (blockSize !== 0 && blockSize < blockEntries * 16)) refuse("its hash or block table is compressed, which isn't read");
  }
  if (hashEntries === 0 || (hashEntries & (hashEntries - 1)) !== 0) refuse(`its hash table has ${hashEntries} entries, not a power of two (a protected or damaged archive)`);
  if (blockEntries === 0 || blockEntries > fileSize / 16) refuse(`its block table claims ${blockEntries} entries (a protected or damaged archive)`);

  const hashTable = await readAt(base + hashTableOffset, hashEntries * 16).catch(() => refuse("its hash table lies outside the file (a protected or damaged archive)"));
  mpqDecrypt(hashTable, mpqHash("(hash table)", 3));
  const blockTable = await readAt(base + blockTableOffset, blockEntries * 16).catch(() => refuse("its block table lies outside the file (a protected or damaged archive)"));
  mpqDecrypt(blockTable, mpqHash("(block table)", 3));
  const hiPositions = hiBlockTableOffset > 0 ? await readAt(base + hiBlockTableOffset, blockEntries * 2) : undefined;
  const blocks: Block[] = [];
  for (let index = 0; index < blockEntries; index++) {
    const at = index * 16;
    blocks.push({
      position: base + blockTable.readUInt32LE(at) + (hiPositions ? hiPositions.readUInt16LE(index * 2) * 2 ** 32 : 0),
      packedSize: blockTable.readUInt32LE(at + 4),
      size: blockTable.readUInt32LE(at + 8),
      flags: blockTable.readUInt32LE(at + 12),
    });
  }

  /** The block a name points to, through the hash table; undefined when the archive hasn't got it. */
  const blockIndexOf = (name: string): number | undefined => {
    const mask = hashEntries - 1;
    const start = mpqHash(name, 0) & mask;
    const name1 = mpqHash(name, 1);
    const name2 = mpqHash(name, 2);
    for (let step = 0, slot = start; step < hashEntries; step++, slot = (slot + 1) & mask) {
      const at = slot * 16;
      const blockIndex = hashTable.readUInt32LE(at + 12);
      if (blockIndex === HASH_EMPTY) return undefined;
      if (blockIndex === HASH_DELETED) continue;
      if (hashTable.readUInt32LE(at) === name1 && hashTable.readUInt32LE(at + 4) === name2) {
        if (blockIndex >= blockEntries) refuse(`its hash table points ${name} at block ${blockIndex}, past the block table (a protected or damaged archive)`);
        const block = blocks[blockIndex]!;
        if ((block.flags & FILE_EXISTS) === 0 || (block.flags & FILE_DELETE_MARKER) !== 0) return undefined;
        return blockIndex;
      }
    }
    return undefined;
  };

  const readBlock = async (name: string, block: Block): Promise<Buffer> => {
    if (block.flags & FILE_ENCRYPTED) refuse(`${name} is encrypted, which the Editor doesn't do (a protected archive)`);
    if (block.flags & FILE_PATCH_FILE) refuse(`${name} is a patch file, which only the game's own archives hold`);
    if (block.flags & FILE_IMPLODE) refuse(`${name} is compressed with PKWARE implode, which isn't read`);
    if (block.position + block.packedSize > fileSize) refuse(`${name}'s data lies past the end of the file (a protected or damaged archive)`);
    if (block.size > MAX_FILE_SIZE) refuse(tooBig(name, block.size));
    if (block.size === 0) return Buffer.alloc(0);
    const compressed = (block.flags & FILE_COMPRESS) !== 0;
    if (!compressed) {
      if (block.packedSize !== block.size) refuse(`${name} is stored uncompressed, but its sizes differ (${block.packedSize} and ${block.size})`);
      return readAt(block.position, block.size);
    }
    if (block.flags & FILE_SINGLE_UNIT) return unpackUnit(name, await readAt(block.position, block.packedSize), block.size);
    const sectors = Math.ceil(block.size / sectorSize);
    const tableLength = sectors + 1 + (block.flags & FILE_SECTOR_CRC ? 1 : 0);
    if (tableLength * 4 > block.packedSize) refuse(`${name}'s sector table is longer than its data (a protected or damaged archive)`);
    const data = await readAt(block.position, block.packedSize);
    // Each sector unpacked before the whole is put together, so a forged size claims no memory its data doesn't fill.
    const parts: Buffer[] = [];
    for (let sector = 0; sector < sectors; sector++) {
      const start = data.readUInt32LE(sector * 4);
      const end = data.readUInt32LE(sector * 4 + 4);
      if (start > end || end > data.length) refuse(`${name}'s sector table points outside its data (a protected or damaged archive)`);
      const size = Math.min(sectorSize, block.size - sector * sectorSize);
      parts.push(unpackUnit(name, data.subarray(start, end), size));
    }
    return Buffer.concat(parts, block.size);
  };

  /**
   * One sector or single-unit file: stored as it is when it didn't shrink, else a compression byte
   * then the data, decompressed to no more than `size` bytes, so a bomb stops at its listed size.
   */
  const unpackUnit = (name: string, data: Buffer, size: number): Buffer => {
    if (data.length === size) return data;
    if (data.length > size || data.length === 0) refuse(`${name} has a part longer than it unpacks to (a protected or damaged archive)`);
    const mask = data[0]!;
    const body = data.subarray(1);
    let unpacked: Buffer;
    try {
      if (mask === COMPRESSION_ZLIB) unpacked = inflateSync(body, { maxOutputLength: size });
      else if (mask === COMPRESSION_BZIP2) unpacked = bunzip2(body, size);
      else return refuse(`${name} is compressed with ${compressionName(mask)}, and only zlib and bzip2 are read`);
    } catch (error) {
      if (error instanceof BunzipLimitError || (error as NodeJS.ErrnoException).code === "ERR_BUFFER_TOO_LARGE") return refuse(`${name} decompresses to more than its listed ${size} bytes (a protected or damaged archive)`);
      return refuse(`${name} doesn't decompress (${error instanceof Error ? error.message : String(error)})`);
    }
    if (unpacked.length !== size) refuse(`${name} decompresses to ${unpacked.length} bytes, not ${size}`);
    return unpacked;
  };

  const listIndex = blockIndexOf("(listfile)");
  if (listIndex === undefined) refuse("it has no (listfile), so its files' names can't be known (a protected archive, or one saved without names)");
  const listText = (await readBlock("(listfile)", blocks[listIndex!]!)).toString("utf8");
  // Names as listed, spaces kept: a name ending in a space is refused when unpacked, not changed.
  const names = [...new Set(listText.split(/[\r\n;]+/).filter((line) => line.trim() !== ""))];

  // The CRC32 and MD5 the archive keeps for each block, when its (attributes) has them.
  const checks = new Map<number, Checks>();
  const attributesIndex = blockIndexOf("(attributes)");
  if (attributesIndex !== undefined) {
    const attributes = await readBlock("(attributes)", blocks[attributesIndex]!);
    const flags = attributes.length >= 8 ? attributes.readUInt32LE(4) : 0;
    // As many entries as blocks, or, from tools that leave (attributes) and (signature) out, one or two fewer.
    const width = (flags & 1 ? 4 : 0) + (flags & 2 ? 8 : 0) + (flags & 4 ? 16 : 0);
    const counts = [blockEntries, blockEntries - 1, blockEntries - 2].filter((count) => {
      const length = 8 + count * width + (flags & 8 ? Math.ceil(count / 8) : 0);
      return attributes.length === length;
    });
    const count = counts[0];
    if (width > 0 && count !== undefined) {
      let at = 8;
      const crcAt = flags & 1 ? at : -1;
      if (flags & 1) at += count * 4;
      if (flags & 2) at += count * 8;
      const md5At = flags & 4 ? at : -1;
      for (let index = 0; index < count; index++) {
        const crc = crcAt >= 0 ? attributes.readUInt32LE(crcAt + index * 4) : undefined;
        const md5 = md5At >= 0 ? attributes.subarray(md5At + index * 16, md5At + index * 16 + 16) : undefined;
        checks.set(index, { ...(crc !== undefined && crc !== 0 ? { crc32: crc } : {}), ...(md5 && md5.some((byte) => byte !== 0) ? { md5 } : {}) });
      }
    }
  }

  const internal = new Set<string>(MPQ_INTERNAL_FILES.map((name) => name.toLowerCase()));
  const found = new Map<string, number>();
  const taken = new Set<number>();
  const missing: string[] = [];
  for (const raw of names) {
    const name = raw.replaceAll("\\", "/");
    if (internal.has(name.toLowerCase())) continue;
    const index = blockIndexOf(name);
    if (index === undefined) missing.push(name);
    // A name listed again in another case is the same file, as MPQ names ignore ASCII case: the first spelling is kept.
    else if (!taken.has(index)) {
      found.set(name, index);
      taken.add(index);
    }
  }
  if (missing.length > 0) refuse(`its (listfile) names ${missing.length} file(s) the archive doesn't hold: ${missing.slice(0, 5).join(", ")}${missing.length > 5 ? ", …" : ""}`);
  // Every file the hash table holds must be named, or importing would leave it behind.
  const named = new Set([...found.values(), listIndex!, ...(attributesIndex !== undefined ? [attributesIndex] : []), ...[blockIndexOf("(signature)")].filter((index) => index !== undefined)]);
  let unnamed = 0;
  for (let slot = 0; slot < hashEntries; slot++) {
    const blockIndex = hashTable.readUInt32LE(slot * 16 + 12);
    if (blockIndex >= blockEntries) continue;
    const flags = blocks[blockIndex]!.flags;
    if ((flags & FILE_EXISTS) !== 0 && (flags & FILE_DELETE_MARKER) === 0 && !named.has(blockIndex)) unnamed++;
  }
  if (unnamed > 0) refuse(`it holds ${unnamed} file(s) its (listfile) doesn't name, which an import would leave behind`);

  const entries = [...found].map(([name, index]) => ({ name, size: blocks[index]!.size }));
  // Sizes as the archive lists them, refused before anything is read or written.
  const biggest = entries.reduce<MpqEntry | undefined>((most, entry) => (!most || entry.size > most.size ? entry : most), undefined);
  if (biggest && biggest.size > MAX_FILE_SIZE) refuse(tooBig(biggest.name, biggest.size));
  const total = entries.reduce((sum, entry) => sum + entry.size, 0);
  if (total > MAX_PACKAGE_SIZE) refuse(`its files would unpack to ${mib(total)}, over the ${mib(MAX_PACKAGE_SIZE)} a package is read up to (a protected or damaged archive)`);
  return {
    entries,
    read: async (name: string) => {
      const index = found.get(name);
      if (index === undefined) throw new Error(`${file} has no ${name}`);
      const bytes = await readBlock(name, blocks[index]!);
      const check = checks.get(index);
      if (check?.crc32 !== undefined && crc32(bytes) !== check.crc32) refuse(`${name} doesn't match the CRC32 the archive keeps for it`);
      if (check?.md5 && !createHash("md5").update(bytes).digest().equals(check.md5)) refuse(`${name} doesn't match the MD5 the archive keeps for it`);
      return bytes;
    },
  };
}

const mib = (bytes: number) => `${(bytes / 2 ** 20).toFixed(1)} MiB`;

const tooBig = (name: string, size: number) => `${name} would unpack to ${mib(size)}, over the ${mib(MAX_FILE_SIZE)} a file is read up to (a protected or damaged archive)`;

function compressionName(mask: number): string {
  const exact = COMPRESSION_NAMES[mask];
  if (exact) return exact;
  const parts = Object.entries(COMPRESSION_NAMES)
    .filter(([bit]) => Number(bit) !== 0x12 && (mask & Number(bit)) !== 0)
    .map(([, label]) => label);
  return parts.length > 0 ? `${parts.join(" and ")} (mask 0x${mask.toString(16)})` : `an unknown compression (0x${mask.toString(16)})`;
}
