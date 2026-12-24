// The build: elements and times, a map from the stock example, and the checks that stop a build.
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import { buildTestbed, DIALOG_ROWS, INIT_FUNC, sequenceNames, readElement, RUNTIME_PATH } from "../build.ts";

const PACKAGE = fileURLToPath(new URL("..", import.meta.url));
const EXAMPLE = path.join(PACKAGE, "examples", "stock-units.json");

const folders: string[] = [];
afterEach(async () => {
  await Promise.all(folders.splice(0).map((folder) => rm(folder, { recursive: true, force: true })));
});

/** A folder laid out as the example expects: a base map (the least a map folder needs here) beside tests/. */
async function mission(): Promise<{ root: string; spec: string; outMap: string }> {
  const root = await mkdtemp(path.join(tmpdir(), "anim-testbed-"));
  folders.push(root);
  const map = path.join(root, "Ashfall-Relay.SC2Map");
  await mkdir(path.join(map, "Base.SC2Data", "GameData"), { recursive: true });
  await writeFile(path.join(map, "MapInfo"), "");
  await writeFile(path.join(map, "Base.SC2Data", "GameData", "UnitData.xml"), '<?xml version="1.0" encoding="utf-8"?>\n<Catalog>\n    <CUnit id="Kept"/>\n</Catalog>\n');
  await mkdir(path.join(root, "tests"));
  const spec = path.join(root, "tests", "stock-units.json");
  await cp(EXAMPLE, spec);
  return { root, spec, outMap: path.join(root, "output", "StockUnits.SC2Map") };
}

/** Writes `edit(spec)` over the spec at `file`. */
async function editSpec(file: string, edit: (spec: Record<string, any>) => void): Promise<void> {
  const text = (await readFile(file, "utf8"))
    .split("\n")
    .filter((line) => !line.trim().startsWith("//"))
    .join("\n");
  const spec = JSON.parse(text) as Record<string, any>;
  edit(spec);
  await writeFile(file, JSON.stringify(spec, null, 2));
}

