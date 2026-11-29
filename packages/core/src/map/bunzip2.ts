// A bzip2 decoder, for the parts of a packed .SC2Map or .SC2Mod the Editor compresses with bzip2
// (Node has zlib, not bzip2). Written from the bzip2 format: blocks of Huffman-coded move-to-front
// symbols over a Burrows-Wheeler transform, with run-length coding on either side. Each block's CRC
// and the stream's are checked. Randomised blocks, which no bzip2 since 0.9.5 writes, are refused.

import { Buffer } from "node:buffer";

const BLOCK_MAGIC_HIGH = 0x314159;
const BLOCK_MAGIC_LOW = 0x265359;
const END_MAGIC_HIGH = 0x177245;
const END_MAGIC_LOW = 0x385090;
const MAX_CODE_LENGTH = 20;
const MAX_SELECTORS = 18002;
const GROUP_SIZE = 50;

/** bzip2's CRC32: the big-endian form, polynomial 0x04c11db7. */
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index++) {
    let crc = index << 24;
    for (let bit = 0; bit < 8; bit++) crc = crc & 0x80000000 ? (crc << 1) ^ 0x04c11db7 : crc << 1;
    table[index] = crc >>> 0;
  }
  return table;
})();

/** Reads bits most significant first, up to 24 at a time, through a window of at most 31. */
class BitReader {
  private at = 0;
  private bits = 0;
  private count = 0;
  constructor(private readonly data: Uint8Array) {}

  read(n: number): number {
    while (this.count < n) {
      if (this.at >= this.data.length) throw new Error("bzip2 data ends early");
      this.bits = (this.bits << 8) | this.data[this.at++]!;
      this.count += 8;
    }
    this.count -= n;
    return (this.bits >>> this.count) & ((1 << n) - 1);
  }

  bit(): number {
    if (this.count === 0) {
      if (this.at >= this.data.length) throw new Error("bzip2 data ends early");
      this.bits = this.data[this.at++]!;
      this.count = 8;
    }
    this.count--;
    return (this.bits >>> this.count) & 1;
  }

  read32(): number {
    return ((this.read(16) << 16) | this.read(16)) >>> 0;
  }
}

type Table = { readonly minLength: number; readonly limit: Int32Array; readonly base: Int32Array; readonly perm: Int32Array };

/** A canonical Huffman table's decoding limits from its code lengths, as bzip2 assigns codes: by length, then symbol. */
function decodeTable(lengths: Uint8Array, alphaSize: number): Table {
  let minLength = MAX_CODE_LENGTH;
  let maxLength = 0;
  for (let symbol = 0; symbol < alphaSize; symbol++) {
    minLength = Math.min(minLength, lengths[symbol]!);
    maxLength = Math.max(maxLength, lengths[symbol]!);
  }
  const perm = new Int32Array(alphaSize);
  let next = 0;
  for (let length = minLength; length <= maxLength; length++) for (let symbol = 0; symbol < alphaSize; symbol++) if (lengths[symbol] === length) perm[next++] = symbol;
  const base = new Int32Array(MAX_CODE_LENGTH + 2);
  for (let symbol = 0; symbol < alphaSize; symbol++) base[lengths[symbol]! + 1]!++;
  for (let length = 1; length < base.length; length++) base[length]! += base[length - 1]!;
  const limit = new Int32Array(MAX_CODE_LENGTH + 2).fill(-1);
  let code = 0;
  for (let length = minLength; length <= maxLength; length++) {
    code += base[length + 1]! - base[length]!;
    limit[length] = code - 1;
    code <<= 1;
  }
  for (let length = minLength + 1; length <= maxLength; length++) base[length] = ((limit[length - 1]! + 1) << 1) - base[length]!;
  return { minLength, limit, base, perm };
}

