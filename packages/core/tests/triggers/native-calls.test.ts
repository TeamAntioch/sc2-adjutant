// The native-call check (#170): every call in a map script to a native or a library function the
// game's trigger library data (data/trigger-libraries.json) or a library in reach defines is given
// the number of arguments it takes, and every other call names a function something defines.
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { type GameLibrary, gameTriggerLibraries } from "../../src/mods/library-galaxy.js";
import { nativeCallFindings } from "../../src/triggers/native-calls.js";

const RULE = "//--------------------------------------------------------------------------------------------------";

/** A map script with one trigger, `name`, whose actions are `actions`, as the Editor lays it out. */
function mapScript(name: string, actions: readonly string[], { before = [] as readonly string[] } = {}): string {
  const id = name.replace(/[^A-Za-z0-9_]/g, "");
  return [
    'include "TriggerLibs/NativeLib"',
    ...before,
    "",
    RULE,
    `// Trigger: ${name}`,
    RULE,
    `bool gt_${id}_Func (bool testConds, bool runActions) {`,
    "    // Actions",
    "    if (!runActions) {",
    "        return true;",
    "    }",
    "",
    ...actions.map((action) => `    ${action}`),
    "    return true;",
    "}",
    "",
    RULE,
    `void gt_${id}_Init () {`,
    `    gt_${id} = TriggerCreate("gt_${id}_Func");`,
    `    TriggerAddEventMapInit(gt_${id});`,
    "}",
    "",
  ].join("\n");
}

