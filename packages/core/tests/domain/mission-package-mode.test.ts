import { describe, expect, it } from "vitest";

import { missionPackageMode } from "../../src/domain/mission-package-mode.js";

const conversion = { importedSounds: { "1": "Kept_Sound" } };
const script = (converted: boolean) => ({ script: { source: "screenplay.md", conversationId: "Talk", ...(converted ? { conversion } : {}) } });

describe("missionPackageMode", () => {
  it("compiles generated terrain whole, and its conversation from the Screenplay", () => {
    expect(missionPackageMode({ zones: [{}], screenplay: {} })).toEqual({ terrain: "compiled", conversation: "screenplay" });
  });

  it("compiles the Screenplay on generated terrain even with a conversion recorded, which only Kept terrain reads", () => {
    expect(missionPackageMode({ zones: [{}, {}], screenplay: script(true) })).toEqual({ terrain: "compiled", conversation: "screenplay" });
  });

  it("compiles beside Kept terrain when there are no Zones, and keeps the package's conversation", () => {
    expect(missionPackageMode({ zones: [], screenplay: script(false) })).toEqual({ terrain: "beside-kept", conversation: "kept" });
  });

  it("compiles beside Kept terrain when a Zone says how its ground is made, and keeps the conversation with no script", () => {
    expect(missionPackageMode({ zones: [{ terrain: "kept" }, { terrain: "generate" }], screenplay: {} })).toEqual({ terrain: "beside-kept", conversation: "kept" });
  });

  it("writes a converted conversation beside Kept terrain", () => {
    expect(missionPackageMode({ zones: [{ terrain: "generate" }], screenplay: script(true) })).toEqual({ terrain: "beside-kept", conversation: "converted" });
  });

  it("writes a converted conversation on a package that is all Kept terrain", () => {
    expect(missionPackageMode({ zones: [], screenplay: script(true) })).toEqual({ terrain: "beside-kept", conversation: "converted" });
  });
});
