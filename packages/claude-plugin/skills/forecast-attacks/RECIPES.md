# Forecast attack recipes

The entries below are in `compile_mod` entry form (`catalog`, `class`, `id`, `parent`, `fields`), shortened to their fields. `<Unit>` and `<Attack>` stand for the unit and attack names. The numbers are tuned defaults that played well: a 1.75 s windup, a 1.5 s quiet, two melee slots 0.8 s apart, and recovery of 0.5–2 s (melee) or 1–3 s (ranged).

The filter string every search and ability uses, written `<EnemyGround>` below:

```
Ground,Visible;Self,Player,Ally,Neutral,Structure,Missile,Stasis,Dead,Hidden,Invulnerable
```

Strike searches drop `Visible` and `Stasis` from it, so a target that just stepped into fog is still hit.

## Shared

One set per Mod. The ranged slot is one buff; melee slots are in [Melee slots](#melee-slots).

| Entry | Class | Fields |
|---|---|---|
| `ForecastIncomingRanged` | `CBehaviorBuff` | Hidden, `MaxStackCount` 1, `Duration` = windup + quiet (3.25) |
| `ForecastSlotFreeRanged` | `CValidatorUnitCompareBehaviorCount` | `Behavior` the buff above, `Compare` LT, `Value` 1 |
| `ForecastIncomingRangedApply` | `CEffectApplyBehavior` | on the target |
| `ForecastWinding` | `CBehaviorBuff` | Hidden, `Duration` windup + 0.5 (a backstop; the release removes it). `ModifyFlags` SuppressMoving, SuppressTurning, DisableAbils; `StateFlags` SuppressAttack |
| `ForecastStrikeApply` | `CEffectApplyBehavior` | `WhichUnit` Caster |
| `ForecastWindingApply` / `ForecastWindingRemove` | `CEffectApplyBehavior` / `CEffectRemoveBehavior` | `WhichUnit` Caster |
| `ForecastCasterNotWinding` / `ForecastCasterIsWinding` | `CValidatorUnitCompareBehaviorCount` | `WhichUnit` Caster, `Behavior` ForecastWinding, Eq 0 / GE 1 |
| `ForecastStrike` | `CBehaviorBuff` | Hidden, 0.35 s: the strike animation hangs off it |
| `ForecastStagger` | `CBehaviorBuff` | Negative, 1.25 s, `Stun`, SuppressAttack, SuppressMoving, SuppressTurning, DisableAbils |
| `ForecastStaggerCaster` | `CEffectApplyBehavior` | `WhichUnit` Caster |
| `ForecastCasterNotStaggered` | `CValidatorUnitCompareBehaviorCount` | Caster, ForecastStagger, Eq 0 |
| `ForecastTargetIsDodging` | `CValidatorUnitCompareBehaviorCount` | the Workspace's dodge behaviour, GE 1 |

### Melee slots

The knobs are **N** (`ForecastSlotUnfilledMelee`'s `Value`), the **gap** (`ForecastGapMelee`'s `Duration`) and the **quiet** (`ForecastQuietMelee`'s `Duration`). The gap and the quiet are nowhere else; N also sets the places in [Taking turns](#taking-turns).

| Entry | Class | Fields |
|---|---|---|
| `ForecastIncomingMelee` | `CBehaviorBuff` | Hidden, `MaxStackCount` 8, `MaxStackCountPerCaster` 1, `Duration` 8 (a backstop, longer than any windup; the hold removes it) |
| `ForecastGapMelee` | `CBehaviorBuff` | Hidden, `MaxStackCount` 1, `Duration` 0.8 |
| `ForecastQuietMelee` | `CBehaviorBuff` | Hidden, `MaxStackCount` 1, `Duration` 1.5 |
| `ForecastSlotUnfilledMelee` | `CValidatorUnitCompareBehaviorCount` | ForecastIncomingMelee, LT, N (2) |
| `ForecastNoGapMelee` / `ForecastNoQuietMelee` | `CValidatorUnitCompareBehaviorCount` | ForecastGapMelee / ForecastQuietMelee, Eq 0 |
| `ForecastSlotFreeMelee` | `CValidatorCombine` | And: ForecastSlotUnfilledMelee, ForecastNoQuietMelee |
| `ForecastMayCommitMelee` | `CValidatorCombine` | And: ForecastSlotFreeMelee, ForecastNoGapMelee, ForecastCasterNotLeaving. **May commit**: the autocast's and the commit set's check |
| `ForecastSlotTakenMelee` | `CValidatorCombine` | And, `Negate` 1: ForecastSlotFreeMelee. Validates ForecastBackedOffMeleeApply |
| `ForecastIncomingMeleeApply`, `ForecastGapMeleeApply` | `CEffectApplyBehavior` | on the target |
| `ForecastCasterStruck` | `CValidatorUnitCompareBehaviorCount` | Caster, ForecastStrike, GE 1 |
| `ForecastCancelled` | `CBehaviorBuff` | Hidden, `Duration` windup + 0.5: the attacker lost its windup, so its strike must not land |
| `ForecastCancelledApply` / `ForecastCancelledRemove` | `CEffectApplyBehavior` / `CEffectRemoveBehavior` | `WhichUnit` Caster |
| `ForecastCasterNotCancelled` | `CValidatorUnitCompareBehaviorCount` | Caster, ForecastCancelled, Eq 0 |
| `ForecastHoldGoes` | `CValidatorCombine` | And: CasterNotDead, ForecastCasterIsWinding, ForecastCasterNotStaggered |
| `ForecastQuietApply` | `CEffectApplyBehavior` | ForecastQuietMelee, `WhichUnit` the hold's target |
| `ForecastHoldQuiet` | `CEffectSet` | ForecastQuietApply, ForecastSlotRelease, then ForecastStruckMeleeApply |
| `ForecastHoldLost` | `CEffectSet` | ForecastSlotRelease, ForecastCancelledApply |
| `ForecastHoldEnd` | `CEffectSwitch` | case ForecastCasterStruck → ForecastHoldQuiet; default ForecastHoldLost |

"The hold's target" is `{"Value": "Target", "Effect": "ForecastHoldMelee"}`.

```json
{ "class": "CEffectCreatePersistent", "id": "ForecastHoldMelee", "fields": {
  "WhichLocation": {"Value": "TargetUnit"}, "PeriodCount": 80, "PeriodicPeriodArray": 0.1,
  "PeriodicValidator": "ForecastHoldGoes", "FinalEffect": "ForecastHoldEnd" } },
{ "class": "CEffectRemoveBehavior", "id": "ForecastSlotRelease", "fields": {
  "WhichUnit": {"Value": "Target", "Effect": "ForecastHoldMelee"},
  "BehaviorLink": "ForecastIncomingMelee", "RequireCasterUnit": {"Value": "Caster"} } }
```

- **The hold** ends within 0.1 s of the windup ending, so the quiet starts up to 0.1 s after the strike. While another slot is free, a commit can slip into that moment. A strike that ran (hit, miss or dodged) starts the quiet. A death or a stagger mid-windup frees the slot with no quiet, so the next attacker can commit once the gap is over.
- **Any windup length works**, since the hold follows `ForecastWinding` and the quiet starts at the strike: a shorter windup doesn't get a longer quiet. `PeriodCount` × 0.1 s must be longer than the longest windup.
- **Another stun** than `ForecastStagger` doesn't cancel a windup. To make one, add its check to both `ForecastHoldGoes` and the strike set.

### Taking turns

What decides who steps in, who waits and who makes room. The entries are shared, so every melee unit type queues together. Written for N = 2; the last bullet says what another N changes.

Buffs, all hidden. Those on the target have `MaxStackCount` 8 and `MaxStackCountPerCaster` 1, so each counts attackers; those on the attacker have `MaxStackCount` 1. Each has an apply effect named `<buff>Apply`, with `WhichUnit` Caster for a buff on the attacker, and the two marked † a `<buff>Remove`.

| Buff | On | `Duration` | Means |
|---|---|---|---|
| `ForecastEnteringMelee` | target | 0.6 | this attacker has claimed a place; renewed each driver tick while it steps in |
| `ForecastEnteringSelfMelee` † | attacker | 0.6 | the same claim, for its own checks |
| `ForecastWaitingMelee` | target | 0.6 | this attacker waits on the ring for a place |
| `ForecastMadeRoomMelee` | target | 3 | this attacker gave up its place a moment ago |
| `ForecastEngagedMelee` † | attacker | 6 | it stepped in, and hasn't gone back to the ring |
| `ForecastStruckMelee` † | attacker | 4 | it has struck since it stepped in. `ForecastHoldQuiet` applies it |
| `ForecastLeavingMelee` | attacker | 3 | it is making room: it neither commits nor claims a place |
| `ForecastBackedOffMelee` | attacker | 1 | it backed out a moment ago: it neither claims nor waits. Its apply effect is validated by `ForecastSlotTakenMelee`; `ForecastWaitingMeleeApply` by `ForecastCasterNotBackedOff` |

The checks on one buff are `CValidatorUnitCompareBehaviorCount`: `ForecastCasterEntering` and `ForecastCasterEngaged` (Caster, GT 0); `ForecastCasterNotLeaving`, `ForecastCasterNotBackedOff` and `ForecastCasterNotStruckMelee` (Caster, Eq 0); `ForecastEnteringUnder1Melee` / `2` and `ForecastMadeRoomUnder1Melee` / `2` (LT 1 / 2); `ForecastWaiting1Melee` / `2` (GE 1 / 2); and `ForecastMeleeSlotsUnder1` (ForecastIncomingMelee, LT 1). The rest:

| Entry | Class | Fields |
|---|---|---|
| `ForecastRoomMelee` | `CValidatorLocationEnumArea` | **The room check**: fewer than N of the attacker's gang near the target. `WhichLocation` TargetUnit, `AreaArray` `Radius` 2.75, `SearchFilters` `Ground,Player;Self,Ally,Neutral,Enemy,Structure,Missile,Dead,Hidden`, LT, `Count` N |
| `ForecastCasterInsideMelee` | `CValidatorLocationCompareRange` | CasterUnit to TargetUnit, LT 2: already inside the ring, so a crowd pinned against a wall still attacks |
| `ForecastRoomOrInsideMelee` | `CValidatorCombine` | Or: ForecastRoomMelee, ForecastCasterInsideMelee |
| `ForecastFirstPlaceMelee` | `CValidatorCombine` | And: ForecastEnteringUnder1Melee, ForecastSlotUnfilledMelee |
| `ForecastSecondPlaceMelee` | `CValidatorCombine` | And: ForecastEnteringUnder2Melee, ForecastMeleeSlotsUnder1 |
| `ForecastPlaceFreeMelee` | `CValidatorCombine` | Or: the two places |
| `ForecastMayClaimMelee` | `CValidatorCombine` | And: ForecastCasterNotBackedOff, ForecastCasterNotLeaving, ForecastPlaceFreeMelee, ForecastRoomOrInsideMelee |
| `ForecastMayEnterMelee` | `CValidatorCombine` | Or: ForecastCasterEntering, ForecastMayClaimMelee |
| `ForecastMayApproachMelee` | `CValidatorCombine` | And: ForecastSlotFreeMelee, ForecastMayEnterMelee. **May approach**: the driver's check |
| `ForecastFirstLeavesMelee` / `ForecastSecondLeavesMelee` | `CValidatorCombine` | And: ForecastWaiting1Melee, ForecastMadeRoomUnder1Melee / the same with 2 |
| `ForecastRoomNotWantedMelee` | `CValidatorCombine` | `Negate` 1 on an Or of the two above (its own entry, `ForecastRoomWantedMelee`): nobody waits whose place hasn't been made already |
| `ForecastPlaceKeptMelee` | `CValidatorCombine` | Or: ForecastRoomNotWantedMelee, ForecastCasterNotStruckMelee |
| `ForecastMayStayMelee` | `CValidatorCombine` | And: ForecastCasterEngaged, ForecastCasterNotLeaving, ForecastPlaceKeptMelee |

- **Claims are seen at once.** Effects in one game tick run one after another, so the second unit to ask already sees the first one's claim, and only as many step in as there are places.
- **Another N:** place k of N is free while fewer than k are entering and fewer than N − k + 1 slots are taken, and the k-th attacker leaves while at least k wait and fewer than k have made room. Write one place check and one leaves check per k, from 1 to N, and set the room check's `Count` to N. For N = 1, keep only the first of each.

## Forecast

The chain for one attack. The pieces before the strike are the same for every shape.

```json
{ "class": "CAbilEffectTarget", "id": "<Unit><Attack>", "fields": {
  "Alignment": "Negative", "TargetFilters": "<EnemyGround>", "Range": 1.5, "Arc": 15,
  "AutoCastRange": 1.5, "AutoCastFilters": "<EnemyGround>",
  "AutoCastValidatorArray": ["ForecastMayCommitMelee", "<Unit>Recovered"],
  "Flags": [{"index": "AutoCast", "value": 1}, {"index": "AutoCastOn", "value": 1}, {"index": "RequireTargetVision", "value": 0}],
  "Effect": {"index": 0, "value": "<Unit><Attack>Commit"},
  "Cost": {"Cooldown": {"TimeUse": 1}},
  "CmdButtonArray": {"index": "Execute", "DefaultButtonFace": "Attack"} } }
```

- **Facing:** `Arc` 15 makes the unit turn to face the target before it commits.
- **Ranged:** use `ForecastSlotFreeRanged` in place of `ForecastMayCommitMelee`.
- **No PrepTime:** the windup persistent does the waiting, so an ordered cast never stalls on range.

| Entry | Class | Fields |
|---|---|---|
| `<Unit><Attack>Commit` | `CEffectSet` | Melee: `ValidatorArray` ForecastMayCommitMelee (and any distance check); `EffectArray` ForecastIncomingMeleeApply, ForecastGapMeleeApply, ForecastWindingApply, aim apply, the CP, ForecastHoldMelee last. Ranged: ForecastSlotFreeRanged and ForecastIncomingRangedApply, with no gap or hold |
| `<Unit><Attack>CP` | `CEffectCreatePersistent` | `WhichLocation` TargetUnit, `ExpireDelay` 1.75, `ExpireEffect` the release |
| `<Unit><Attack>Release` | `CEffectSet` | ForecastWindingRemove, `<Unit>RecoverApply`, the strike; melee adds ForecastCancelledRemove last |
| `<Unit><Attack>Strike` | `CEffectSet` | `ValidatorArray` CasterNotDead, ForecastCasterNotStaggered, and for melee ForecastCasterNotCancelled; `EffectArray` ForecastStrikeApply (the hold reads it) plus the shape |
| `<Unit><Attack>Hit` | `CEffectSwitch` | case ForecastTargetIsDodging → ForecastStaggerCaster; default the damage |
| `<Unit>Recover` | `CBehaviorBuff` | Hidden, `Duration` 0.5, `DurationRandomMax` 2 |
| `<Unit>Recovered` | `CValidatorUnitCompareBehaviorCount` | Caster, `<Unit>Recover`, Eq 0 |

### Distance split

A unit with a close and a far attack keeps them apart on the far attack's commit:

```json
{ "class": "CValidatorLocationCompareRange", "id": "<Unit>BeyondClose", "fields": {
  "WhichLocation": {"Value": "CasterUnit"}, "Compare": "GE", "Range": 2,
  "Value": {"Value": "TargetUnitOrPoint"} } }
```

### Arc

```json
{ "class": "CEffectEnumArea", "id": "<Unit><Attack>Search", "fields": {
  "ImpactLocation": {"Value": "CasterUnit"},
  "SearchFilters": "Ground;Self,Player,Ally,Neutral,Structure,Missile,Dead,Hidden,Invulnerable",
  "AreaArray": {"Arc": 90, "Radius": 2, "Effect": "<Unit><Attack>Hit"},
  "SearchFlags": {"index": "OffsetByUnitRadius", "value": 1} } }
```

The arc faces the effect's target point, which is the CP's spot.

### Leap with the strike

A melee lunge that carries the unit forward:

- **Offset:** a one-shot persistent at `CasterUnit` with `PeriodicOffsetArray` `"0,-2.4,0"`. Offsets are relative to the caster's facing, negative y forward.
- **Launch:** a `CEffectLaunchMissile` with `LaunchLocation` CasterUnit, `ImpactLocation` TargetPoint, `Flags` 2D and Placement, `PlacementRange` 1.5, and a charge mover (`HotSRaptorChargeMissile`).

### Lane of projectiles

A line the target steps out of. This is the Adept glaive pattern.

- **Launch persistent:** `CEffectCreatePersistent` at `CasterUnit`, `PeriodCount` 3, `PeriodicPeriodArray` 0.08. `PeriodicOffsetArray` is `"-0.3,-L,0"`, `"0,-L,0"`, `"0.3,-L,0"`, where L is the range plus half a cell.
- **Missile:** `CEffectLaunchMissile` at `CasterUnit` → TargetPoint, with `AmmoUnit` a stock weapon missile unit (`NeedleSpinesWeapon`), `Movers` a guidance `CMoverMissile` (`MaxSpeed` 14, `Acceleration` 1600), and `PeriodicEffect` the search.
- **Search:** `CEffectEnumArea` at `ImpactLocation SourceUnit` with `RectangleWidth` 1.25 and `RectangleHeight` 0.6. The source is the missile, so the rectangle travels with it.
- **Hit once:** the search's effect is a set validated by a 0.75 s hidden hit-mark buff being absent. It applies the mark, then the hit.

### Lobbed circle

- **Missile:** `CEffectLaunchMissile` at `CasterUnit` → TargetPoint, `AmmoUnit` a stock lob (`AcidSalivaWeapon`), with a `CMoverMissile` whose `MotionPhases` has `Driver` Ballistic, `Gravity` 40 and `FlightTime` 0.5. A fixed flight time lands every lob on the same beat, whatever the distance.
- **Hit:** its `ImpactEffect` is a circle `CEffectEnumArea` (radius 1.5, `ExtendByUnitRadius`).
- **Timing:** make the CP last the windup minus the flight time (1.25 s), and launch the lob on its expiry, so the shot lands at 1.75 s. The marker's bracket closes on the hit's search, so it stays until the shot lands.
- **A shot that never leaves:** if the attacker dies or is staggered in the windup, no search ever runs and the marker would lie there until its backstop timer. So the CP checks the attacker as it runs, and the marker closes when the CP stops unless a shot has left:

```json
{ "class": "CEffectCreatePersistent", "id": "<Unit><Attack>CP", "fields": {
  "WhichLocation": {"Value": "TargetUnit"}, "PeriodCount": 12, "PeriodicPeriodArray": 0.1, "ExpireDelay": 0.05,
  "PeriodicValidator": "CasterNotDead", "ExpireEffect": "<Unit><Attack>Release" } }
```

  12 × 0.1 + 0.05 is the 1.25 s. Add these to the marker's `On`:

  | Terms | Send |
  |---|---|
  | `Effect.<Unit><Attack>CP.Stop` | `TimerSet 0.150000 Lost` |
  | `Effect.<Unit><Attack>LM.Start` | `TimerSet 0.050000 Flying` |
  | `TimerExpired; TimerName Flying` | `TimerKill Lost` |
  | `TimerExpired; TimerName Lost` | `AnimBracketStop BSD` |

  The second timer makes the order of the CP's stop and the launch not matter. A death closes the marker within about a quarter of a second, a stagger just after the windup ends.

## Markers

Each marker is created on `Effect.<Unit><Attack>CP.Start` and destroyed on `.Stop` or `ActorOrphan`. A melee marker is also destroyed on `Behavior.ForecastCancelled.On`. Set `FogVisibility` Visible and `SuppressSaveLoad`.

| Shape | Actor | Key fields |
|---|---|---|
| Arc | `CActorArc` | `Model` `ZergAOEConeRed`, `Angle` = the search's arc, `Radius` = the search radius + 0.375, `Aliases` `_Scalable`, `Host` `_Selectable`, `HostSiteOps` SOpShadow. Event terms carry `; At Caster` |
| Lane | `CActorQuad` with parent `ZergGuideVisualQuad` | `LaunchActor` / `CenterActor` / `ImpactActor` the `ZergGuideVisualQuadRed*` segments, `Quad` `-0.5,-1,0.5,0`, `Width` = the rectangle width, `Height` = L, `Host` `_Selectable` |
| Circle | `CActorModel` | `HostSiteOps` SOpTargetPoint SOpShadow with HoldPosition and HoldRotation. On creation `AnimBracketStart BSD Birth Stand Death`; `AnimBracketStop BSD` on `Effect.<search>.Start`, when a lobbed shot is lost (§ Lobbed circle), and on `ActorOrphan`; `Destroy` on `AnimBracketState.*.AfterClosing; AnimName BSD`; a 5 s timer as a backstop |

- **Circle marker, stock options:** `Ravager_Artillery_Marker_Long` (native radius 0.5) and the Void campaign's `Aiur_VoidTendril_VoidZone_Missile_Cursor_Effect`. Scale each to the hit radius in its `CModel`.
- **A different marker per attack:** markers of different attacks must look different, not only differ in size. Use a different actor or model per attack (an arc, a lane, a circle; two circle models), and where two attacks need the same shape, set them apart by model or colour.
- **Recolouring:** a marker in another colour needs a recoloured copy of the model and its textures. sc2-adjutant has no Blueprint step for this yet.

## Show

- **Launch point, missile and impact:** use a `CActorAction` with parent `GenericAttack` and attributes `effectLaunch` (the launch effect) and `effectImpact` (the hit). Copy `Missile`, `LaunchAssets`, `LaunchAttachQuery` and `ImpactMap` from the stock unit's attack action, for example `HydraliskAttack` or `RoachAttack`.
- **Splash at a point:** a `CActorModel` with parent `ModelAnimationStyleOneShot`, created on `Effect.<search>.Start` with `HostSiteOps` SOpTargetPoint. Use a stock impact model, scaled to the hit radius in its `CModel`.
- **Melee sounds:** a `CActorSound` created on `Effect.<search>.Start; At Caster` plays the swing. Another, created on `Effect.<damage>.Start; At Target`, plays the hit.

## Driver

A permanent hidden `CBehaviorBuff` with `Period` 0.25, whose `PeriodicEffect` moves the unit. Every top-level driver effect is validated by `ForecastCasterNotWinding`.

**Melee:**
- **Seek:** a `CEffectEnumArea` at CasterUnit, radius 10, `MaxCount` 1, `TargetSorts` TSDistance, for the nearest enemy. Its effect is a switch: `ForecastMayApproachMelee` → step in; default hold. A gap passes it, so a unit closes in during one; the commit has its own check.
- **Step in:** a set of ForecastStruckMeleeRemove, removing `<Unit>Slow` and `<Unit>Heading`, a `move` on TargetUnit, ForecastEnteringMeleeApply, ForecastEnteringSelfMeleeApply and ForecastEngagedMeleeApply, in that order. The order is validated by the unit not entering yet, or standing.
- **Hold:** a switch, first case that passes:

| Case | Does |
|---|---|
| `<Unit>TooClose` and `ForecastMayStayMelee` | **Stay** beside the target: `stop` if walking, then face it |
| `<Unit>TooClose`, `ForecastCasterEngaged` and `ForecastCasterNotLeaving` | **Make room**: ForecastMadeRoomMeleeApply, ForecastLeavingMeleeApply, then back out |
| `<Unit>TooClose` | **Back out**: ForecastBackedOffMeleeApply, then to the ring |
| `ForecastCasterEntering` | to the ring: it was on its way in when the way closed |
| `<Unit>TooFar` | to the ring: the target walked away |
| default | **Wait**: ForecastWaitingMeleeApply, face, spread, shuffle |

- **The ring** is 3.5 cells from the target, on the side the unit is on already, so waiting units hold where they came from and don't run round the target. A spot on it is a persistent at TargetUnit with `OffsetVectorStartLocation` TargetUnit, `OffsetVectorEndLocation` CasterUnit and `InitialOffset` `"0,-3.5,0"`, whose `InitialEffect` issues `move` on TargetPoint.
- **`<Unit>TooClose` and `<Unit>TooFar`** are `CValidatorLocationCompareRange`, CasterUnit to TargetUnit: LT 2 and GT 3.5. They measure between the units' edges, so for units of radius 0.4 and 0.55 they mean 3 and 4.5 cells between centres, either side of the ring. Bigger units need smaller numbers.
- **To the ring:** a set that removes ForecastEnteringSelfMelee, ForecastEngagedMelee and `<Unit>Slow`, starts the shuffle's wait, then tries the spot straight back, one to the left (`"-1.5,-3.2,0"`), one to the right, and last the first one whoever stands there. Each try gives its order only while `<Unit>Heading` is absent, and applies it (hidden, 1 s; removed first when the unit is standing), so the unit gets one order and not four a second. The first three also need the spot clear.
- **Clear spot:** a `CValidatorLocationEnumArea` at TargetPoint, radius 1, the room check's filter, LT 1.
- **Face:** a unit with no weapon keeps the facing it walked with. A `CEffectModifyUnit` with `ImpactUnit` Caster, `FacingLocation` TargetUnit and `FacingType` LookAt turns it, validated by the unit standing.
- **Spread:** while standing with one of its own within 0.85 (the room check's filter, at CasterUnit, GE 1), sidestep to `"-1.25,-3.3,0"` or `"1.25,-3.3,0"`. The radius is smaller than the clear spot's, so one step settles it.
- **Shuffle:** when the hidden `<Unit>ShuffleWait` (2 s, `DurationRandomMax` 4) is absent, renew it and sidestep to one of `"-0.75,-3.4,0"` and `"0.75,-3.6,0"` at random.
- **Sidestep:** the move order, then `<Unit>Slow` (1.2 s, `MoveSpeedMultiplier` 0.5), validated by `<Unit>Slow` being absent and the spot being clear.
- **Standing** is a `Negate` 1 combine of a `CValidatorUnitOrderQueue` (`AbilLink` move, `Find` 1).

**Back off (ranged):** the first case of the driver's switch. While an enemy is within 2 cells (`CValidatorLocationEnumArea`, GE 1), seek it and order a move to a persistent at TargetUnit with `OffsetVectorStartLocation` TargetUnit, `OffsetVectorEndLocation` CasterUnit and `InitialOffset` `"0,-4,0"`, a point 4 cells from the enemy on the caster's side of it. A unit winding up keeps its place, since its driver is held.

**Ranged (the ranged rule):**
- **Hold or seek:** a switch. While an enemy is within range (`CValidatorLocationEnumArea`, radius = range, GE 1), hold: a `CEffectSet` whose only effect issues `stop`, and that effect is validated by a `CValidatorUnitOrderQueue` (`AbilLink` move, `Find` 1), so only a walking unit is stopped. Point the switch at the set, never at the `stop` effect itself: a switch whose picked case fails its own validators runs its default instead, so a unit already standing would be sent to seek. Otherwise seek the nearest enemy within about range × 2.
- **Approach:** a persistent at TargetUnit with `OffsetVectorStartLocation` TargetUnit, `OffsetVectorEndLocation` CasterUnit and `InitialOffset` `"0,-(range-1),0"`. That places a point range − 1 cells from the target toward the caster. Its `InitialEffect` issues `move` on TargetPoint. Raise the unit's range by a cell or two over stock, since holding back makes it miss more.

## Unit

- **Unit:** a `CUnit` with `parent` the stock unit. Remove its weapons (`{"index": N, "removed": 1}` in `WeaponArray`) unless the author keeps the default attack. Add the abilities and the driver to `AbilArray` and `BehaviorArray`.
- **Actor:** a `CActorUnit` with parent `GenericUnitStandard`, the stock actor's `Model`, `Macros` and birth and land events copied, plus the windup and strike animations:

```json
{"Terms": "Behavior.<Unit><Attack>Aim.On", "Send": "AnimPlay Windup Attack PlayForever 0.150000"},
{"Terms": "Behavior.<Unit><Attack>Aim.Off", "Send": "AnimClear Windup"},
{"Terms": "Behavior.<Unit><Attack>Strike.On", "Send": "AnimPlay Strike Attack NonLooping"}
```

- **Slow-motion windup:** `AnimSetTimeScale Windup <scale>` stretches a short clip (a leap's start) across the windup. A per-attack aim buff picks the clip when a unit has two attacks.
