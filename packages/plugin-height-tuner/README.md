# height-tuner, an sc2-adjutant Utility

Tune a terrain texture's height map in the game. On a tileset that height-blends, how a texture shows
over the one under it depends on the red channel of its normal map: whether it covers the ground in
solid clumps, breaks up into stones with grass in the gaps, or reads as sunken. The tuner builds a
small **test map** per texture. The base texture is held at full weight, and there is one **strip** per candidate
normal map (a **variant**). Each strip's paint rises from 0 to 100% left to right. Capture the strips and
judge them on a Still Review page.

It is a Utility ([ADR-0023](../../docs/adr/0023-utility-plugin-role.md)). The normal maps it makes
come from your own install and go only into the test map under a Mission's git-ignored `output/`
([ADR-0027](../../docs/adr/0027-stock-files-made-on-each-machine.md)).

## Using it

A Workspace made by `/sc2-adjutant:init` has it already. In another, install the package beside
sc2-adjutant and list it in the Workspace config:

```sh
npm install @team-antioch/sc2-adjutant-height-tuner
```

```json
{ "utilities": ["bundled:height-tuner"] }
```

At the next session start, its `height-tuner` skill is copied into the Workspace's `.claude/skills/`.

It reads the game's files with a **CASC extractor**, named in `SC2_CASC_TOOL`: install one as
[tools/README.md](../../tools/README.md#a-casc-extractor) says. Without one, the command stops with
those install steps. The install is the machine config's
`sc2Path`.

```sh
node node_modules/@team-antioch/sc2-adjutant-height-tuner/dist/tune.js missions/<id>/blueprint.json ShakurasCity2 [--base BelShirGrassLightEx2] [--variants <list>] [--pitch <degrees>] [--install <StarCraft II folder>]
```

It writes `missions/<id>/output/height-tuner/<texture>/`:

| File | What it is |
|---|---|
| `HeightTune<texture>.SC2Map` | The test map, on the Mission's tileset and lighting |
| `shots.json` | Two Shots a strip, for `capture_shots`: every strip's low half (`<n>. <variant>, 0-50%`), then every strip's high half (`, 50-100%`) |
| `tune.json` | What each strip is: its variant, CTerrainTex id, normal map, scale and offset, mean height and share at 0, and `campaign`, its declarations for a Campaign; what the stock red channel holds; warnings |
| `blueprint.json` | The generated Blueprint the map is compiled from |
| `extract/` | The stock catalogs and normal map, from the install |

Capture the map with `capture_shots` (`mapPath` the map, `shots` from `shots.json`), then build a
Still Review round with `build_still_review`, one version whose capture holds every strip. The skill
runs all of it, with one subagent per texture when there are several.

## Variants

A variant is a word: `<kind>[:<% at 0>[/<% tops>]][*<HeightMapScale>][+<HeightMapOffset>]`. The default list is
`stock,crush:15,crush:25,crush:40,inverted-crush:15,inverted-crush:25,inverted-crush:40`. A map holds 7
strips: its texture set's 8 textures, less the base. `stock` is always the first strip.

| Kind | Its red channel |
|---|---|
| `stock` | The texture's own normal map. With a scale or offset, a copy with only those changed |
| `crush:<n>` | The source height with the tile's broad bands flattened, then the lowest *n*% of the tile at 0 and the rest stretched up to the stock top. The base texture grows in the gaps between the stones |
| `inverted-crush:<n>` | The same, upside down: the highest *n*% (the stone tops) at 0. The base sits on the tops and the stone reads as sunken, with deep crevices |
| `fold-crush:<n>/<m>` | `crush:<n>`, with only the highest *m*% of the tile turned upside down: the height rises to the stock top where that *m*% starts, then falls as steeply as it rose. The base grows in the gaps and, as moss, on the tops of the tallest stones, with a rim of stone between. The flip puts only part of the *m*% at 0: on ShakurasCity2, `fold-crush:25/20` has 27% of the tile at 0 and `fold-crush:25/40` has 40% |
| `flat` | The source height with the broad bands flattened, at the stock top |
| `relevel` | The source height stretched to 0..1 |

**The source height** is the stock normal map's red channel when that is a height. When it is flat,
or a copy of the normal's Y (86 Liberty textures), the source is integrated from the normal's slopes
instead (Frankot-Chellappa, periodic edges), and the command warns. For a texture whose red channel is a
height, the command checks the sign of the integrated height against it: on ShakurasCity2 they agree at 0.93. It
warns below 0.5.

**The share at 0** is found from each texture's own height, so `crush:25` puts a quarter of the tile
at 0 on any texture. On ShakurasCity2, `crush:25` reproduces the research's `scrush` (ImageMagick
`-level 28%,100%`; correlation 0.997) and `crush:43` its `scrush2` (`-level 34%`).

