import { describe, expect, it } from "vitest";

import { effectTourScript, planEffect, planEffectBatch, type TourEffect } from "../../src/capture/effect-tour.js";

const effect = (placement?: TourEffect["placement"], looping = true): TourEffect => ({
  file: "Assets/Effects/A/A.m3",
  sequences: [{ name: "Stand", durationMs: 1000, moveSpeed: 0, looping }],
  min: [-1, -1, -1],
  max: [1, 1, 1],
  ...(placement ? { placement } : {}),
});

describe("the host of a missile or ribbon model", () => {
  it("is hidden, even when the effect is too short to move", () => {
    expect(planEffect(effect({ site: null, missile: true }), 1).hideHost).toBe(true);
    expect(planEffect(effect({ site: null, ribbons: 2 }), 1).hideHost).toBe(true);
    expect(planEffect(effect({ site: null, missile: true }, false), 1)).toMatchObject({ hideHost: true, fast: false });
  });

  it("stays for any other effect", () => {
    expect(planEffect(effect(), 1).hideHost).toBe(false);
    expect(planEffect(effect({ site: "Ref_Head" }), 1).hideHost).toBe(false);
  });

  it("is hidden and shown again by the script, effect by effect", () => {
    const script = effectTourScript(planEffectBatch([effect({ site: null, missile: true }), effect()]));
    expect(script).toContain("fxHide[0] = true;");
    expect(script).toContain("fxHide[1] = false;");
    expect(script).toContain("libNtve_gf_SetOpacity(0.0, 0.0)");
    expect(script).toContain("libNtve_gf_SetOpacity(1.0, 0.0)");
  });
});
