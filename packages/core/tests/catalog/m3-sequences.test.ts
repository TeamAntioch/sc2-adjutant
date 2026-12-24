import { describe, expect, it } from "vitest";

import { mergeM3Sequences, readM3Sequences } from "../../src/catalog/m3-sequences.js";
import { m3 } from "../fixtures/m3.js";

describe("readM3Sequences", () => {
  it("reads each animation's length, built-in move speed and looping", () => {
    const sequences = readM3Sequences(
      m3([
        { name: "Stand", start: 0, end: 6666, speed: 0, flags: 0 },
        { name: "Walk A", start: 10000, end: 12567, speed: 38, flags: 0 },
        { name: "Fidget 07", start: 20000, end: 25000, speed: 0, flags: 1 },
      ]),
    );
    expect(sequences).toEqual([
      { name: "Stand", durationMs: 6666, moveSpeed: 0, looping: true },
      { name: "Walk A", durationMs: 2567, moveSpeed: 38, looping: true },
      { name: "Fidget 07", durationMs: 5000, moveSpeed: 0, looping: false },
    ]);
  });

  it("reads SEQS version 2's shorter records, whatever padding ends the block", () => {
    const sequences = readM3Sequences(
      m3(
        [
          { name: "Stand", start: 0, end: 2667, speed: 0, flags: 0 },
          { name: "Talk", start: 3000, end: 6000, speed: 0, flags: 0 },
        ],
        { seqsVersion: 2 },
      ),
    );
    expect(sequences.map(({ name, durationMs }) => [name, durationMs])).toEqual([
      ["Stand", 2667],
      ["Talk", 3000],
    ]);
  });

  it("reads a file with more entries than a call takes arguments, as a story character's animation file has", () => {
    const small = m3([{ name: "Stand", start: 0, end: 2000, speed: 0, flags: 0 }]);
    const view = new DataView(small.buffer, small.byteOffset, small.byteLength);
    const [indexOffset, count, more] = [view.getUint32(4, true), view.getUint32(8, true), 200_000];
    const large = new Uint8Array(indexOffset + 16 * (count + more));
    large.set(small.subarray(0, indexOffset + 16 * count));
    new DataView(large.buffer).setUint32(8, count + more, true);
    expect(readM3Sequences(large).map(({ name }) => name)).toEqual(["Stand"]);
  });

  it("refuses a file that isn't an MD34", () => {
    expect(() => readM3Sequences(new Uint8Array(16))).toThrow(/MD34/);
  });
});

describe("mergeM3Sequences", () => {
  const clip = (name: string, durationMs: number) => ({ name, durationMs, moveSpeed: 0, looping: true });

  it("adds each file's new animations in order, the model's own and an earlier file's winning", () => {
    const merged = mergeM3Sequences([clip("Stand", 1)], [
      { anims: [clip("Stand", 2), clip("Talk", 2)], override: false },
      { anims: [clip("Talk", 3), clip("Walk", 3)], override: false },
    ]);
    expect(merged).toEqual([clip("Stand", 1), clip("Talk", 2), clip("Walk", 3)]);
  });

  it("lets a file that overrides replace the model's own", () => {
    expect(mergeM3Sequences([clip("Stand", 1), clip("Walk", 1)], [{ anims: [clip("Stand", 2)], override: true }])).toEqual([clip("Stand", 2), clip("Walk", 1)]);
  });
});
