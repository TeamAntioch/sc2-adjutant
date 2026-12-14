import { describe, expect, it } from "vitest";

import { folderPlacements } from "../../src/capture/effect-tour.js";

describe("folderPlacements", () => {
  const models = ["Assets/Effects/A/A.m3", "Assets/Effects/B/B.m3"];

  it("matches models whatever their case", () => {
    const placements = folderPlacements(JSON.stringify({ effects: { "assets/effects/a/a.m3": { site: null, missile: true } } }), models);
    expect(placements.get("assets/effects/a/a.m3")).toEqual({ site: null, missile: true });
    expect(placements.size).toBe(1);
  });

  it("refuses a model that isn't in the folder, and a file of another shape", () => {
    expect(() => folderPlacements(JSON.stringify({ effects: { "Assets/Effects/C/C.m3": { site: null } } }), models)).toThrow("C/C.m3");
    expect(() => folderPlacements("{}", models)).toThrow("placements file");
  });
});
