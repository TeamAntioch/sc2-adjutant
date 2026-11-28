# Packed packages

A `.SC2Map` or `.SC2Mod` comes in two forms. **Unpacked** (the Editor's "Components" save) it's a folder of files, the form a Workspace keeps and the Editor opens through `ComponentList.SC2Components`. **Packed** it's one MPQ archive file holding those same files. Most maps shared online, every map Battle.net downloads, and a map the Windows Editor saved after opening it by its folder ([windows-host.md](../../packages/plugin-host-windows/docs/windows-host.md)) are packed.

`import_map` and `import_mod` (and the `import-map` and `import-mod` CLIs) take either form (#168). A packed one is unpacked into the Workspace, each file byte for byte, and then imported as its unpacked twin would be. Writing packed archives isn't built (item 3 of "Applying this" in [related-repos.md](./related-repos.md)).

## How a packed package is unpacked

1. The archive is opened and its tables read: the header (at the start of the file, or where SC2's `MPQ\x1B` user-data block says, as in a map from Battle.net), then the hash table and block table, each decrypted with its fixed key.
2. Its `(listfile)` gives the files' names, with backslashes and CRLF line ends. Each name is looked up in the hash table. A name listed again in another case is the same file (MPQ names ignore ASCII case), and the first spelling is kept.
3. Each file is read whole, or sector by sector, and decompressed. When the archive's `(attributes)` holds a CRC32 and an MD5 for the file, as the Editor's do, the bytes are checked against both.
4. The files are written into a temporary folder named after the archive, at their paths with forward slashes. `(listfile)`, `(attributes)` and `(signature)` belong to the archive, not the package, and aren't written.
5. The folder is checked against the archive: every listed file there, at its size, and nothing else. Import then reads the package from that folder, copies it into the Workspace, checks the copy the same way, and removes the temporary folder.

The source archive is only read.

## What's refused

Each refusal names the archive and the reason, and nothing is written to the Workspace:

- A file that isn't an MPQ archive.
- No `(listfile)`: the files' names can't be known. Protectors often delete it.
- A file the hash table holds that the `(listfile)` doesn't name (an import would leave it behind), or a name the `(listfile)` lists that the archive doesn't hold.
- An encrypted file, a patch file, or a file compressed with PKWARE implode.
- A compression other than zlib (`0x02`) or bzip2 (`0x10`), such as LZMA, Huffman, sparse, ADPCM or a combination of them: the refusal names it.
- Tables, sector tables or file data pointing outside the file, a hash table whose size isn't a power of two, compressed hash or block tables, a header version above 3, or HET and BET tables with no hash table. These are what protectors and damage leave.
- A file that doesn't decompress to its listed size, or whose bytes don't match the archive's CRC32 or MD5. Decompression stops as soon as a part would pass its listed size, so a small archive forged to unpack to gigabytes (a decompression bomb) costs no more than that size.
- Sizes past the limits, refused from the tables before anything is read or written: a file listed at over **256 MiB**, a package over **4 GiB** in all, or a sector size over **16 MiB** (`512 << 15`; the Editor writes `512 << 3` to `512 << 5`). The largest file in any archive checked below is 16 MiB, and the largest package 952 MiB. The limits are `MAX_FILE_SIZE`, `MAX_PACKAGE_SIZE` and `MAX_SECTOR_SHIFT` in `mpq-archive.ts`.
- A name that isn't a path inside a package on every system: `..`, an empty part, a drive, a character Windows refuses, a Windows device name (`CON`, `PRN`, `AUX`, `NUL`, `COM1` to `COM9`, `LPT1` to `LPT9`, with or without an extension) or a part ending in a dot or space. Also two names that are one file on a disk that ignores case, or a name that is both a file and a folder.

A folder the archive spells two ways, such as `Base.SC2Data/A.txt` beside `base.SC2Data/B.txt`, isn't refused: it's written once, in the first spelling the `(listfile)` gives, with both files in it. So the result is the same on a Mac or Windows disk, which ignores case, and on a Linux one, which doesn't.

## What the Editor writes

Read from Editor-saved packed maps and mods on this Mac (5.0.17) on 2026-11-28: the author's own, Blizzard's ladder and Melee maps, a community campaign's maps and mods (the largest a 349 MiB mod of 3,806 files, 952 MiB unpacked), and the Editor's crash and auto-backup copies.

- A format-version-3 header of 208 bytes at the start of the file, with no user-data block. It gives HET and BET tables too, but the classic hash and block tables are there as well, uncompressed, and they're what's read.
- Sector size 16 KiB (`512 << 5`). Each file has one of two flag sets: `0x81000200` (whole, compressed) or `0x84000200` (in sectors, compressed, with a sector CRC table). None encrypted, none with another locale.
- Compression: zlib in most maps, and bzip2 throughout the maps and mods saved with the Editor's bzip2 option, which a few zlib parts sit beside. A part that doesn't shrink is stored as it is. Nothing else was seen.
- `(attributes)` version 100, flags 5: a CRC32 and an MD5 for every block.
- Names are UTF-8, and the hash is taken over the UTF-8 bytes: one ladder map holds a file with a Korean name.

Compared with an unpacked twin (the same map saved both ways): Ephemeron LE packed against its Components save, and a community campaign map's packed copy against the unpacked folder committed beside it the same day. Every file came out with the same name, and every byte matched except `DocumentHeader` (saved at another time), the packed copy's `ComponentList.SC2Components`, which holds an `<Optimized/>` line, and one XML file whose only difference was line endings from that repo's git. Importing the packed map and its twin gave the same Blueprint, compile record and package, `DocumentHeader` apart.

## Code and tests

- `packages/core/src/map/mpq-archive.ts`: the archive reader, written from the MPQ format's public description. StormLib (MIT) is the reference reader; no other reader's code was used. `sc2-arcade-watcher/sc2-file-format-docs` `mpq-format.md` ([related-repos.md](./related-repos.md)) covers the format too.
- `packages/core/src/map/bunzip2.ts`: a bzip2 decoder, since Node has zlib but not bzip2. It checks each block's CRC and the stream's.
- `packages/core/src/map/unpack-archive.ts`: unpacking and the check after it. `packages/core/src/map/import-package.ts` runs both for an import.
- `packages/core/tests/map/mpq-archive.test.ts` reads archives the test builds the way the Editor saves one (`tests/support/mpq-writer.ts`), from this repo's own fixtures, and every refusal above. Blizzard's and community archives aren't in the repo. Set `SC2_PACKED_MAPS` to a folder (or several, joined as `PATH` is) to unpack and check every packed map and mod under it too.
