// The Windows Host Adapter's capture primitives, without the game: where the game saves a tour's
// bank, and which of the Editor's documents are capture copies, for editor.closeCaptureCopies. The
// watch itself is core's (tests/capture/capture-tour.test.ts there).
import path from "node:path";

import { describe, expect, it } from "vitest";

import { bankFile, captureCopies } from "../capture-tour-windows.ts";
import { editorState, parseMenu, parseWindows } from "../editor-windows.ts";

describe("a capture tour's bank", () => {
  it("finds the bank in Documents\\StarCraft II\\Banks, wherever Documents is", () => {
    expect(bankFile("C:\\Mac\\Home\\Documents", "SpikeBank")).toBe(path.join("C:\\Mac\\Home\\Documents", "StarCraft II", "Banks", "SpikeBank.SC2Bank"));
  });
});

const window = (hwnd: string, title: string) => `${hwnd}\t0\t11140\tSC2Editor\t#32770\t1\t1\t${title}`;
const FILE = "&File\t28\t0\t&Test Document\tCtrl+F9";

describe("the Editor's capture copies", () => {
  const maps = path.join("C:\\Users\\me\\AppData\\Local\\sc2-adjutant", "capture", "maps");

  it("takes each open document in this cache's capture folder, by the title's whole path or a copy on disk", () => {
    const whole = "C:/Users/me/AppData/Local/sc2-adjutant/capture/maps/Spike tour-1.SC2Map/";
    const windows = parseWindows([window("100", `Terrain - [${whole}] - StarCraft II Editor`)].join("\n"));
    const menus = new Map([
      [
        "100",
        parseMenu(
          [
            FILE,
            `&Window\t900\t1\t&1 C:/.../capture/maps/Spike tour-1.SC2Map/`,
            `&Window\t901\t0\t&2 C:/.../capture/maps/On Disk.SC2Map/`,
            `&Window\t902\t0\t&3 C:/.../capture/maps/Gone.SC2Map/`,
            `&Window\t903\t0\t&4 C:/.../output/Spike.SC2Map/`,
            `&Window\t904\t0\t&5 D:/other-cache/capture/maps/Other.SC2Map/`,
          ].join("\n"),
        ),
      ],
    ]);
    const onDisk = path.join(maps, "On Disk.SC2Map");
    expect(captureCopies(editorState(windows, menus), maps, (file) => file === onDisk)).toEqual([path.join(maps, "Spike tour-1.SC2Map"), onDisk]);
  });

  it("finds none with no Editor running", () => {
    expect(captureCopies(editorState([], new Map()), maps, () => true)).toEqual([]);
  });
});
