// A terrain texture's normal map with a new height (docs/reference/terrain-height-maps.md). A
// layer's height is the red channel of its CTerrainTex Normalmap, so a variant (height-variants.ts)
// is the same normal map with only that channel rewritten, at every mip level. Its alpha (the
// normal's X) is kept byte for byte, and its green (Y) is re-encoded with the red, in the same DXT
// colour block (recolourDdsAt).
//
// Everything a variant needs comes from the normal map itself: the source height (its red channel
// when that is a height, else a height integrated from the normal's slopes), that height with its
// broad bands flattened, and the level the highest stones keep. The height-tuner Utility makes its
// test strips with it, and an Asset Mod's `{ derived: "height" }` step makes a Mission's pick.

import { ddsLayout, decodeDds, recolourDdsAt } from "./dds.js";
import { type Variant, variantHeight } from "./height-variants.js";
import { correlation, downsampled, flattenBands, type Height, integrateNormal, readRed, type RedReading, redHeight } from "./heights.js";

/** A normal map's heights, read once for every variant made from it. */
export type NormalHeights = {
  /** What its red channel holds. */
  readonly red: RedReading;
  /** Where the variants' heights come from. */
  readonly heightSource: "red channel" | "integrated from the normal";
  readonly source: Height;
  readonly flattened: Height;
  /** The level the highest stones keep: the stock red's top for a real height, else a little under 1, as the stock tops are. */
  readonly top: number;
  /** For a red channel that is a height: how the height integrated from the normal agrees with it (about 0.9 when the sign is right). */
  readonly integratedAgreement?: number;
  readonly warnings: readonly string[];
};

/** The heights of the normal map `data` (a .dds); `name` names it in the warnings. Throws on a normal map that isn't square. */
export function readNormalHeights(data: Uint8Array, name: string): NormalHeights {
  const layout = ddsLayout(data);
  if (layout.width !== layout.height) throw new Error(`${name} is ${layout.width}×${layout.height}; a height is read from a square normal map`);
  const image = decodeDds(data)[0]!;
  const red = readRed(image.rgba);
  const warnings: string[] = [];
  const integrate = (): Height => integrateNormal(image.rgba, image.width);
  const source = red.kind === "height" ? redHeight(image.rgba, image.width) : integrate();
  let integratedAgreement: number | undefined;
  if (red.kind === "height") {
    // The sign check: the integrated height should agree with Blizzard's.
    integratedAgreement = correlation(integrate(), source);
    if (integratedAgreement < 0.5) warnings.push(`${name}'s height integrated from its normal agrees with its red channel at only ${integratedAgreement.toFixed(2)}: its red channel may not be the height its normal shows`);
  } else {
    warnings.push(`${name}'s red channel is ${red.kind === "flat" ? `flat (${Math.round(red.mean)} everywhere)` : "a copy of its normal's Y, not a height"}: the heights are integrated from its normal instead`);
  }
  return {
    red,
    heightSource: red.kind === "height" ? "red channel" : "integrated from the normal",
    source,
    flattened: flattenBands(source),
    top: red.kind === "height" ? red.max / 255 : 0.96,
    ...(integratedAgreement !== undefined ? { integratedAgreement } : {}),
    warnings,
  };
}

/** The height `variant` gives the normal map, undefined for a stock one, which keeps its own. */
export const heightOf = (heights: NormalHeights, variant: Variant): Height | undefined => variantHeight(variant, heights.source, heights.flattened, heights.top);

/** The normal map `data` with `height` in its red channel at every mip level, each level's height downsampled from it. */
export function withHeight(data: Uint8Array, height: Height): Uint8Array {
  const levels = new Map<number, Height>();
  const atSize = (size: number): Height => levels.get(size) ?? (levels.set(size, downsampled(height, size)), levels.get(size)!);
  return recolourDdsAt(data, ([, g, b], x, y, width) => [atSize(width).values[y * width + x]! * 255, g, b]);
}

/** The normal map `data` (named `name` in warnings) with the height of `variant`, which isn't a stock one, and the warnings reading it gave. */
export function tunedNormalMap(data: Uint8Array, variant: Variant, name: string): { readonly bytes: Uint8Array; readonly warnings: readonly string[] } {
  const heights = readNormalHeights(data, name);
  const height = heightOf(heights, variant);
  if (!height) throw new Error(`${name}: a stock variant keeps the texture's own normal map, so there is no height to write`);
  return { bytes: withHeight(data, height), warnings: heights.warnings };
}
