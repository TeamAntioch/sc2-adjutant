// The compile-map CLI's arguments: the Blueprint, an optional output folder, and the author's
// decisions on Compiled Content changed in the Editor (#242).
import { describe, expect, it } from "vitest";

import { parseCompileMapArgs } from "../../src/cli/compile-map-args.js";

describe("compile-map's arguments", () => {
  it("take the Blueprint, an output folder, and repeated --keep and --discard", () => {
    expect(parseCompileMapArgs(["m/blueprint.json", "--keep", "object:1", "out.SC2Map", "--discard", "region:2", "--keep", "trigger:0A1B2C3D"])).toEqual({
      blueprintPath: "m/blueprint.json",
      outputDir: "out.SC2Map",
      decisions: { keep: ["object:1", "trigger:0A1B2C3D"], discard: ["region:2"] },
    });
  });

  it("take --keep-all or --discard-all, beside entries that override them", () => {
    expect(parseCompileMapArgs(["b.json", "--discard-all", "--keep", "object:1"])).toEqual({ blueprintPath: "b.json", decisions: { keep: ["object:1"], discard: "all" } });
    expect(parseCompileMapArgs(["b.json", "--keep-all"])).toEqual({ blueprintPath: "b.json", decisions: { keep: "all" } });
    expect(parseCompileMapArgs(["b.json"])).toEqual({ blueprintPath: "b.json", decisions: {} });
  });

  it("take --copy with an output folder, to compile into a copy of the committed package", () => {
    expect(parseCompileMapArgs(["b.json", "out/1/A.SC2Map", "--copy", "--keep-all"])).toEqual({ blueprintPath: "b.json", outputDir: "out/1/A.SC2Map", copy: true, decisions: { keep: "all" } });
    expect(() => parseCompileMapArgs(["b.json", "--copy"])).toThrow(/--copy needs an output folder/);
  });

  it("take --refresh, to close the map in the Editor for the compile and open it again", () => {
    expect(parseCompileMapArgs(["b.json", "--refresh"])).toEqual({ blueprintPath: "b.json", refresh: true, decisions: {} });
    expect(parseCompileMapArgs(["b.json", "out/1/A.SC2Map", "--refresh", "--copy"])).toEqual({ blueprintPath: "b.json", outputDir: "out/1/A.SC2Map", copy: true, refresh: true, decisions: {} });
  });

  it("refuse --keep-all with --discard-all, a flag with no entry, an unknown flag, and no Blueprint", () => {
    expect(() => parseCompileMapArgs(["b.json", "--keep-all", "--discard-all"])).toThrow(/--keep-all or --discard-all .*not both/);
    expect(() => parseCompileMapArgs(["b.json", "--keep"])).toThrow(/--keep needs an entry/);
    expect(() => parseCompileMapArgs(["b.json", "--force"])).toThrow(/Unknown option --force/);
    expect(() => parseCompileMapArgs([])).toThrow(/Usage: compile-map/);
  });
});