function decodeSymbol(bits: BitReader, table: Table): number {
  let length = table.minLength;
  let code = bits.read(length);
  while (code > table.limit[length]!) {
    if (++length > MAX_CODE_LENGTH) throw new Error("bzip2 data has a bad Huffman code");
    code = (code << 1) | bits.bit();
  }
  const index = code - table.base[length]!;
  if (index < 0 || index >= table.perm.length) throw new Error("bzip2 data has a bad Huffman code");
  return table.perm[index]!;
}

/** Thrown when a stream would unpack to more than the limit it was given. */
export class BunzipLimitError extends Error {}

/**
 * Decompresses one bzip2 stream (BZh…), checking every block's CRC and the stream's. It stops with
 * a BunzipLimitError as soon as the output would pass `maxSize` bytes, so a stream forged to unpack
 * to gigabytes costs no more than `maxSize`. Memory grows with what is unpacked, not with `maxSize`.
 */
export function bunzip2(data: Uint8Array, maxSize = Number.MAX_SAFE_INTEGER): Buffer {
  if (data.length < 4 || data[0] !== 0x42 || data[1] !== 0x5a || data[2] !== 0x68 || data[3]! < 0x31 || data[3]! > 0x39) throw new Error("not bzip2 data (no BZh header)");
  const maxBlock = (data[3]! - 0x30) * 100000;
  const bits = new BitReader(data.subarray(4));
  let out = new Uint8Array(Math.min(maxSize, 1 << 16));
  let length = 0;
  let tt = new Uint32Array(Math.min(maxBlock, 1 << 16));
  const tooLong = () => new BunzipLimitError(`bzip2 data unpacks to more than ${maxSize} bytes`);
  const room = (needed: number) => {
    if (needed > maxBlock) throw new Error("bzip2 block is longer than its size allows");
    // Every 5 symbols before the last run-length step unpack to at least 4 bytes, so a block this long would pass the limit.
    if (needed > Math.ceil((maxSize - length) * 1.25) + 5) throw tooLong();
    if (needed <= tt.length) return;
    const bigger = new Uint32Array(Math.min(maxBlock, Math.max(needed, tt.length * 2)));
    bigger.set(tt);
    tt = bigger;
  };
  let streamCrc = 0;
  const symbols = new Uint8Array(256);
  const front = new Uint8Array(256);
  const counts = new Uint32Array(256);
  for (;;) {
    const high = bits.read(24);
    const low = bits.read(24);
    if (high === END_MAGIC_HIGH && low === END_MAGIC_LOW) {
      if (bits.read32() !== streamCrc) throw new Error("bzip2 stream CRC doesn't match");
      return Buffer.from(out.buffer, out.byteOffset, length);
    }
    if (high !== BLOCK_MAGIC_HIGH || low !== BLOCK_MAGIC_LOW) throw new Error("bzip2 data has a bad block header");
    const blockCrc = bits.read32();
    if (bits.bit()) throw new Error("bzip2 data has a randomised block, which isn't read");
    const origin = bits.read(24);

    // The bytes the block uses.
    let inUse = 0;
    const used = bits.read(16);
    for (let group = 0; group < 16; group++) {
      if (!(used & (0x8000 >>> group))) continue;
      const inGroup = bits.read(16);
      for (let index = 0; index < 16; index++) if (inGroup & (0x8000 >>> index)) symbols[inUse++] = group * 16 + index;
    }
    if (inUse === 0) throw new Error("bzip2 block uses no bytes");
    const alphaSize = inUse + 2;

    const groups = bits.read(3);
    if (groups < 2 || groups > 6) throw new Error("bzip2 block has a bad table count");
    const selectorCount = bits.read(15);
    if (selectorCount === 0) throw new Error("bzip2 block has no selectors");
    const order = [0, 1, 2, 3, 4, 5];
    const selectors = new Uint8Array(Math.min(selectorCount, MAX_SELECTORS));
    for (let index = 0; index < selectorCount; index++) {
      let position = 0;
      while (bits.bit()) if (++position >= groups) throw new Error("bzip2 block has a bad selector");
      const table = order[position]!;
      for (; position > 0; position--) order[position] = order[position - 1]!;
      order[0] = table;
      if (index < selectors.length) selectors[index] = table;
    }

    const tables: Table[] = [];
    for (let group = 0; group < groups; group++) {
      const lengths = new Uint8Array(alphaSize);
      let codeLength = bits.read(5);
      for (let symbol = 0; symbol < alphaSize; symbol++) {
        for (;;) {
          if (codeLength < 1 || codeLength > MAX_CODE_LENGTH) throw new Error("bzip2 block has a bad code length");
          if (!bits.bit()) break;
          codeLength += bits.bit() ? -1 : 1;
        }
        lengths[symbol] = codeLength;
      }
      tables.push(decodeTable(lengths, alphaSize));
    }

    // Huffman, then move-to-front and the zero runs (RUNA and RUNB, in bijective base 2), into tt's low bytes.
    const endOfBlock = alphaSize - 1;
    for (let index = 0; index < inUse; index++) front[index] = index;
    counts.fill(0);
    let count = 0;
    let run = 0;
    let runWeight = 1;
    let selector = 0;
    let left = 0;
    let table = tables[0]!;
    for (;;) {
      if (left === 0) {
        if (selector >= selectors.length) throw new Error("bzip2 block runs out of selectors");
        table = tables[selectors[selector++]!]!;
        left = GROUP_SIZE;
      }
      left--;
      const symbol = decodeSymbol(bits, table);
      if (symbol <= 1) {
        run += runWeight << symbol;
        runWeight <<= 1;
        if (run > maxBlock) throw new Error("bzip2 block has too long a run");
        continue;
      }
      if (run > 0) {
        const byte = symbols[front[0]!]!;
        room(count + run);
        counts[byte]! += run;
        tt.fill(byte, count, count + run);
        count += run;
        run = 0;
        runWeight = 1;
      }
      if (symbol === endOfBlock) break;
      let position = symbol - 1;
      const value = front[position]!;
      for (; position > 0; position--) front[position] = front[position - 1]!;
      front[0] = value;
      const byte = symbols[value]!;
      room(count + 1);
      counts[byte]!++;
      tt[count++] = byte;
    }
    if (origin >= count) throw new Error("bzip2 block's origin is past its end");

    // The inverse Burrows-Wheeler transform: each entry's high bits link to the next.
    let sum = 0;
    for (let byte = 0; byte < 256; byte++) {
      const here = counts[byte]!;
      counts[byte] = sum;
      sum += here;
    }
    for (let index = 0; index < count; index++) {
      const byte = tt[index]! & 0xff;
      tt[counts[byte]!++]! |= index << 8;
    }

    // Undo the first run-length coding (four alike, then a count of more), checking the block's CRC.
    let crc = 0xffffffff;
    let position = tt[tt[origin]! >>> 8]!;
    let last = -1;
    let alike = 0;
    for (let index = 0; index < count; index++) {
      const byte = position & 0xff;
      position = tt[position >>> 8]!;
      let repeat = 1;
      let value = byte;
      if (alike === 4) {
        repeat = byte;
        value = last;
        alike = 0;
        last = -1;
      } else if (byte === last) alike++;
      else {
        last = byte;
        alike = 1;
      }
      if (repeat === 0) continue;
      if (length + repeat > maxSize) throw tooLong();
      if (length + repeat > out.length) {
        const bigger = new Uint8Array(Math.min(maxSize, Math.max(out.length * 2, length + repeat)));
        bigger.set(out.subarray(0, length));
        out = bigger;
      }
      for (let copy = 0; copy < repeat; copy++) {
        out[length++] = value;
        crc = (crc << 8) ^ CRC_TABLE[((crc >>> 24) ^ value) & 0xff]!;
      }
    }
    crc = ~crc >>> 0;
    if (crc !== blockCrc) throw new Error("bzip2 block CRC doesn't match");
    streamCrc = (((streamCrc << 1) | (streamCrc >>> 31)) ^ crc) >>> 0;
  }
}