describe("elements", () => {
  const keys = new Set(["zealot"]);
  const el = (e: Record<string, unknown>) => readElement({ at: 0, ...e } as never, keys);

  it("reads each kind at seconds from Play, with a stop, a place and muted", () => {
    expect(el({ anim: "attack" }).element).toEqual({ kind: "anim", what: "attack", on: "unit", child: "", at: 0, stop: -1, muted: false });
    expect(el({ sound: "Marine_Stimpack", at: 0.1, stop: 0.6, muted: true }).element).toEqual({ kind: "sound", what: "Marine_Stimpack", on: "unit", child: "", at: 0.1, stop: 0.6, muted: true });
    expect(el({ sound: "Marine_AttackImpact", at: 0.15, on: "target" }).element).toMatchObject({ on: "target" });
    expect(el({ actor: "Destroy", at: 2, on: "TestBurst" }).element).toMatchObject({ kind: "actor", what: "Destroy", on: "child", child: "TestBurst" });
    expect(el({ effect: "TestPunch", at: 0.2 }).element).toMatchObject({ kind: "effect", what: "TestPunch" });
    expect(el({ kill: true, at: 0.5 }).element).toMatchObject({ kind: "kill", what: "", at: 0.5 });
  });

  it("refuses no kind or two, a stop where none goes or before the time, and a place the kind can't take", () => {
    expect(el({}).problem).toMatch(/says no kind/);
    expect(el({ sound: "A", anim: "b" }).problem).toMatch(/it is anim and sound/);
    expect(el({ effect: "Boom", stop: 1 }).problem).toMatch(/a effect has no stop/);
    expect(el({ sound: "A", at: 1, stop: 0.5 }).problem).toMatch(/not after its time/);
    expect(el({ sound: "A", on: "Burst" }).problem).toMatch(/only an actor message goes to a child actor/);
    expect(el({ anim: "attack", on: "target" }).problem).toMatch(/a anim can't go on the target/);
    expect(el({ sound: "Two Words" }).problem).toMatch(/not a CSound id/);
    expect(el({ sound: "A", at: "strike" }).problem).toMatch(/is not a time: give seconds from Play/);
  });

  it("reads a move with its distance and ease, and a voice", () => {
    expect(el({ move: 5, at: 2.75, stop: 3.3125 }).element).toEqual({ kind: "move", what: "5", on: "unit", child: "", at: 2.75, stop: 3.3125, muted: false, distance: 5, ease: "linear" });
    expect(el({ move: -0.75, at: 0.1, stop: 0.35, ease: "out" }).element).toMatchObject({ what: "-0.75", distance: -0.75, ease: "out" });
    expect(el({ voice: "MonkBase_Pissed15", at: 0.5, stop: 1.5 }).element).toEqual({ kind: "voice", what: "MonkBase_Pissed15", on: "unit", child: "", at: 0.5, stop: 1.5, muted: false });
  });

  it("refuses a move without a stop or going nowhere, an ease on another kind, and a voice anywhere but the unit", () => {
    expect(el({ move: 5 }).problem).toMatch(/a move needs a stop/);
    expect(el({ move: 0, stop: 1 }).problem).toMatch(/a move of 0 cells goes nowhere/);
    expect(el({ sound: "A", ease: "out" }).problem).toMatch(/a sound has no ease: only a move does/);
    expect(el({ voice: "A", on: "target" }).problem).toMatch(/a voice is a transmission from the unit, so it can't go on "target"/);
    expect(el({ voice: "A", on: "Burst" }).problem).toMatch(/can't go on "Burst"/);
    expect(el({ move: 1, stop: 1, on: "target" }).problem).toMatch(/a move can't go on the target/);
    expect(el({ voice: "Two Words" }).problem).toMatch(/not a CSound id/);
  });

  it("keeps order, a unit's key as a place and on <event> as a time, not built yet", () => {
    expect(el({ order: "Stimpack" }).problem).toMatch(/kept for a unit's abilities, not built yet/);
    expect(el({ actor: "Destroy", on: "zealot" }).problem).toMatch(/kept for several units, not built yet/);
    expect(el({ sound: "A", at: "on impact" }).problem).toMatch(/kept for actor events, not built yet/);
  });

  it("orders the sequences by the spec's list, else as the units first name them", () => {
    const units = [{ sequences: { attack: {}, death: {} } }, { sequences: { voice: {}, attack: {} } }] as never;
    expect(sequenceNames({ units }).names).toEqual(["attack", "death", "voice"]);
    expect(sequenceNames({ units, sequences: ["voice", "attack", "death"] }).names).toEqual(["voice", "attack", "death"]);
    expect(sequenceNames({ units, sequences: ["attack", "attack"] }).problems).toEqual([expect.stringMatching(/"attack" is listed twice/), expect.stringMatching(/sequence "death", which the list leaves out/), expect.stringMatching(/sequence "voice"/)]);
  });
});

describe("buildTestbed", () => {
  it("builds the stock example into the map's Triggers and MapScript.galaxy", async () => {
    const { spec, outMap } = await mission();
    const result = await buildTestbed(spec, { workspace: null });
    expect(result.report.errors).toEqual([]);
    expect(result.built).toBe(true);
    expect(result.outMap).toBe(outMap);
    expect(result.counts).toMatchObject({ units: 3, sequences: 4, variations: 23, elements: 46, files: 0 });
    const triggers = await readFile(path.join(outMap, "Triggers"), "utf8");
    expect(triggers).toContain(`<InitFunc>${INIT_FUNC}</InitFunc>`);
    // The banks are preloaded, or a game reads them as empty at map init: a Map Initialization
    // trigger with a Preload Bank for each, from which the Editor writes BankList.xml, and the list.
    expect(triggers).toMatch(/<Item Type="Trigger" Id="E7710300"\/>\n {4}<\/Root>/);
    expect(triggers).toContain('<FunctionDef Type="FunctionDef" Library="Ntve" Id="00000120"/>');
    expect(triggers.match(/Library="Ntve" Id="7D278C76"/g)).toHaveLength(2);
    expect(triggers).toContain(`<Value>${result.tuneBank}</Value>`);
    expect(await readFile(path.join(outMap, "BankList.xml"), "utf8")).toContain(`<Bank Name="${result.tuneBank}" Player="1"/>`);
    const mapScript = await readFile(path.join(outMap, "MapScript.galaxy"), "utf8");
    expect(mapScript).toContain('Tb_U(0, "marine", "Marine"');
    // Sequences are names; each variation is followed by its elements: kind, what, animation, place, child, at, stop, muted, a move's distance and curve.
    expect(mapScript).toContain('Tb_Seq(0, "attack");');
    expect(mapScript).toContain('Tb_Seq(3, "voice");');
    expect(mapScript).toContain('Tb_A(0, 0, "attack", "AnimPlay Attack Attack NonLooping", 0.1, 0.15, 1.0);');
    expect(result.script).toMatch(/Tb_V\(0, 0, "the Marine's own rifle burst", "the Marine's own rifle burst", true\);\n {4}Tb_E\(0, "attack", 0, 0, "", 0\.0, -1\.0, false, 0\.0, 0, 1, "e[0-9a-f]{8}"\);\n {4}Tb_E\(1, "Marine_AttackLaunch", -1, 0, "", 0\.1, -1\.0, false, 0\.0, 0, 1, "e[0-9a-f]{8}"\);/);
    expect(mapScript).toContain('Tb_E(1, "Marine_Stimpack", -1, 0, "", 0.0, 0.6, false, 0.0, 0, 1, "e');
    expect(mapScript).toContain('Tb_E(1, "Marine_AttackImpact", -1, 1, "", 0.15, -1.0, false, 0.0, 0, 1, "e');
    expect(mapScript).toContain('Tb_E(4, "", -1, 0, "", 0.0, -1.0, false, 0.0, 0, 1, "e');
    expect(mapScript).toContain("Tb_Init();");
    // The base map's own data is kept.
    expect(await readFile(path.join(outMap, "Base.SC2Data", "GameData", "UnitData.xml"), "utf8")).toContain('<CUnit id="Kept"/>');
    expect(existsSync(result.scriptPath)).toBe(true);
  });

  it("writes a move's distance and curve, and refuses a voice at or after the kill", async () => {
    const { spec } = await mission();
    await editSpec(spec, (s) => {
      s.units[1].sequences.death.variations.push({ elements: [{ voice: "Zealot_Yes", at: 0 }, { kill: true, at: 0.5 }, { voice: "Zealot_Ready", at: 0.5 }] });
      s.units[1].sequences.voice.variations.push({ elements: [{ voice: "Zealot_Yes", at: 0, stop: 0.8 }, { voice: "No_Such_Line", at: 1 }] });
    });
    const result = await buildTestbed(spec, { workspace: null, check: true });
    expect(result.script).toContain('Tb_E(5, "-0.75", -1, 0, "", 0.1, 0.35, false, -0.75, 2, 1, "e');
    expect(result.script).toContain('Tb_E(6, "Zealot_Yes", -1, 0, "", 0.0, 0.8, false, 0.0, 0, 1, "e');
    expect(result.report.errors).toEqual([
      "zealot death 2: the voice Zealot_Ready is at or after the kill, and a dead unit sends no transmission",
      'zealot voice 3, element 2: no CSound "No_Such_Line" in the game or the Workspace',
    ]);
  });

  it("checks without writing the map", async () => {
    const { spec, outMap } = await mission();
    const result = await buildTestbed(spec, { workspace: null, check: true });
    expect(result.report.errors).toEqual([]);
    expect(result.built).toBe(false);
    expect(existsSync(outMap)).toBe(false);
  });

  it("refuses a missing sound, an unknown unit, a bad time, an animation the unit lacks and a sequence the list leaves out", async () => {
    const { spec } = await mission();
    await editSpec(spec, (s) => {
      s.units[0].sequences.attack.variations.push({ elements: [{ sound: "Not_A_Sound" }, { sound: "Marine_Yes", at: "later" }, { anim: "cower" }, { kill: true }, { kill: true, at: 1 }] });
      s.units[1].unit = "NoSuchUnit";
      s.units[2].sequences.dance = { variations: [{ elements: [{ sound: "Marine_Yes" }] }] };
    });
    const result = await buildTestbed(spec, { workspace: null });
    expect(result.built).toBe(false);
    expect(result.report.errors).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/marine attack 4, element 1: no CSound "Not_A_Sound"/),
        expect.stringMatching(/element 2: at "later" is not a time/),
        expect.stringMatching(/element 3: marine has no animation "cower" \(it has attack\)/),
        expect.stringMatching(/marine attack 4: more than one kill/),
        expect.stringMatching(/no CUnit "NoSuchUnit"/),
        expect.stringMatching(/sequence "dance", which the list leaves out/),
      ]),
    );
  });

  it("warns about a word that isn't one of SC2's animation words", async () => {
    const { spec } = await mission();
    await editSpec(spec, (s) => {
      // A unit core has no model of the same name for, so its clips aren't known.
      s.units[0].unit = "Colonist";
      s.units[0].animations.mega = { play: "AnimPlay Attack Attack,Mega NonLooping", strike: 1 };
    });
    const result = await buildTestbed(spec, { workspace: null, check: true });
    expect(result.report.warnings).toEqual(expect.arrayContaining([expect.stringMatching(/"Mega" .* is not one of SC2's animation words/)]));
  });

  it("runs an effect, checked against the spec's own effects and warned about otherwise", async () => {
    const { root, spec } = await mission();
    await writeFile(path.join(root, "tests", "fx.xml"), '<Catalog>\n    <CEffectDamage id="TestPunch"/>\n</Catalog>\n');
    await editSpec(spec, (s) => {
      s.data = ["fx.xml"];
      s.units[2].sequences.impact.variations.push({ elements: [{ effect: "TestPunch", at: 0.1 }, { effect: "Marauder_StockGuess" }] });
    });
    const result = await buildTestbed(spec, { workspace: null, check: true });
    expect(result.report.errors).toEqual([]);
    expect(result.report.warnings).toEqual([expect.stringMatching(/"Marauder_StockGuess" is not one of the spec's or the Workspace's effects/)]);
    expect(result.script).toContain('Tb_E(2, "TestPunch", -1, 0, "", 0.1, -1.0, false, 0.0, 0, 1, "e');
  });

  it("plays another of the unit's animations in a variation, cleared at its stop, and tags it", async () => {
    const { spec } = await mission();
    await editSpec(spec, (s) => {
      s.units[0].animations.flinch = { play: "AnimPlay Damage Damage NonLooping" };
      s.units[0].sequences.attack.variations.push({ elements: [{ anim: "flinch", at: 0, stop: 0.4 }, { sound: "Marine_Yes", at: 0.1 }], note: "the flinch instead" });
    });
    const result = await buildTestbed(spec, { workspace: null, check: true });
    expect(result.report.errors).toEqual([]);
    // The stock Marine has no Damage clip; its model is only taken to be Marine, so that's a warning.
    expect(result.report.warnings).toEqual([expect.stringMatching(/^marine animation "flinch": .* matches none of the clips of the model Marine, taken to be the unit's by its name/)]);
    expect(result.script).toContain('Tb_A(0, 1, "flinch", "AnimPlay Damage Damage NonLooping", 0.0, 0.0, 1.0);');
    expect(result.script).toContain('Tb_E(0, "flinch", 1, 0, "", 0.0, 0.4, false, 0.0, 0, 1, "e');
  });

  it("names the tuning bank, counts a repeated element's occurrence, gives each its own section and warns past the dialog's rows", async () => {
    const { spec } = await mission();
    await editSpec(spec, (s) => {
      s.units[0].sequences.attack.variations.push({ elements: Array.from({ length: 16 }, (_, i) => ({ sound: "Marine_Yes", at: i / 10 })) });
    });
    const result = await buildTestbed(spec, { workspace: null, check: true });
    expect(result.report.errors).toEqual([]);
    expect(result.tuneBank).toBe("AnimTuneStockUnits");
    expect(result.script).toContain('const string TB_TUNE_BANK = "AnimTuneStockUnits";');
    expect(result.script).toContain('Tb_E(1, "Marine_Yes", -1, 0, "", 0.1, -1.0, false, 0.0, 0, 2, "e');
    const sections = [...result.script!.matchAll(/Tb_E\(.*, "(e[0-9a-f]{8}(?:_\d+)?)"\);/g)].map((m) => m[1]);
    expect(sections.length).toBe(result.counts.elements);
    expect(new Set(sections).size).toBe(sections.length);
    expect(result.report.warnings).toContain("marine attack 4: 16 elements, and the dialog shows the first 15; the rest play but can't be tuned in the game");
  });

  it("warns past the rows the runtime's dialog has", async () => {
    expect(await readFile(RUNTIME_PATH, "utf8")).toContain(`const int TB_ROWS = ${DIALOG_ROWS};`);
  });

  it("refuses the old moment definitions and cues, saying where they went", async () => {
    const { spec } = await mission();
    await editSpec(spec, (s) => {
      s.units[0].sequences.attack.variations[0] = { cues: ["Marine_Yes"] };
      s.units[0].animations.attack.clear = 0.4;
    });
    const result = await buildTestbed(spec, { workspace: null, check: true });
    expect(result.report.errors).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^units\.0\.sequences\.attack\.variations\.0: Unrecognized key.*cues are now "elements"/),
        expect.stringMatching(/^units\.0\.animations\.attack: Unrecognized key.*clear is now the "stop"/),
      ]),
    );
  });

  it("refuses moments, a unit's moments and a tour stop's moment, saying they're action sequences now", async () => {
    const { spec } = await mission();
    await editSpec(spec, (s) => {
      s.moments = s.sequences;
      delete s.sequences;
      s.units[0].moments = s.units[0].sequences;
      delete s.units[0].sequences;
      s.tour[0].moment = s.tour[0].sequence;
      delete s.tour[0].sequence;
    });
    const result = await buildTestbed(spec, { workspace: null, check: true });
    expect(result.report.errors).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^\(spec\): Unrecognized key.*moments are action sequences now: "sequences"/),
        expect.stringMatching(/^units\.0: Unrecognized key.*moments are action sequences now/),
        expect.stringMatching(/^tour\.0: Unrecognized key.*a tour stop's "moment" is its "sequence" now/),
      ]),
    );
  });

  it("routes the spec's own data to its catalogs, and checks the models its actors name", async () => {
    const { root, spec, outMap } = await mission();
    await writeFile(
      path.join(root, "tests", "fx.xml"),
      `<?xml version="1.0" encoding="utf-8"?>
<Catalog>
    <!-- a comment the build drops -->
    <CModel id="TestBurst" parent="ImpactFX">
        <Model value="Assets\\Effects\\Other\\PhysicsImpactFleshMassive\\PhysicsImpactFleshMassive.m3"/>
    </CModel>
    <CActorModel id="TestBurst" parent="ModelAnimationStyleOneShotUNIT">
        <Model value="TestBurst"/>
        <HostSiteOps Ops="SOpAttachShield"/>
    </CActorModel>
    <CActorModel id="TestMissing" parent="ModelAddition">
        <Model value="NoSuchModel"/>
    </CActorModel>
</Catalog>
`,
    );
    await editSpec(spec, (s) => {
      s.data = ["fx.xml"];
      s.units[0].sequences.death.variations[0].elements.push({ actor: "Create TestBurst", at: 0.1 });
    });
    const failed = await buildTestbed(spec, { workspace: null });
    expect(failed.report.errors).toEqual([expect.stringMatching(/actor model "NoSuchModel"/)]);
    await writeFile(path.join(root, "tests", "fx.xml"), (await readFile(path.join(root, "tests", "fx.xml"), "utf8")).replace(/ {4}<CActorModel id="TestMissing"[\s\S]*?<\/CActorModel>\n/, ""));
    const result = await buildTestbed(spec, { workspace: null });
    expect(result.report.errors).toEqual([]);
    const models = await readFile(path.join(outMap, "Base.SC2Data", "GameData", "ModelData.xml"), "utf8");
    expect(models).toContain('<CModel id="TestBurst" parent="ImpactFX">');
    expect(models).not.toContain("a comment the build drops");
    const actors = await readFile(path.join(outMap, "Base.SC2Data", "GameData", "ActorData.xml"), "utf8");
    expect(actors).toMatch(/^<\?xml[\s\S]*<CActorModel id="TestBurst"[\s\S]*<\/Catalog>\n$/);
  });

  it("copies a spec's own sound files into the map with a CSound for them", async () => {
    const { root, spec, outMap } = await mission();
    await mkdir(path.join(root, "private", "nested"), { recursive: true });
    for (const file of ["grunt_01.wav", "grunt_02.wav", "other.wav"]) await writeFile(path.join(root, "private", "nested", file), "RIFF");
    await editSpec(spec, (s) => {
      s.roots = { mine: path.join(root, "private") };
      s.sounds = { Test_Grunt: { parent: "Combat", from: "mine:", files: ["GRUNT_0?.wav"] } };
      s.units[0].sequences.voice.variations.push({ elements: [{ sound: "Test_Grunt" }] });
    });
    const result = await buildTestbed(spec, { workspace: null });
    expect(result.report.errors).toEqual([]);
    expect(result.counts.files).toBe(2);
    const sounds = await readFile(path.join(outMap, "Base.SC2Data", "GameData", "SoundData.xml"), "utf8");
    expect(sounds).toContain('<CSound id="Test_Grunt" parent="Combat">');
    expect(sounds).toContain('<AssetArray File="Assets\\Sounds\\StockUnits\\Test_Grunt\\grunt_01.wav"/>');
    expect(existsSync(path.join(outMap, "Assets", "Sounds", "StockUnits", "Test_Grunt", "grunt_02.wav"))).toBe(true);
  });

  it("copies a voice line and its FaceFX as a VO CSound, and gives a new model its facial", async () => {
    const { root, spec, outMap } = await mission();
    const lines = path.join(root, "private", "lines");
    await mkdir(lines, { recursive: true });
    await writeFile(path.join(lines, "pissed_15.ogg"), "OggS");
    await writeFile(path.join(lines, "pissed_15.fxe"), "FXE MonkBase_Pissed15 animation");
    await writeFile(path.join(root, "private", "lefty.m3"), "not a model");
    await writeFile(path.join(root, "private", "face.fxa"), "FXA");
    await editSpec(spec, (s) => {
      s.roots = { mine: path.join(root, "private") };
      s.sounds = { MonkBase_Pissed15: { from: "mine:lines", files: ["pissed_15.ogg"], voice: true, fields: { Volume: "-3" } } };
      s.units.push({ key: "lefty", new: { id: "TestLefty", model: "mine:lefty.m3", facial: "mine:face.fxa" }, sequences: { voice: { variations: [{ elements: [{ voice: "MonkBase_Pissed15" }] }] } } });
    });
    const result = await buildTestbed(spec, { workspace: null });
    expect(result.report.errors).toEqual([]);
    expect(result.report.warnings.filter((w) => /facial|FaceFX/.test(w))).toEqual([]);
    const vo = path.join(outMap, "enUS.SC2Data", "LocalizedData", "Sounds", "VO");
    expect(existsSync(path.join(vo, "MonkBase_Pissed15.ogg"))).toBe(true);
    expect(existsSync(path.join(vo, "MonkBase_Pissed15.fxe"))).toBe(true);
    const sounds = await readFile(path.join(outMap, "Base.SC2Data", "GameData", "SoundData.xml"), "utf8");
    expect(sounds).toContain('<CSound id="MonkBase_Pissed15" parent="VO">\n        <Volume value="-3"/>\n    </CSound>');
    const models = await readFile(path.join(outMap, "Base.SC2Data", "GameData", "ModelData.xml"), "utf8");
    expect(models).toContain('<FacialController value="Assets\\Models\\TestLefty\\face.fxa"/>\n        <Flags index="Facial" value="1"/>');
    expect(existsSync(path.join(outMap, "Assets", "Models", "TestLefty", "face.fxa"))).toBe(true);
  });

  it("refuses a voice line of two files, not an .ogg or without its .fxe, and warns about an .fxe without its name or a new model without a facial", async () => {
    const { root, spec } = await mission();
    const lines = path.join(root, "private");
    await mkdir(lines, { recursive: true });
    for (const file of ["a_01.ogg", "a_02.ogg", "b.wav", "c.ogg", "d.ogg", "d.fxe"]) await writeFile(path.join(lines, file), "x");
    await writeFile(path.join(root, "private", "lefty.m3"), "not a model");
    await editSpec(spec, (s) => {
      s.sounds = {
        Line_A: { from: lines, files: ["a_0?.ogg"], voice: true },
        Line_B: { from: lines, files: ["b.wav"], voice: true },
        Line_C: { from: lines, files: ["c.ogg"], voice: true },
        Line_D: { from: lines, files: ["d.ogg"], voice: true },
      };
      s.units.push({ key: "lefty", new: { id: "TestLefty", model: path.join(lines, "lefty.m3") }, sequences: { voice: { variations: [{ elements: [{ voice: "Line_D" }] }] } } });
    });
    const result = await buildTestbed(spec, { workspace: null, check: true });
    expect(result.report.errors).toEqual([
      "sound Line_A: a voice line is one file, and 2 match (a_01.ogg, a_02.ogg)",
      "sound Line_B: a voice line is an .ogg, and b.wav is not",
      `sound Line_C: no c.fxe beside ${path.join(lines, "c.ogg")}, the FaceFX a voice line lip-syncs from`,
    ]);
    expect(result.report.warnings).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^sound Line_D: d\.fxe doesn't hold the name "Line_D"/),
        "lefty voice 1, element 1: lefty is a new model with no \"facial\" (.fxa), so the voice plays but its mouth won't move",
      ]),
    );
  });

  it("refuses a sound file name found in two of the folder's subfolders", async () => {
    const { root, spec } = await mission();
    for (const sub of ["a", "b"]) {
      await mkdir(path.join(root, "private", sub), { recursive: true });
      await writeFile(path.join(root, "private", sub, "grunt_01.wav"), "RIFF");
    }
    await editSpec(spec, (s) => {
      s.sounds = { Test_Grunt: { from: path.join(root, "private"), files: ["grunt_01.wav"] } };
    });
    const result = await buildTestbed(spec, { workspace: null, check: true });
    expect(result.report.errors).toEqual([expect.stringMatching(/more than one file .* is named grunt_01\.wav/)]);
  });

  it("makes a new unit an air unit at the height its fly gives, 3.75 by default", async () => {
    const { root, spec, outMap } = await mission();
    await writeFile(path.join(root, "tests", "lefty.m3"), "not a model");
    await editSpec(spec, (s) => {
      s.units.push({ key: "walker", new: { id: "TestWalker", model: "lefty.m3" } });
      s.units.push({ key: "flier", new: { id: "TestFlier", model: "lefty.m3", fly: true } });
      s.units.push({ key: "high", new: { id: "TestHigh", model: "lefty.m3", fly: { height: 6.5 } } });
    });
    const result = await buildTestbed(spec, { workspace: null });
    expect(result.report.errors).toEqual([]);
    expect(result.report.notes).toEqual(expect.arrayContaining(["flier: an air unit, flying at 3.75", "high: an air unit, flying at 6.5"]));
    expect(result.report.notes.filter((n) => n.startsWith("walker:") && /air unit/.test(n))).toEqual([]);
    const units = await readFile(path.join(outMap, "Base.SC2Data", "GameData", "UnitData.xml"), "utf8");
    const cunit = (id: string) => units.slice(units.indexOf(`<CUnit id="${id}">`), units.indexOf("</CUnit>", units.indexOf(`<CUnit id="${id}">`)));
    const air = (height: string) =>
      `        <Mover value="Fly"/>\n        <Height value="${height}"/>\n        <PlaneArray index="Ground" value="0"/>\n        <PlaneArray index="Air" value="1"/>\n        <Collide index="Ground" value="0"/>\n        <Collide index="Flying" value="1"/>\n`;
    expect(cunit("TestFlier")).toContain(air("3.75"));
    expect(cunit("TestHigh")).toContain(air("6.5"));
    expect(cunit("TestWalker")).toContain('<Collide index="Ground" value="0"/>');
    expect(cunit("TestWalker")).not.toMatch(/Mover|Height|PlaneArray|Flying/);
  });

  it("refuses a fly on a stock unit, a height outside fly, and a height that isn't above 0", async () => {
    const { spec } = await mission();
    await editSpec(spec, (s) => {
      s.units[0].fly = true;
      s.units.push({ key: "a", new: { id: "TestA", model: "a.m3", height: 3 } });
      s.units.push({ key: "b", new: { id: "TestB", model: "b.m3", fly: { height: 0 } } });
      s.units.push({ key: "c", new: { id: "TestC", model: "c.m3", fly: false } });
    });
    const result = await buildTestbed(spec, { workspace: null, check: true });
    expect(result.built).toBe(false);
    expect(result.report.errors).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^units\.0: .*"fly".* \(only a "new" unit can fly/),
        expect.stringMatching(/^units\.\d+\.new: .*"height".* \(an air unit's height goes in its "fly"/),
        expect.stringMatching(/^units\.\d+\.new\.fly\.height: "fly" is true or \{ "height"/),
      ]),
    );
    expect(result.report.errors).toEqual(expect.arrayContaining([expect.stringMatching(/^units\.\d+\.new\.fly: "fly" is true or \{ "height"/)]));
  });

  it("refuses a control character, a repeated key, a new unit named as a stock one, an unclosed data element and a tour variation the unit lacks", async () => {
    const { root, spec } = await mission();
    await writeFile(path.join(root, "tests", "bad.xml"), '<Catalog>\n    <CModel id="Open">\n        <Model value="x"/>\n</Catalog>\n');
    await editSpec(spec, (s) => {
      s.units[0].sequences.attack.variations[0].note = "two\nlines";
      s.units[2].key = "marine";
      s.units.push({ key: "custom", new: { id: "Zergling", model: "nothing.m3" } });
      s.data = ["bad.xml"];
      s.tour = [{ unit: "zealot", sequence: "voice", variation: 5, hold: 0.5 }];
    });
    const result = await buildTestbed(spec, { workspace: null, check: true, tour: true });
    expect(result.report.errors).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^units\.0\.sequences\.attack\.variations\.0\.note: holds a line break/),
        expect.stringMatching(/the key "marine" is given twice/),
        expect.stringMatching(/"Zergling" is already a unit/),
        expect.stringMatching(/bad\.xml: <CModel> .* has no closing <\/CModel>/),
        expect.stringMatching(/tour stop 1: zealot has no voice variation 5/),
      ]),
    );
  });

  it("writes the map beside the base map, in its output/, when the spec gives no out", async () => {
    const { root, spec } = await mission();
    await editSpec(spec, (s) => {
      delete s.out;
    });
    const result = await buildTestbed(spec, { workspace: null, check: true });
    expect(result.outMap).toBe(path.join(root, "output", "StockUnits.SC2Map"));
  });

  it("writes the map only inside an output/ folder", async () => {
    const { spec } = await mission();
    await editSpec(spec, (s) => {
      s.out = "../elsewhere/StockUnits.SC2Map";
    });
    const result = await buildTestbed(spec, { workspace: null });
    expect(result.report.errors).toEqual([expect.stringMatching(/not inside an output\/ folder/)]);
  });

  it("adds the tour only for a capture, each stop with its unit, sequence and variation", async () => {
    const { spec } = await mission();
    const plain = await buildTestbed(spec, { workspace: null, check: true });
    expect(plain.script).not.toMatch(/^\s+Tb_T\(/m);
    const toured = await buildTestbed(spec, { workspace: null, check: true, tour: true });
    expect(toured.report.errors).toEqual([]);
    expect(toured.script).toContain("Tb_T(0, 0, 1, 0.5);");
    expect(toured.script).toContain("Tb_T(1, 1, 0, 0.6);");
  });

  it("reports a spec that doesn't parse, with the path of each problem", async () => {
    const { spec } = await mission();
    await editSpec(spec, (s) => {
      s.units[0].unit = undefined;
      s.units[1].sequences.attack.variations[0].elements[0].kind = "clip";
    });
    const result = await buildTestbed(spec, { workspace: null });
    expect(result.report.errors).toEqual(expect.arrayContaining([expect.stringMatching(/^units\.1\.sequences\.attack\.variations\.0\.elements\.0: Unrecognized key/), expect.stringMatching(/^units\.0: Give a unit "unit"/)]));
  });
});
