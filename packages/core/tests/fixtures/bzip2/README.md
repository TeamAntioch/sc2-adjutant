bzip2 streams for the decoder the packed-package reader uses (`src/map/bunzip2.ts`), made with bzip2 1.0.8 on 2026-11-28 from two files of `../editor-terrain/texture-sets/`:

- `t3Terrain.xml.bz2`: `bzip2 -9` of `t3Terrain.xml`, text in one block.
- `t3SyncTextureInfo.bz2`: `bzip2 -1` of `t3SyncTextureInfo`, binary with long runs, in two 100k blocks.

The test decodes each and compares it with its original byte for byte.

- `zeros-200m.bz2`: 178 bytes that unpack to 200,000,000 zero bytes, a decompression bomb. The tests store it as a file the archive lists at 1 KiB, and expect the reader to stop at that size.