Each non-stock variant is a map-local `CTerrainTex` named `<texture>_Ht<Variant>`, for example
`ShakurasCity2_HtCrush25`. It is a copy of the stock entry's Texture, EditorIcon, PhysicsMaterial,
TilingFreq, POMScale and HeightMapScale/Offset (but not its DoodadEntry), with its own normal map at
`Assets\Textures\HeightTune_<texture>_<Variant>.dds`. That normal map is the stock file with only its red channel
rewritten at every mip level. Its alpha (the normal's X) is kept byte for byte, and its green (Y)
is re-encoded with the red, in the same DXT colour block (core's `withHeight`, which the Asset
Mod's `height` step uses too).

## Carrying a pick into a Campaign

Each strip but stock has a `campaign` in `tune.json`, ready to paste:

- `asset` goes in the Asset Mod's `assets`. It makes the variant's normal map on each machine from
  the stock one, with the `height` step (`{ "derived": "height", "from": { "game": <stock normal map> }, "height": "fold-crush:25/40" }`),
  so it is never committed.
- `entry` goes in one of the Campaign Mod's `entries` files, a Generic Entry. It is the CTerrainTex
  copy, named `<texture>_Ht<Variant>` like the strip's, with the stock entry's fields and the new
  normal map, and the variant's scale and offset when it has them. A variant that only changes the
  scale (`stock*2`) has an entry and no asset.

Compile the Asset Mod, then the Campaign Mod, and name the entry's id in the Mission's textures or
texture set in place of the stock texture. [asset-sources.md](../../docs/reference/asset-sources.md#tuned-terrain-heights)
has the `height` step's rules.

## How the map is made

The command compiles a generated Mission Blueprint with core: the Mission's tileset and `lighting`,
one flat Zone painted with the base, and the textures `[base, texture]`. Then it dresses the package:

- texture slots 2-7 get the variants' ids in `t3Terrain.xml`, `t3SyncTextureInfo` and the
  tileset's map-local `CTerrain` override in `TerrainData.xml`, which also gets
  `HeightMapEnabled 1`;
- `t3TextureMasks` gets the strips: layer 0 (the base) at 15 everywhere, and strip *i* on layer
  *i* + 1, from 0 to 15 in 16 steps of 4 cells along its 64 cells;
- `Base.SC2Data/GameData/TerrainTexData.xml` and `Assets/Textures/` get the variants.

Each strip is 16 cells wide, with 12 cells of base between strips and a 24-cell margin, so the
map is 112×232 cells for 7 strips. The Shots come in two passes: each strip's low half (paint
0-50%, 8 of its 16 steps), then each strip's high half (50-100%), so the page shows the variants
side by side at the same weights. Each Shot frames 34×18 cells, a little farther back than the
player's own camera, and its 16:9 frame shows no other strip. That is where the ground is sharpest:
small strips framed from nearer were blurrier, since a closer camera only stretches the terrain
textures past their resolution (2026-11-28).

## What it's built on

These facts are in [terrain-height-maps.md](../../docs/reference/terrain-height-maps.md):

- A layer's height is the red channel of its `Normalmap`. The `Heightmap` field does nothing on this build.
- A map-local `CTerrainTex` entry, with a normal map shipped in the package, works in the game.
- Only layers painted at a texel compete there, so the base must be painted under the test texture.

## Files

| Path | What it is |
|---|---|
| `tune.ts` | The command |
| `build.ts` | The test map: the Blueprint, the compile, the slots, masks and data |
| `stock.ts` | Reading the stock catalogs |

The variant words, the heights and the normal maps they make are core's (`catalog/height-variants.ts`,
`catalog/heights.ts`, `catalog/height-normal-map.ts`), and so is the CASC extractor (`host/casc.ts`),
since an Asset Mod's `height` step makes the same files.
| `skills/height-tuner/` | The skill |
