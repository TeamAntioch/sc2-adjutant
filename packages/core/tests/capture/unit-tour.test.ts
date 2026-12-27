// The unit tour (capture/unit-tour.ts): its pads, its Cues, its Galaxy's data and where each look's
// stills and clip are cut from the recording.
import { describe, expect, it } from "vitest";

import { lookName, MAX_UNITS, type TourUnit, unitCue, unitCuts, unitPad, unitTourScript } from "../../src/capture/unit-tour.js";

const units: TourUnit[] = [{ unit: "Stalker" }, { unit: "Stalker", skin: "StalkerTaldarim" }, { unit: "PhotonCannon", structure: true, powered: true, size: [2.1, -0.3, 1.3], death: 10 }];
const timeline = (cues: Record<number, number>) => ({ stops: new Map<number, number>(), cues: new Map(Object.entries(cues).map(([cue, time]) => [Number(cue), time])) });

describe("the unit tour's script", () => {
  it("gives every look its id, its Skin and a pad of its own inside the map", () => {
    const script = unitTourScript(units);
    expect(script).toContain('utUnit[1] = "Stalker"; utSkin[1] = "StalkerTaldarim"; utStructure[1] = false;');
    expect(script).toContain('utUnit[2] = "PhotonCannon"; utSkin[2] = ""; utStructure[2] = true; utPowered[2] = true; utAcross[2] = 2.1; utBottom[2] = -0.3; utTop[2] = 1.3; utNeeds[2] = ""; utBehavior[2] = ""; utDeath[2] = 5.0; utSettle[2] = 3.0;');
    const pads = Array.from({ length: MAX_UNITS }, (_, n) => unitPad(n));
    expect(new Set(pads.map(String)).size).toBe(MAX_UNITS);
    expect(Math.max(...pads.flat())).toBeLessThanOrEqual(256 - 24);
  });

  it("refuses an empty list, one with more looks than pads, and a look given twice", () => {
    expect(() => unitTourScript([])).toThrow("at least one");
    expect(() => unitTourScript(Array.from({ length: MAX_UNITS + 1 }, (_, n) => ({ unit: `U${n}` })))).toThrow("split it");
    expect(() => unitTourScript([{ unit: "Marine" }, { unit: "Marine" }])).toThrow("Marine is in the unit tour twice");
  });

  it("names a Skin's files after its unit and itself", () => {
    expect(units.map(lookName)).toEqual(["Stalker", "Stalker.StalkerTaldarim", "PhotonCannon"]);
  });
});

describe("unitCuts", () => {
  it("takes a still into each pose, and joins the phases from stand to the end", () => {
    const cuts = unitCuts(units.slice(0, 1), timeline({ 11: 10, 12: 11, 13: 12, 14: 14, 15: 16, 16: 18, 17: 21, 18: 24 }));
    expect(cuts).toEqual([
      {
        unit: 0,
        stills: { front: 10.6, side: 11.6, back: 12.6 },
        phases: ["stand", "move", "attack", "death"],
        spans: [
          { from: 14.1, to: 16 },
          { from: 16.1, to: 18 },
          { from: 18.1, to: 21 },
          { from: 21.1, to: 24 },
        ],
      },
    ]);
  });

  it("runs a phase on to the next one there is, for a unit that can't attack", () => {
    const [cut] = unitCuts(units.slice(0, 1), timeline({ 11: 10, 14: 14, 15: 16, 17: 18, 18: 21 }));
    expect(cut?.phases).toEqual(["stand", "move", "death"]);
    expect(cut?.stills).toEqual({ front: 10.6, side: 11.6, back: 12.6 });
  });

  it("times every still from the Cues that weren't late, when the watch was held up", () => {
    const [cut] = unitCuts(units.slice(0, 1), timeline({ 12: 11.7, 13: 12, 14: 13.3, 15: 15, 17: 18, 18: 21 }));
    expect(cut?.stills).toEqual({ front: 10.6, side: 11.6, back: 12.6 });
  });

  it("leaves out a skipped unit, and one filmed only in part", () => {
    expect(unitCuts(units, timeline({ [unitCue(0, "skipped")]: 5, [unitCue(1, "stand")]: 8, [unitCue(1, "move")]: 9 }))).toEqual([]);
  });
});