describe("a map script's native calls", () => {
  it("reports a native given the wrong number of arguments, with its line and trigger", () => {
    const script = mapScript("Land Fall", ['UnitCreate(1, "Marine", 0, 1, PointFromId(3));']);
    expect(nativeCallFindings(script)).toEqual([
      {
        line: 12,
        source: "the trigger Land Fall",
        kind: "arguments",
        message: "UnitCreate is given 5 arguments but takes 6, so the game won't compile the map script and the map won't load: give it 6",
      },
    ]);
  });

  it("passes calls with the right number of arguments, an event's trigger counted, and the value natives the Editor writes", () => {
    const script = mapScript("Land Fall", [
      'UnitCreate(1, "Marine", 0, 1, PointFromId(3), 270.0);',
      "UnitIssueOrder(UnitFromId(4), OrderTargetingPoint(AbilityCommand(\"move\", 0), RegionGetCenter(RegionFromId(2))), c_orderQueueReplace);",
      "TriggerAddEventUnitDied(gt_LandFall, UnitRefFromUnit(UnitFromId(4)));",
      "CameraApplyInfo(1, CameraInfoFromId(5), 0.0, -1, 10.0, true);",
      "UnitGroupUnitFromEnd(UnitGroup(null, 1, null, UnitFilter(0, 0, 0, 0), 0), 1);",
      "Wait(1.0, c_timeGame);",
    ]);
    expect(nativeCallFindings(script)).toEqual([]);
  });

  it("reads past strings and comments that look like calls", () => {
    const script = mapScript("Land Fall", ['// Wait(1.0);', 'TriggerDebugOutput(1, StringToText("Wait(1.0); (\\"x\\")"), true);']);
    expect(nativeCallFindings(script)).toEqual([]);
  });

  it("reports a function nothing defines once, with where it is first called and how many calls there are", () => {
    const script = mapScript("Land Fall", ["UnitKillEverything(1);", "UnitKillEverything(2);"]);
    expect(nativeCallFindings(script)).toEqual([
      {
        line: 12,
        source: "the trigger Land Fall",
        kind: "unknown",
        message:
          "UnitKillEverything (2 calls) doesn't exist: the game (as of build B97364), the trigger libraries in reach of the map and the script define no function of that name, so the game won't compile the map script and the map won't load: check its name",
      },
    ]);
  });

  it("passes calls to the script's own functions and the libraries' init functions, and leaves a library out of reach alone", () => {
    const script = mapScript("Land Fall", ["gf_Helper(1, 2);", "libVCMI_gf_AnythingAtAll(1);"], {
      before: ["", "void gf_Helper (int lp_a, int lp_b) {", "}", "", "void InitLibs () {", "    libNtve_InitLib();", "    libVCMI_InitLib();", "}"],
    });
    expect(nativeCallFindings(script)).toEqual([]);
  });

  it("checks a library function's arguments, a game library's and a mod library's in reach", () => {
    const mod: GameLibrary = { functions: { "0000AAAA": { name: "Grant Reward", flags: ["action"], params: ["0000BBBB"] } }, params: { "0000BBBB": { identifier: "player", type: "int" } }, presetValues: {}, presets: {}, subFunctions: {} };
    const script = mapScript("Land Fall", ["libNtve_gf_UnitInRegion(UnitFromId(1));", "libCmpn_gf_GrantReward(1, 2);", "libCmpn_gf_NotInItsInterface(1);"]);
    expect(nativeCallFindings(script, { ...gameTriggerLibraries(), Cmpn: mod }).map((finding) => [finding.line, finding.message])).toEqual([
      [12, "libNtve_gf_UnitInRegion is given 1 argument but takes 2, so the game won't compile the map script and the map won't load: give it 2"],
      [13, "libCmpn_gf_GrantReward is given 2 arguments but takes 1, so the game won't compile the map script and the map won't load: give it 1"],
    ]);
  });

  it("reports the first call into a refused library in reach, with why, once per library", () => {
    const refused: GameLibrary = { functions: {}, params: {}, presetValues: {}, presets: {}, subFunctions: {}, refused: "the map doesn't load the Campaign Mod Cmpn-Story" };
    const script = mapScript("Land Fall", ["libCmpn_gf_GrantReward(1);", "libCmpn_gf_GrantReward(1);", "libCmpn_gf_Other();"]);
    expect(nativeCallFindings(script, { ...gameTriggerLibraries(), Cmpn: refused }).map((finding) => [finding.line, finding.message])).toEqual([
      [12, "libCmpn_gf_GrantReward calls into the library Cmpn, but the map doesn't load the Campaign Mod Cmpn-Story"],
    ]);
  });

  it("names a function as the source where the call is in no trigger", () => {
    const script = ['include "TriggerLibs/NativeLib"', "", RULE, "// Global Functions", RULE, "void gf_Helper () {", "    Wait(1.0);", "}", ""].join("\n");
    expect(nativeCallFindings(script)).toEqual([expect.objectContaining({ line: 7, source: "the function gf_Helper" })]);
  });

  it("reads a call in a while's or a return's parentheses as a call, and the keyword as none", () => {
    const script = mapScript("Land Fall", ["while (UnitIsAlive(UnitFromId(1))) {", "    Wait(1.0);", "}", "return (UnitGetOwner(UnitFromId(1)) == 1);"]);
    expect(nativeCallFindings(script).map((finding) => [finding.line, finding.message.split(" ").slice(0, 5).join(" ")])).toEqual([[13, "Wait is given 1 argument"]]);
  });

  it("counts an argument holding an array index, its index a call, as one", () => {
    const script = mapScript("Land Fall", ["TimerStart(gv_timers[UnitGetOwner(UnitFromId(1))][2], 5.0, false, c_timeGame);"]);
    expect(nativeCallFindings(script)).toEqual([]);
  });

  it("reports a call outside every function, at global scope, with its line and no source", () => {
    const script = ['include "TriggerLibs/NativeLib"', "timer gv_clock = TimerCreate(1);", ""].join("\n");
    expect(nativeCallFindings(script)).toEqual([{ line: 2, kind: "arguments", message: "TimerCreate is given 1 argument but takes 0, so the game won't compile the map script and the map won't load: give it 0" }]);
  });

  it("takes a native custom script declares, and a funcref variable, as defined", () => {
    const script = mapScript("Land Fall", ["funcref<gf_Helper> lv_cb;", "funcref<gf_Helper>[4] lv_cbs;", "lv_cb(1);", "lv_cbs[0](1);", "MyHiddenNative(1);"], {
      before: ["native int MyHiddenNative (int lp_a);", "void gf_Helper (int lp_a) {", "}"],
    });
    expect(nativeCallFindings(script)).toEqual([]);
  });

  it("gives the line in a script with CRLF line ends", () => {
    const script = mapScript("Land Fall", ["Wait(1.0);"]).replace(/\n/g, "\r\n");
    expect(nativeCallFindings(script)).toEqual([expect.objectContaining({ line: 12, source: "the trigger Land Fall" })]);
  });

  it("reads past a block comment, closed or not", () => {
    const script = mapScript("Land Fall", ["/* Wait(1.0);", "   UnitKillEverything(1); */", "Wait(1.0, c_timeGame);"]) + "/* Wait(1.0);\n";
    expect(nativeCallFindings(script)).toEqual([]);
  });

  it("leaves names alone that a script the map script includes could define", () => {
    const script = mapScript("Land Fall", ["gf_FromTheOtherFile(1);"], { before: ['include "Scripts/Shared"'] });
    expect(nativeCallFindings(script)).toEqual([]);
  });

  it("knows a native the Editor's function list leaves out, one no game file declares, and the game's own script functions, with their counts", () => {
    const script = mapScript("Land Fall", ["AISetUnitForceMover(UnitFromId(1), true);", "StatEventSend(StatEventLastCreated());", "AICampaignStart(1);", "AISetUnitForceMover(UnitFromId(1));"]);
    expect(nativeCallFindings(script).map((finding) => [finding.line, finding.kind, finding.message.split(",")[0]])).toEqual([[15, "arguments", "AISetUnitForceMover is given 1 argument but takes 2"]]);
  });

  it.each([
    ["with a word left out", "ActorFromUnit(null)", "Did you mean ActorScopeFromUnit?"],
    ["a letter off", "UnitCraete()", "Did you mean UnitCreate"],
    ["in the wrong case", "unitCreate()", "Did you mean UnitCreate"],
    ["the script's own, mistyped", "gf_SpawnWaves()", "Did you mean gf_SpawnWave?"],
    ["like nothing", "Frobnicate()", "check its name"],
  ])("suggests what a name %s may be meant for", (_, call, said) => {
    const [finding, ...others] = nativeCallFindings(mapScript("Land Fall", [`${call};`], { before: ["void gf_SpawnWave () {", "}"] }));
    expect(others).toEqual([]);
    expect(finding).toMatchObject({ kind: "unknown", message: expect.stringContaining(said) });
  });

  describe("given the scripts the map script includes", () => {
    const mod: GameLibrary = { functions: {}, params: {}, presetValues: {}, presets: {}, subFunctions: {} };
    const libraries = { ...gameTriggerLibraries(), Cmpn: mod };
    const within = 'include "TriggerLibs/NativeLib"\ninclude "LibCmpn"\nvoid gf_OfTheMap () {\n}\n';
    const script = "void Test () {\n    gf_OfTheMap();\n    CampaignHelper();\n    DeepHelper();\n    libCmpn_gf_Known();\n    libCmpn_gf_Nope();\n    ActorFromUnit(null);\n}\n";
    const files: Record<string, string> = { LibCmpn: 'include "LibCmpn_h"\nvoid CampaignHelper () {\n}\nvoid libCmpn_gf_Known () {\n}\n', LibCmpn_h: "void DeepHelper ();\n" };

    it("takes what they define as defined, and a name they don't as one that doesn't exist", () => {
      expect(nativeCallFindings(script, libraries, { within, included: (file) => files[file] }).map((finding) => [finding.line, finding.kind])).toEqual([[6, "unsure"], [7, "unknown"]]);
    });

    it("isn't sure of a name when one of them can't be found", () => {
      const findings = nativeCallFindings(script, libraries, { within, included: () => undefined });
      expect(new Set(findings.map((finding) => finding.kind))).toEqual(new Set(["unsure"]));
      expect(findings.at(-1)!.message).toContain("Unless LibCmpn, which the map script includes and this check hasn't read, defines it");
    });
  });
});

