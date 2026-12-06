// How much a Still Review frame changed since the last round's frame of the same Shot and version,
// so the page can sort the Shots a recapture changed to the top. Both frames, greyscale, at 16×9,
// each scaled to mean 0 and spread 1 (a darker or lighter capture of the same ground matches); the
// change is the share of those cells that differ by more than 0.7 of the spread.
//
// Tried on real captures of a 256×256 cave Mission (BelShirSunset light): Shots
// edited between captures scored 6-24% (a boulder raised in a pool: 6%; doodads added to a dark
// cache: 8%), unedited ones 0-1% but for animated effects, which move between any two captures:
// an exit 2-5%, sunrays 18%. So the score sorts Shots, and CHANGED marks the likely ones; it
// doesn't prove an edit. Finer grids caught more of the animation (64×36: water 2%, sunrays 4% against a cache
// edit's 1%), and the frame check's edge correlation scored an edit (0.94) inside the noise (0.93-0.95).

import sharp from "sharp";

const [WIDTH, HEIGHT] = [16, 9];
const STEP = 0.7;
/** A change of at least this share of cells is shown as one. */
export const CHANGED = 0.02;

async function cells(file: string): Promise<Float64Array> {
  const pixels = await sharp(file).greyscale().resize(WIDTH, HEIGHT, { fit: "fill" }).raw().toBuffer();
  const values = Float64Array.from(pixels);
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const spread = Math.sqrt(values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length) || 1;
  return values.map((value) => (value - mean) / spread);
}

/** The share of cells (0..1, to three places) that differ between the two frames, as above. */
export async function frameChange(before: string, after: string): Promise<number> {
  const [a, b] = await Promise.all([cells(before), cells(after)]);
  let differing = 0;
  for (let i = 0; i < a.length; i++) if (Math.abs(a[i]! - b[i]!) > STEP) differing++;
  return Math.round((differing / a.length) * 1000) / 1000;
}
