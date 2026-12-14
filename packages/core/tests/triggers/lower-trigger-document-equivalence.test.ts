// Every TriggerDocument the golden corpus compiles (the reference Missions, and the hero-moment
// Missions behind tests/triggers/golden), lowered to GUI Bodies and written by ElementWriter, is
// byte for byte what write-triggers-xml.ts writes. It guards the move to the one writer (#248) and
// goes with the old writer.
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, describe, expect, it, vi } from "vitest";

import { compileMission } from "../../src/map/compile-mission.js";
import { loadWorkspace, readMissionBlueprint } from "../../src/plugins/workspace.js";
import { readMissionScript, scriptLines } from "../../src/script/name-script.js";
import type { TriggerDocument } from "../../src/triggers/trigger-model.js";
import { writeTriggersXml as old } from "../../src/triggers/write-triggers-xml.js";
import { copyOf, tempFolder } from "../mcp/harness.js";

const written = vi.hoisted(() => [] as TriggerDocument[]);
vi.mock("../../src/triggers/lower-trigger-document.js", async (original) => {
  const actual = await original<typeof import("../../src/triggers/lower-trigger-document.js")>();
  return { ...actual, writeTriggersXml: (doc: TriggerDocument) => (written.push(doc), actual.writeTriggersXml(doc)) };
});
const { writeTriggersXml: lowered } = await vi.importActual<typeof import("../../src/triggers/lower-trigger-document.js")>("../../src/triggers/lower-trigger-document.js");

const workDir = await mkdtemp(path.join(tmpdir(), "sc2-adjutant-lowering-"));
afterAll(() => rm(workDir, { recursive: true, force: true }));

/** Compiles a reference Mission as the golden does. */
async function reference(name: string): Promise<void> {
  const blueprintPath = fileURLToPath(new URL(`../fixtures/workspaces/reference/missions/${name}/blueprint.json`, import.meta.url));
  const { blueprint, workspace } = await readMissionBlueprint(blueprintPath);
  const mission = await readMissionScript(blueprint, blueprintPath, workspace);
  const caseDir = await mkdtemp(path.join(workDir, "case-"));
  const audioDir = path.join(caseDir, "audio");
  await mkdir(audioDir);
  for (const line of scriptLines(mission!.script)) await writeFile(path.join(audioDir, `${line.soundId}.ogg`), `${line.soundId}\n`);
  await compileMission(workspace, blueprintPath, path.join(caseDir, "Mission.SC2Map"), { audioDir, savedAt: new Date("2026-01-01T00:00:00Z") });
}

const SCENES = ["", "## Scene 2: THE FIELD", "", "**NOVA** `D-01-01-02-001-NOVA`: TODO(author)", "**NOVA** `D-01-01-02-002-NOVA`: TODO(author)", "", "## Scene 3: THE RIDGE", "", "**NOVA** `D-01-01-03-001-NOVA`: TODO(author)", "**NOVA** `D-01-01-03-002-NOVA`: TODO(author)", ""].join("\n");
const unit = (id: string, x: number, y: number) => ({ id, name: id, zoneId: "field", kind: "unit", unitType: "Marine", player: 1, position: { x, y, z: 0 }, rotation: 0 });
const camera = { id: "cam-wide", name: "cam-wide", zoneId: "field", kind: "camera", position: { x: 20, y: 20 }, cameraTarget: { x: 20, y: 20 }, cameraValues: [{ index: "Distance", value: 30 }] };

/** Compiles Radio Field as tests/triggers/hero-moment-lines.test.ts does for its goldens. */
async function heroMoment({ triggerScene = false, afterHandback = false, timer = false }): Promise<void> {
  const root = await copyOf("cinematic");
  await cp(fileURLToPath(new URL("../fixtures/workspaces/bell/mods/bell-story/", import.meta.url)), path.join(root, "mods/bell-story"), { recursive: true });
  const configPath = path.join(root, "sc2-adjutant.workspace.json");
  await writeFile(configPath, JSON.stringify({ ...JSON.parse(await readFile(configPath, "utf8")), campaignMod: "Bell-Story", mods: ["bell-story"] }));
  const modPath = path.join(root, "mods/bell-story/blueprint.json");
  await writeFile(modPath, JSON.stringify({ ...JSON.parse(await readFile(modPath, "utf8")), characters: [{ speaker: "NOVA", id: "Nova" }, { speaker: "ZERATUL", id: "Zeratul" }], ui: { heroMoment: {} } }));
  const mission = path.join(root, "missions/radio-field");
  await writeFile(path.join(mission, "radio-field.md"), (await readFile(path.join(mission, "radio-field.md"), "utf8")) + SCENES);
  const blueprintPath = path.join(mission, "blueprint.json");
  const blueprint = JSON.parse(await readFile(blueprintPath, "utf8"));
  blueprint.anchors = [camera, unit("nova", 10, 10), unit("zeratul", 12, 10)];
  blueprint.screenplay.script.speakerAnchors = { NOVA: "nova" };
  blueprint.screenplay.script.cues.push({ scene: 3, cue: { type: "anchorEntersZone", anchorId: "zeratul", zoneId: "field" } });
  if (triggerScene) {
    blueprint.screenplay.script.cues.push({ scene: 2, cue: { type: "anchorEntersZone", anchorId: "nova", zoneId: "field" } });
    blueprint.screenplay.script.triggerScenes = [{ id: "landing", scene: 2 }];
    await mkdir(path.join(mission, "trigger-scenes"), { recursive: true });
    await writeFile(path.join(mission, "trigger-scenes/landing.json"), JSON.stringify({ shots: [{ camera: "cam-wide", afterMs: 0 }], ...(afterHandback ? { handback: { linesFrom: "radio_field-2-2" } } : {}) }));
  }
  if (timer) blueprint.outcomes = { victory: [], defeat: [{ type: "timer", seconds: 300 }] };
  await writeFile(blueprintPath, JSON.stringify(blueprint));
  await compileMission(await loadWorkspace(root), blueprintPath, path.join(await tempFolder(), "RadioField.SC2Map"));
}

const corpus = [
  { name: "Ember Reach", compile: () => reference("ember-reach") },
  { name: "Ember Reach (hero run)", compile: () => reference("ember-reach-run") },
  { name: "Radio Field's hero moment lines", compile: () => heroMoment({}) },
  { name: "Radio Field's held lines", compile: () => heroMoment({ triggerScene: true }) },
  { name: "Radio Field's lines after a handback", compile: () => heroMoment({ triggerScene: true, afterHandback: true }) },
  { name: "Radio Field's clocks", compile: () => heroMoment({ timer: true }) },
];

describe("a TriggerDocument lowered to GUI Bodies", () => {
  it.each(corpus)("is written for $name byte for byte as write-triggers-xml.ts writes it", async ({ compile }) => {
    written.length = 0;
    await compile();
    expect(written.length).toBeGreaterThan(0);
    for (const doc of written) expect(lowered(doc)).toBe(old(doc));
  }, 120_000);
});