/** Every MapScript.galaxy under `dir`. */
function mapScripts(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return mapScripts(full);
    return name === "MapScript.galaxy" ? [full] : [];
  });
}

describe("the Editor's map scripts", () => {
  const fixtures = fileURLToPath(new URL("../fixtures/editor-triggers/", import.meta.url));
  it("call every native and library function in the data with the number of arguments the data gives", () => {
    const wrong = mapScripts(fixtures).flatMap((file) =>
      nativeCallFindings(readFileSync(file, "utf8"))
        .filter((finding) => finding.message.includes(" is given "))
        .map((finding) => `${path.relative(fixtures, file)}:${finding.line} ${finding.message}`),
    );
    expect(wrong).toEqual([]);
  });

  it("call no name the data and the script leave undefined, but the map functions their cut-down scripts lack", () => {
    const unknown = mapScripts(fixtures).flatMap((file) =>
      nativeCallFindings(readFileSync(file, "utf8"))
        .filter((finding) => !finding.message.includes(" is given "))
        .map((finding) => `${path.relative(fixtures, file).split(path.sep).join("/")}:${finding.line} ${finding.message.split(" ")[0]}`)
        // The fixtures are cut from saves, so a map function (gf_) they call may be defined in what was cut away.
        .filter((finding) => !/ gf_\w+$/.test(finding)),
    );
    expect(unknown).toEqual([]);
  });
});
