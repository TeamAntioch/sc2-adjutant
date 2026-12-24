# Galaxy Natives

What the reverse-engineered native table tells us about the Galaxy calls our generated `MapScript.galaxy` makes and what it leaves out, and the [native-call check](#the-native-call-check) every compile and `check` run on a map script.

Sources:

- `sc2-ida-mcp-setup` (read-only clone of `github.com/sc2-arcade-watcher/sc2-ida-mcp-setup`), notes on the Windows client, build 96921 (5.0.15). We target 5.0.17 (build 98310). Names, type codes and error names carry over; addresses, struct offsets and registration indices don't, so they are left out. Paths below are relative to the clone.
  - `output/galaxy-native-binding-96921.json`
  - `docs/galaxy-native-catalog.md`
  - `docs/galaxy-vm-interpreter.md`
- Our writers: `packages/core/src/triggers/trigger-catalog.ts` and `packages/core/src/triggers/write-map-script.ts`.
- Our trigger findings, [map-package-findings.md](./map-package-findings.md#triggers), and the `sc2-ida-mcp-setup` entry in [map-package-findings.md](./map-package-findings.md#tools-evaluated).

Nothing here was tested in the game. Counts and arities come from reading the JSON with a scratch script.

## What applies to us

| Applies to our Mac 5.0.17 build | Build-specific internals (not used here) |
|---|---|
| Native names and arities | Implementation addresses (`impl` in the JSON) |
| One-letter type codes and their Galaxy types | Registration / dispatch index (`i`) |
| Trigger function signature `bool (bool, bool)` | VM struct layouts and offsets |
| Error names (`e_execTimeout`, ...) and the 8 MB code limit | Numeric error IDs (keep only as identifiers) |
| `MapScript.galaxy` is compiled on every map load | Opcode table, GC handle layout |

Natives added after 5.0.15 are missing from the JSON. Natives whose arity changed would show up as false mismatches. Neither case has been seen in our calls.

## The binding JSON

Source: `output/galaxy-native-binding-96921.json`.

Top level: `build` (96921), `count` (2874), `note`, `rows`. Each row:

| Field | Meaning | Use to us |
|---|---|---|
| `i` | Registration index, which is also the case number in the VM's native switch | None. Bytecode isn't stored in maps. |
| `name` | Native name as written in Galaxy (`UnitCreate`) | Yes |
| `impl` | Address of the implementation in the 96921 Windows binary | None |
| `arity` | Parameter count | Yes |
| `ret` | Return type code, or `null` | Yes |
| `params` | One type code per parameter; `"-"` for zero parameters; or `null` | Yes |
| `impl_name` | Set for 23 stubs: 21 shared `nullsub` stubs (e.g. `DebugInt`, `DebugFixed`, `DebugPoint`) and 2 camera natives kept under other names | Tells you a native does nothing in release builds |

Names are unique. For every row with a signature, `len(params) == arity`.

### Count

The JSON has 2,874 rows. `docs/galaxy-native-catalog.md` says 2,857. The difference is the 17 natives with 7 or more parameters. The catalog's registration table only covers the 1-to-6-parameter registrars, and those 17 are the rows with null signatures below.

Arity distribution: 0 → 310, 1 → 683, 2 → 1,004, 3 → 539, 4 → 205, 5 → 88, 6 → 28, 7 → 13, 8 → 1, 10 → 1, 12 → 1, 13 → 1.

### Natives with null signatures

These 17 rows have `arity` but `ret` and `params` are `null`. Only the arity can be checked from the JSON.

| Native | Arity |
|---|---|
| `AIDefaultEconomy` | 7 |
| `AILimitTech` | 7 |
| `AIBestTargetPoint` | 8 |
| `MakeMsgAnimBracketStart` | 7 |
| `MakeMsgAnimPlay` | 7 |
| `CameraShakeStart` | 7 |
| `DialogControlSetPositionRelative` | 7 |
| `DialogControlInvokeAsText` | 7 |
| `DialogControlInvokeAsString` | 7 |
| `PortraitCreate` | 10 |
| `SoundPlayAtPointForPlayer` | 7 |
| `SoundPlayOnUnitForPlayer` | 7 |
| `TextTagCreate` | 7 |
| `TransmissionSendForPlayerSelect` | 13 |
| `TransmissionSendForPlayer` | 12 |
| `UnitAbilitySpendExplicit` | 7 |
| `TriggerAddEventKeyPressed` | 7 |

`TransmissionSendForPlayerSelect` is the native behind our "Send Transmission For Player" call, so its argument types can't be checked from this file.

### Type codes

37 codes. The Galaxy type names come from the compiler type table in `docs/galaxy-vm-interpreter.md` §13.3. Counts are from the JSON (the occurrence column in `docs/galaxy-native-catalog.md` mixes return and parameter counts, so don't rely on it).

| Code | Galaxy type | As return | As parameter |
|---|---|---|---|
| `-` | void (also the `params` value for zero parameters) | 1,456 | — |
| `?` | bool | 245 | 461 |
| `1` | byte | 2 | 2 |
| `2` | color | 9 | 31 |
| `3` | fixed | 145 | 348 |
| `4` | int | 445 | 2,237 |
| `s` | string | 151 | 1,108 |
| `x` | text | 55 | 157 |
| `U` | unit | 70 | 374 |
| `u` | unitgroup | 43 | 68 |
| `v` | unitref | 4 | 44 |
| `f` | unitfilter | 4 | 13 |
| `p` | point | 66 | 149 |
| `r` | region | 10 | 39 |
| `l` | playergroup | 11 | 226 |
| `T` | trigger | 6 | 127 |
| `t` | timer | 5 | 14 |
| `a` | abilcmd | 13 | 29 |
| `o` | order | 12 | 27 |
| `d` | soundlink | 3 | 16 |
| `n` | sound | 3 | 9 |
| `y` | transmissionsource | 7 | 5 |
| `i` | actor | 14 | 25 |
| `e` | actorscope | 10 | 12 |
| `M` | doodad | 3 | 3 |
| `m` | marker | 6 | 19 |
| `R` | revealer | 4 | 5 |
| `c` | camerainfo | 4 | 9 |
| `b` | bank | 5 | 53 |
| `W` | wave | 7 | 42 |
| `w` | waveinfo | 4 | 7 |
| `g` | wavetarget | 23 | 10 |
| `j` | aifilter | 3 | 23 |
| `k` | effecthistory | 1 | 9 |
| `z` | bitmask | 1 | 18 |
| `{` | datetime | 4 | 13 |
| `q` | generichandle | 3 | 4 |

The catalog doc calls `q` "animquery". The VM doc's compiler table calls it `generichandle`, and `DataTableGetGenericHandle` returns `q`, so `generichandle` is the better name (anim queries are one kind of handle).

### What's missing

- **Parameter names.** Only types.
- **Constants.** No `c_*` values (`c_gameOverVictory`, `c_timeGame`, ...). The Galaxy compiler knows them; the JSON doesn't.
- **Ntve FunctionDef, ParamDef and Preset IDs.** The JSON is the engine side. The Editor's GUI IDs (`00B542C6` and so on) live in the trigger library definitions.
- **Library functions.** `libNtve_gf_*`, `libHots_*`, `libVCMI_*` and a Campaign Mod's own `lib<Prefix>_*` are Galaxy code in TriggerLibs, not natives, so they aren't listed.
- **Signatures for the 17 natives above.**
- **Anything added after build 96921.**

## Natives, FunctionDefs and library functions

Three layers, which the Editor blurs:

1. **Native.** An engine function with no Galaxy body, declared `native` in `TriggerLibs/natives.galaxy`. This is what the JSON lists.
2. **Ntve FunctionDef.** A GUI definition in `NativeLib.TriggerLib` (library `Ntve`), referenced by opaque ID in our `Triggers` XML. Many FunctionDefs render straight to one native call: "Game Over" (`00000198`) becomes `GameOver(...)`. The Galaxy argument order follows the native and can differ from the XML parameter order (see `sendTransmission` in `trigger-catalog.ts`). [map-package-findings.md](./map-package-findings.md#triggers) says the XML order is definition order; the header comment in `trigger-catalog.ts` says it is whatever the Editor wrote and can differ. We copy the Editor either way.
3. **Library function.** A FunctionDef with a Galaxy body. The Editor compiles it into the library script as `libNtve_gf_<Name>`, and the map script calls that. Example: "Unit In Region" (`22E8E351`) renders `libNtve_gf_UnitInRegion(...)`. Library enums show up as `libNtve_ge_*` presets. The map reaches them through `include "TriggerLibs/NativeLib"` and `libNtve_InitLib()`.

Some FunctionDefs render as operators rather than calls: "Set Variable", "Comparison" and "Arithmetic (Real)" in our catalog.

Where to get full prototypes:

| Need | Source |
|---|---|
| Native prototypes with parameter names, plus `c_*` constants | `TriggerLibs/natives.galaxy` in `sc2-arcade-watcher/sc2-game-data` |
| FunctionDef / ParamDef / Preset IDs and their Galaxy rendering | `mods/core.sc2mod/base.sc2data/TriggerLibs/NativeLib.TriggerLib` in `SC2Mapster/SC2GameData` (patch 5.0.3; every ID we checked matches 5.0.17) |
| Display names | `enus.sc2data/LocalizedData/TriggerStrings.txt` in the same repo |
| Campaign libraries (VCMI, Hots) | `campaigns/voidstory.sc2campaign/base.sc2data/TriggerLibs/` in `SC2Mapster/SC2GameData` |
| A Campaign Mod's own library | its `Triggers` file, in the mod's package |

## Natives our writers call

Regenerated on 2026-10-25 by scanning string and template literals in `packages/core/src/triggers/trigger-catalog.ts` and `packages/core/src/triggers/write-map-script.ts`, then cross-checked against the generated `MapScript.galaxy` for a compiled Mission and `lighting-preview` and the three Editor fixtures in `packages/core/tests/fixtures/editor-triggers/`. Script: `scan_natives.py` in the session scratchpad (`/private/tmp/claude-501/-Users-abw-repos-sc2-mapper/b7d1d154-e2f1-4db7-9fd3-ac1e6ee665ca/scratchpad/scan_natives.py`).

Every call below exists in the 96921 table, and the argument count we emit equals its arity.

| Native | Arity | Signature (ret ← params) | Emitted by |
|---|---|---|---|
| `AbilityCommand` | 2 | `a ← s4` | `abilcmd` value |
| `EventUnit` | 0 | `U ← -` | `triggeringUnit` |
| `GameOver` | 4 | `- ← 44??` | `gameOver` |
| `GameSetLighting` | 2 | `- ← s3` | `setLighting` |
| `ObjectiveCreate` | 4 | `4 ← xx4?` | `objectiveCreate` |
| `ObjectiveLastCreated` | 0 | `4 ← -` | `lastCreatedObjective` |
| `ObjectiveSetState` | 2 | `- ← 44` | `objectiveSetState` |
| `OrderTargetingPoint` | 2 | `o ← ap` | `orderTargetingPoint` |
| `PlayerCreateEffectUnit` | 3 | `- ← 4sU` | `playerCreateEffectUnit` |
| `PlayerGroupAll` | 0 | `l ← -` | `allPlayers` |
| `PointFromId` | 1 | `p ← 4` | `point` value |
| `RegionFromId` | 1 | `r ← 4` | `region` value |
| `SoundLink` | 2 | `d ← s4` | `soundlink` value |
| `SoundPlayForPlayer` | 5 | `- ← d4l33` | `playSound` |
| `StringExternal` | 1 | `x ← s` | `text` value |
| `StringToText` | 1 | `x ← s` | empty `text` value |
| `TechTreeRestrictionsEnable` | 2 | `- ← 4?` | `techRestrictionsEnable` |
| `TechTreeUnitAllow` | 3 | `- ← 4s?` | `allowUnit` |
| `TechTreeUpgradeAllow` | 3 | `- ← 4s?` | `allowUpgrade` |
| `TimerCreate` | 0 | `t ← -` | `newTimer` |
| `TimerPause` | 2 | `- ← t?` | `timerPause` |
| `TimerStart` | 4 | `- ← t3?4` | `timerStart` |
| `TimerWindowCreate` | 4 | `4 ← tx??` | `timerWindowCreate` |
| `TimerWindowLastCreated` | 0 | `4 ← -` | `lastCreatedTimerWindow` |
| `TimerWindowShow` | 3 | `- ← 4l?` | `timerWindowShow` |
| `TransmissionSendForPlayerSelect` | 13 | null | `sendTransmission` |
| `TransmissionSource` | 0 | `y ← -` | `noTransmissionSource` |
| `TransmissionSourceFromModel` | 1 | `y ← s` | `modelTransmissionSource` |
| `TransmissionSourceFromUnit` | 4 | `y ← U??s` | `unitTransmissionSource` |
| `TransmissionSourceFromUnitType` | 2 | `y ← s?` | `unitTypeTransmissionSource` |
| `TriggerAddEventMapInit` | 1 | `- ← T` | `mapInit` |
| `TriggerAddEventTimer` | 2 | `- ← Tt` | `timerExpires` |
| `TriggerAddEventUnitDied` | 2 | `- ← Tv` | `unitDies` |
| `TriggerAddEventUnitRegion` | 4 | `- ← Tvr?` | `unitEntersRegion` |
| `TriggerCreate` | 1 | `T ← s` | every trigger's `_Init` |
| `TriggerDebugOutput` | 3 | `- ← 4x?` | `triggerDebugOutput` |
| `TriggerEnable` | 2 | `- ← T?` | `triggerEnable` |
| `TriggerExecute` | 3 | `- ← T??` | `triggerExecute` |
| `TriggerGetCurrent` | 0 | `T ← -` | `currentTrigger` |
| `UIDisplayMessage` | 3 | `- ← l4x` | `textMessage` |
| `UnitCreate` | 6 | `u ← 4s44p3` | `unitCreate` |
| `UnitFromId` | 1 | `U ← 4` | `unit` value |
| `UnitGetOwner` | 1 | `4 ← U` | `unitOwner` |
| `UnitGetPosition` | 1 | `p ← U` | `unitPosition` |
| `UnitGetPropertyFixed` | 3 | `3 ← U4?` | `unitPropertyFixed` |
| `UnitIssueOrder` | 3 | `? ← Uo4` | `unitIssueOrder` |
| `UnitLastCreated` | 0 | `U ← -` | `lastCreatedUnit` |
| `UnitRefFromUnit` | 1 | `v ← U` | unit params with `unitRef` |
| `UnitRefFromVariable` | 1 | `v ← s` | variable params with `unitRef` |
| `UnitSetPropertyFixed` | 3 | `- ← U43` | `setUnitPropertyFixed` |
| `Wait` | 2 | `- ← 34` | `wait` |

The three `TechTree*` rows were added on 2026-10-31 for a blueprint's `tech` and checked against the 96921 table by hand, not by the scan.

`UnitCreate` returns a unit group and `UnitIssueOrder` returns a bool; we use both as statements and ignore the result, as the Editor does. The two `TriggerAddEventUnit*` events take a `unitref` (`v`), which is why `ParamDef.unitRef` exists.

### Calls that aren't natives

| Call | What it is |
|---|---|
| `libNtve_gf_CinematicPortrait` | NativeLib library function (`cinematicPortrait`) |
| `libNtve_gf_UnitInRegion` | NativeLib library function (`unitInRegion`) |
| `libVCMI_gf_SendTransmissionCampaignPlaceHolder` | VoidCampaignMissionLib function; catalogued, not used by generated missions |
| A Campaign Mod's own transmission function (`lib<Prefix>_gf_SendTransmission…`) | Campaign library function; catalogued, not used for now |
| `libNtve_InitLib`, `libHots_InitLib`, `libVCMI_InitLib`, a Campaign library's `lib<Prefix>_InitLib` | Library init functions, called from `InitLibs` |
| `InitLibs`, `InitGlobals`, `InitTriggers`, `InitMap`, `gt_*_Func`, `gt_*_Init` | Functions the map script defines itself |

Preset values that aren't native constants: `libNtve_ge_CinematicPortraitPosition_CenterLeft` / `_CenterRight`, `libVCMI_ge_MissionTransmissionPortraitOptioins_HidePortraitAfter` (Blizzard's spelling), `libVCMI_ge_MissionTransmissionCueSoundOptions_DefaultCueSoundBehavior`. The `c_*` presets we emit (`c_gameOverVictory`, `c_objectiveStateCompleted`, `c_timeGame`, `c_unitPropLife`, `c_maxPlayers`, ...) are native constants, but the JSON can't confirm them.

## VM facts that matter for generated scripts

Source: `docs/galaxy-vm-interpreter.md` §§ 1, 2, 9, 10, 13, 14.1, 15.4, 15.6.

### Trigger functions

- The engine calls every trigger function with the signature `?(??)`: `bool f(bool testConds, bool runActions)`. Our `gt_<Name>_Func (bool testConds, bool runActions)` matches.
- The call validates the signature string before running. A mismatch returns `e_functionNotFound` and nothing runs. So the function named in `TriggerCreate("gt_X_Func")` must exist with exactly that signature.
- Bit 0 of the caller's status is "evaluate conditions", bit 1 is "run actions".

### Wait and yield

- `Wait` pauses the thread with `e_execPaused`. On the trigger path the frame and thread are kept and resumed later. That is how `Wait` works inside a trigger.
- Engine event handlers (the non-trigger path) run on a pool of 8 internal threads and are **not allowed to yield**. They return `e_noInternalThread` when the pool is exhausted. Our scripts don't define event handlers, only triggers.
- `TriggerExecute(t, checkConds, wait)` with `wait = true` runs the target on the caller's timeline; with `false` it doesn't block. (Behaviour of the native, not something the VM doc covers.)

### Size limits

| Limit | Value | Error |
|---|---|---|
| Compiled bytecode (all scripts loaded for the map) | 8 MB (`0x800000`) | `e_scriptTooLarge` |
| Global data addresses | below 16 MB (`0x1000000`): globals and interned constants share one segment | none named in the doc |
| VM stack | 4 MiB segment; call frames are checked | `e_stackOverflow` |
| Instruction budget per run | not given | `e_execTimeout` |

The code limit counts everything compiled for the map, including the included TriggerLibs, not only `MapScript.galaxy`. Our scripts are a few kilobytes, so none of this is close. A long loop with no `Wait` is the realistic way to hit `e_execTimeout`.

### Runtime error names

From `Galaxy__RegisterErrorStrings`. The names are what to match in logs; the numeric IDs are build data and only useful as identifiers.

| Name | Raised when |
|---|---|
| `e_divByZero` | Integer or fixed division / modulo by zero |
| `e_numericOverflow` | Division overflow |
| `e_stackOverflow` / `e_stackUnderflow` | Call frame push / pop out of range |
| `e_arrayIndexOverflow` / `e_arrayIndexUnderflow` | Array bounds check failed |
| `e_invalidAddr`, `e_invalidGlobalPtr`, `e_invalidStackPtr`, `e_invalidCodePtr` | Bad memory access |
| `e_referenceTableFull`, `e_referenceCountOverflow` | Too many live strings/handles |
| `e_nativeCodeError` | A native failed |
| `e_functionNotFound` | Host call with a signature that doesn't match (e.g. a trigger function that isn't `bool (bool, bool)`) |
| `e_execTimeout` | Instruction budget exhausted |
| `e_execPaused` | Normal yield (`Wait`), not an error |
| `e_scriptTooLarge` | Code over 8 MB |
| `e_unknownInstr` | Bad bytecode (shouldn't happen with compiled source) |
| `e_noInternalThread` | Event-handler thread pool exhausted |

The full table has about 180 entries including compiler front-end errors. The doc doesn't list the compiler messages.

### Compile on load

- `MapScript.galaxy` is plain Galaxy source. It is compiled every time the map loads; nothing compiled is stored in the map (`docs/galaxy-vm-interpreter.md` §13.1, §15.8).
- Order: compile the map script, compile each TriggerLib, then run the top-level `InitMap` function.
- A compile error therefore shows up as a failed or empty map load, not as a runtime error. [map-package-findings.md](./map-package-findings.md#logs-and-testing) lists the log patterns to look for (`Script compile error:`, `Script load failed:`, `Trigger Error in ... Near line`); those come from `erivgout/sc2-map-editor-mcp`, not from this doc.
- Function and global tables are rebuilt on each map load and cleared on unload.

## The native-call check

Built for #170 in `packages/core/src/triggers/native-calls.ts`. Every compile that writes triggers runs it on the `MapScript.galaxy` it has just written, Kept parts included, and `check` runs it on each Mission's map script.

The two don't cover the same scripts:

- A compile checks the map script only when it writes triggers. A package whose map script the compile leaves as it is (all Kept) gets no warnings from the compile.
- A dry run (`dryRun`, as sync's preview uses) writes nothing, so the check doesn't run. Nothing shows a dry run's warnings anyway.
- `check` reads whatever `MapScript.galaxy` the package has, Kept or Compiled. Run it after hand edits in the Editor.

Its findings are warnings, worded the way the compile's other warnings are, with the line and the trigger, custom script or function the call is in:

```
MapScript.galaxy line 214 (the trigger Landfall): UnitCreate is given 5 arguments but takes 6, so the game won't compile the map script and the map won't load: give it 6
```

`check` gives the same finding against the map script's file, at `line 214`.

### What it checks

1. **Argument counts.** Each call to a known native or library function is given a number of arguments the function takes.
2. **Names.** A call to a name that neither the game, a library in reach nor the script defines is reported once, at its first call, with how many calls there are and the names it may be meant for (`ActorScopeFromUnit`, for `ActorFromUnit`).

It reads the script as tokens, not as Galaxy. `//` comments and strings are skipped, and arguments are counted by the commas at the call's own depth. A name after a type (`bool gt_X_Func (`, `native int F (`) is a definition or declaration, not a call. So is a variable declared `funcref<…> name`, which is called as a function.

`/* */` block comments are skipped as well, and an unclosed one runs to the end of the file. Nothing in this repo settles whether Galaxy has block comments: no Editor save, fixture or Galaxy source here uses one. Skipping them means a call in commented-out code is never reported. The cost is that a wrong call inside a stray `/*` goes unreported too. The scan takes time in proportion to the script's length. The trigger a call is in comes from the `// Trigger: <name>` header the Editor and the compile both write above a trigger's functions.

### Where the counts come from

The prototypes are two files core ships, both of build B97364: `packages/core/data/galaxy-functions.json`, every native and every function of the game's own scripts, and `packages/core/data/trigger-libraries.json`, the Editor's definitions; together with the libraries in reach of the map (a Campaign Mod's, as the compile already reads them). The binding JSON above isn't copied in.

| Source | Galaxy name | Arguments |
|---|---|---|
| Any native, and any function the core and Swarm mods' scripts define (`galaxy-functions.json`) | its name | counted from its declaration |
| A library function flagged `native` | its identifier | its parameters |
| An event | its identifier | its parameters, plus the trigger it binds to, which comes first (`TriggerAddEventMapInit(gt_X)`) |
| Any other library function with no template | `lib<library>_gf_<identifier>` (`libraryFunctionName`) | its parameters |
| A native that a game template calls (`UnitGroupUnitFromEnd` in Pick Each Unit, `TriggerQueueEnter` in Action Queue, `PlayerGroupNextPlayer`) | its name | counted from the template, with its macros filled in |
| A native a value is written as, which no FunctionDef holds (`VALUE_NATIVES`) | `UnitFromId`, `PointFromId`, `RegionFromId`, `CameraInfoFromId`, `UnitRefFromUnit`, `UnitRefFromVariable`, `UnitFilter` | 1 each; `UnitFilter` 4 |

`galaxy-functions.json` holds 2,875 natives, against the binding JSON's 2,874 and the 2,527 the Editor's function list shows. `scripts/build-galaxy-functions.mjs` reads them from the mirror's `TriggerLibs`:

- `natives.galaxy` declares 2,200. `AI.galaxy` (402) and `Tactical/TacticalAI.galaxy` (38) declare more.
- `natives_missing.galaxy` lists 236 that no game file declares. The mirror's keepers write it. The game still knows them: Blizzard's own maps call some, such as `CutsceneFade`.

No native Blizzard's own scripts in the mirror call is missing from it, and its 115 map scripts call no function the check doesn't know. So a name it doesn't know is taken not to exist.

Where two counts are known, either one passes. Two natives have two FunctionDefs with different counts: `PowerLevel` (2 or 3) and `PowerIsProvidedBy` (4 or 5). Ntve's two For Each Bit templates call `BitMaskCountOnBits` with 1 argument, while its FunctionDef has 2. Both counts pass, because the template is what the Editor writes. Only the game can tell which one is right.

Every call the compile's template engine writes for a function in the data passes the check (`tests/mods/game-library-calls.test.ts`). The one exception is Declare Next Town: its template in the data is `AIDeclareTown(` and nothing more, so the engine writes an unclosed call for it. The Editor fixtures in `tests/fixtures/editor-triggers/` have no wrong counts either (`tests/triggers/native-calls.test.ts`), and the reference Missions' golden has no findings.

A call into a library in reach that is refused is reported once per library, at its first call, with why. The Campaign Mod's library is refused for a map whose Blueprint doesn't load the mod, the same scope the compile, `check` and `search_trigger_functions` read (`missionLibraries`), and a Workspace mod's library is refused when its package can't be read or another mod's library has its id.

### A test map's build

`build_test_map` runs the check on the test's own code: its script, the Debug Menu and the Clip Run. There a wrong count or a name that doesn't exist refuses the build, and nothing is written (#291). The game would otherwise load the map with none of its script, and `ScriptError.txt` can stay empty.

The test can call what the map script defines. The scripts the map script includes are read as well: from the map package, and from the packages of the Workspace mods its DocumentInfo depends on. A name that an included script which can't be found might define is a warning, not a refusal. So is a mod library function that is neither in the mod's interface nor in its script.

### What it leaves alone

- A function the script defines, and every library's `lib<X>_InitLib`.
- A call into a library out of reach of the map, or one that isn't in the data. VCMI is one of these, so `libVCMI_gf_*` isn't checked.
- A mod library function that its interface doesn't list. The mod's custom script may define it. One whose definition couldn't be read (`unreadable`) isn't counted either.
- Every unknown name, when the map script includes a file that is neither in `TriggerLibs/` nor a library in reach (`Lib<id>`). The check doesn't read that file, so it could define any name.
- Operators, and functions written from their template, which aren't calls by their own name.
- A call with no closing parenthesis.

### False alarms and gaps

- **Natives added after B97364** are reported as names that don't exist, and one whose count has changed since then would be reported wrongly. Run `scripts/build-galaxy-functions.mjs` on a newer pin of the mirror. Until then, a script that declares the native itself (`native void NewNative (int a);`) passes the check.
- **A mod's custom script** can define any name. A compile and `check` don't read it, so for a map that loads a mod the message says what the name could be.
- **Argument types aren't checked**, and neither are `c_*` constants, `libNtve_ge_*` presets, the 17 natives with null signatures in the binding JSON, or syntax. Galaxy isn't compiled here. A map that passes can still fail to load.
- **What the check doesn't cover yet:** trigger wiring (`TriggerCreate("gt_X_Func")` naming a `bool (bool, bool)` function), the `include` and `_InitLib` a `lib<X>_*` call needs, ids passed to `UnitFromId` / `PointFromId` / `RegionFromId` that point into `Objects` / `Regions`, `StringExternal` keys missing from GameStrings, and script size against the 8 MB limit. Each would work over the same token scan.
- **A mod's own Galaxy** (`Lib<id>.galaxy`, UI Components') isn't checked. Only Missions' map scripts are.
- Runtime behaviour, such as infinite loops (`e_execTimeout`), division by zero and wrong game logic, can only be seen in the game.

### Still to do

1. Read the parameter types and the `c_*` constants from the mirror's `TriggerLibs` too, so argument types and constants could be checked.
2. When we add a test harness (`TriggerDebugSetTypeFile` + `TriggerDebugOutput`, both in the table), have the Test Document flow scrape `GameLogs` for the `e_*` names above and for the compile-error patterns in [map-package-findings.md](./map-package-findings.md#logs-and-testing).
3. Keep any looping triggers on a `Wait`. The budget behind `e_execTimeout` isn't documented.
