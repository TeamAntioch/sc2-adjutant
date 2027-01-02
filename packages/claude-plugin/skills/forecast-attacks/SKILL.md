---
name: forecast-attacks
description: Forecast attacks for SC2 units, built in Mod data. A forecast attack shows a marker (arc, lane, circle) for a windup the target can walk out of, then strikes only what is still inside. Use when giving any unit a telegraphed, dodgeable attack, when replacing or keeping a unit's auto-hit weapon, when ranged enemies should hold at range or melee enemies should take turns or overlap in staggered waves, or when a forecast attack doesn't fire, hit, face or show its marker.
---

Give a unit a **forecast** attack in a Mod's entries: the unit commits, a **marker** shows where the strike will land, the unit **winds up**, then the strike hits whatever is still inside the shape. The target dodges by walking out. Everything here is catalog data (`compile_mod` entries); no triggers.

The recipes are proven in game on Zergling, Hydralisk and Roach copies, except where a section says otherwise; section 6 says what has been seen of overlapping melee. Entry shapes are in [RECIPES.md](RECIPES.md); read it before writing entries.

## Leading words

- **Forecast**: one telegraphed attack: commit, windup, release, strike.
- **Commit**: the moment the unit picks a target and the marker appears. Everything after it is locked to the spot the target stood on.
- **Windup**: the time between commit and strike, 1.75 s by default. The unit is held still and facing, so the marker stays honest.
- **Slot**: a hidden buff on the target saying a forecast of one kind (melee or ranged) is already coming at it. A target has one ranged slot and N melee slots. A unit commits only while a slot of its kind is free, so attacks take turns instead of stacking.
- **N**: how many melee windups one target can face at once, 2 by default. N = 1 is strict turns. With the default gap and windup, N above 3 changes nothing: a fourth commit would come after the first strike.
- **Gap**: the least time between two melee commits on one target, 0.8 s by default, so the markers read one after the other and hits with the same windup never land together.
- **Quiet**: the time after a strike, 1.5 s by default, when nothing new commits on the target, so a click-to-move player can attack back. Any melee strike closes the door on every melee slot, and a later strike restarts the quiet. A ranged slot's quiet is the tail of its buff.
- **Wave**: what N, gap and quiet make: up to N staggered melee windups, then one quiet.
- **Hold**: a short periodic effect that keeps a melee attacker's slot while it winds up, and frees the slot when the windup ends for any reason.
- **Recovery**: a random pause on the attacker after each strike, so a group doesn't fire in lockstep.
- **Driver**: a permanent periodic buff that only moves the unit (step in, hold, back out, approach). It never attacks; the autocast ability does.
- **Ring**: where melee units wait, 3.5 cells from the target.
- **Place**: room for one attacker beside the target. There are N. A waiting unit claims one before it steps in, so only as many come as there are places.
- **Making room**: an attacker that has struck backs out to the ring when another waits for its place. With nobody waiting, it stays.
- **Ranged rule**: a ranged unit walks to one cell inside its attack range and holds there while an enemy is in range.
- **Stagger**: the attacker is stunned when its strike finds the target mid-dodge, if the Workspace has a dodge behaviour. Dodging through an attack is rewarded.
- **Kind**: whether a forecast is **aimed** or **area**, which decides who sees its marker and who it can hit when AI-driven units (an ally squad, a partner hero) fight beside the player's hero. See section 3a.
- **Controlled hero**: the unit the player is driving at the moment, marked by a behaviour the Workspace names (the hero switch moves it).

## 1. Decide with the author

Ask each, one at a time, with the default:

| Question | Default |
|---|---|
| New unit types, or edit the stock ones? | New types, with `parent` the stock unit, so stock units elsewhere are untouched |
| Keep the unit's normal weapon beside the forecast? | Remove it (`WeaponArray` index removed). Keeping it means the unit still auto-hits; only keep it when the forecast is a special move on top of a normal attack |
| Which shape per attack? | Melee: arc in front (90–120°, 1.75–2 cells). Ranged: a lane of projectiles, or a lobbed circle |
| How does each unit type's attack feel different from every other's? | No two unit types' attacks feel the same. Each differs in more than numbers: in shape, windup, marker model, sound, and what the strike leaves behind (knockback, projectiles a cover unit can block, a lingering patch, an opening for the player). Markers of different attacks look different, not only different in size. Write each attack's answer to all five down beside the others' |
| How many forecasts per unit? | One. A unit with a close and a far attack gets two, split by distance on the commit |
| Windup length | 1.75 s, the same for every melee forecast that can land on one target (see the gap gotcha) |
| How many melee windups on one target at once (N), how far apart (gap), and how long a quiet? | N = 2, gap 0.8 s, quiet 1.5 s. Take the trio as one decision per Workspace: every melee unit shares it |
| What do held-back melee units do? | Wait on the ring, on the side they came from, facing the target, spaced apart, with a slow sidestep every few seconds, so they read as waiting for an opening. One steps in when a place is free, and an attacker that has struck makes room for one that waits. Units that keep running round the target look panicked |
| Does dodging stagger the attacker? | Yes, when the Workspace has a dodge behaviour on its heroes; name it |
| Aimed or area, for each attack? (only when AI-driven units fight beside the player's hero) | Aimed for quick, narrow attacks (a pounce, a lane, a swipe); area for anything that lands on the ground (a lobbed circle). Name the controlled hero's behaviour |

A forecast is the player's whole read of an attack, so if two unit types' attacks share a marker, a windup and a hit, the player can't tell which one is coming. A marine's shot and a hydralisk's must play differently. One fight's four attacks, for example:

- a light melee unit's **lunge**: a narrow line about 2.5 cells long, the quickest windup in the fight (about 1 s), light damage; dodging through it staggers him;
- a gunman's **burst**: a thin lane through the target's spot, three projectiles about 0.15 s apart, and a cover unit in the lane takes them;
- a heavy's **barge**: a long, wide line, a 2 s windup, and everything in it is flung aside (the target, his own side, the cover), then he stands winded for about 2 s, the player's opening;
- the same heavy's **slam**: a small circle just in front of him, heavy damage at short reach.

No two share a shape, a windup or what the strike leaves behind, and each gets its own marker model and sound.

This step is done when every row has an answer.

## 2. Build the shared pieces once

One set per Mod, shared by every unit, with no unit or Campaign prefix: the slot, gap and quiet buffs and their validators, the hold, the turn-taking buffs and checks, the winding buff, the strike and stagger buffs, and their apply and remove effects ([RECIPES.md § Shared](RECIPES.md#shared)). One shared winding buff means a unit with two forecasts never winds up both at once. Done when they compile.

## 3. Build each forecast

Per attack, in this order ([RECIPES.md § Forecast](RECIPES.md#forecast)):

1. **Ability**: an autocast `CAbilEffectTarget`. Its autocast validators are only unit-behaviour checks (may commit, recovered).
2. **Commit set**: rechecks may-commit, adds any distance check, applies the slot (and for melee the gap and the hold) on the target, winding (and an aim buff for the animation) on the caster, and creates the windup persistent.
3. **Windup persistent** at `TargetUnit` with `ExpireDelay` = windup. Its location is the spot the strike aims at.
4. **Release set**: removes winding, applies recovery, runs the strike.
5. **Strike set**, validated by caster alive and not staggered: the shape's search, or the projectile launch.
6. **Hit switch**: dodging → stagger the caster; otherwise damage.
7. **Marker actor**, created on the persistent's start and destroyed on its stop ([RECIPES.md § Markers](RECIPES.md#markers)).
8. **Sounds and launch point** ([RECIPES.md § Show](RECIPES.md#show)).

Build each attack to the answer it got for how it feels (step 1): its own marker model, its own sounds, and what its strike leaves behind. Don't copy another unit type's marker or sounds and change only the radius and the damage.

Done when each attack's chain compiles and its marker, windup, strike and hit are all named entries.

## 3a. Aimed and area attacks (with AI-driven allies)

Skip this when only the player's units are ever targeted. Where AI-driven units fight beside the player's hero, a marker for every attack on every ally clutters the screen, and a hidden marker that can still hurt the player breaks the promise that every attack is readable. So each forecast declares a kind:

- **Aimed:** the marker shows only when the target is the controlled hero. Aimed at anything else, the attack runs an unmarked twin of its windup persistent, and its hit switch never damages the controlled hero (an extra case that does nothing on it), so the player can't be hit by an attack they couldn't see. AI-driven units in the shape are hit as usual.
- **Area:** the marker always shows, whoever the target, and the strike hits everything in the shape, the controlled hero included.

Build an aimed attack's commit as a switch on the target: the controlled hero's behaviour picks the marked persistent, anything else the unmarked one. Both release the same way. When the player switches heroes mid-windup, the Workspace's switch reveals or hides the windups already running on the two heroes. That belongs to the Workspace's hero switch, not to this skill's data. Not yet proven in game.

The attacker's windup animation and the hit itself always show, so an attack on an ally never lands unannounced.

## 4. Build the driver and the unit

- A melee unit steps in while its nearest enemy has a free slot, no quiet, a free place and room (fewer than N of its gang near the enemy). It steps in through a gap, so the next attacker is in place when the gap ends.
- Otherwise it waits on the ring. An attacker that has struck stays beside the enemy unless another waits for its place.
- A ranged unit follows the ranged rule.
- A ranged unit backs off from an enemy that comes within 2 cells; a waiting melee unit gives ground when the enemy comes inside the ring.
- Hold the driver while winding.
- The unit actor animates the windup and strike from behaviour events.

See [RECIPES.md § Driver](RECIPES.md#driver) and [RECIPES.md § Unit](RECIPES.md#unit). Done when the unit compiles with the abilities and driver on it.

## 5. Test in a map

Place the units against a hero in a flat test Mission and play it. Anything the author sets off (a fresh unit, one attack only, a target on or off) is a button on a Debug Menu, never a chat command: the `debug-menu` skill. Check, per attack:

- the marker appears at commit and faces or sits where the strike lands;
- the unit holds still through the windup;
- walking out before the strike takes no damage, and standing in takes the full hit;
- with kinds (3a): an aimed attack on an ally shows no marker and doesn't hurt the controlled hero standing in it; an area attack shows its marker on any target and hits everyone;
- ranged units take turns on one target, with a quiet after each shot;
- melee: with N + 2 attackers on one target, never more than N windups at once, commits and strikes at least a gap apart, and no commit from a strike (within 0.1 s, the hold's period) until the quiet ends;
- melee: attackers take turns: with more than N, one that has struck backs out and another steps in; with N or fewer, nobody backs out;
- melee: waiting units stand on the ring facing the target, apart from each other, and never run round it;
- melee: killing an attacker mid-windup frees only its slot, with no quiet, and the others go on attacking;
- killing or staggering a ranged attacker mid-windup: no shot, and its marker goes;
- ranged units hold one cell inside range.
- with two or more unit types: each attack can be told from every other unit type's by its marker and its windup sound before it lands, and it plays differently (a different answer, or something different left behind), not only harder or wider.

Temporary debug flashes (a different stock model per step, since tint doesn't show on cursor splats) and a raised life pool on the test units help; keep them out of the Mod. Done when the author has seen every check pass.

## 6. What has been seen of overlapping melee

The author played two test maps, each with copies of one melee unit on one hero. The first could switch between one at a time, a quiet per attacker, and waves; the author chose waves at N = 2, gap 0.8 s and quiet 1.5 s. The second held the recipe's melee entries (with N chosen by a test switch). The author was given these checks for it and reported that it all works really well, by eye, with no detail per check:

- two windups overlap with the gap, then the quiet;
- attackers without a slot close in during the gap, and circle and back off otherwise (the driver before the ring);
- killing or staggering an attacker mid-windup removes its marker and strike and frees its slot with no quiet;
- N = 3.

Waiting on the ring and making room came from a third test: a Clip Review of 2 and 5 light units and 4 heavies on one hero, at N = 2 and N = 1, with the hero holding still and chasing. Compared with the version before, in which every attacker backed out after its strike, it read better for the crowds of light units and the same for two units. The heavies passed once a unit making room could no longer strike again. A trace of each unit four times a second showed the attackers rotating in every crowd, and never more than N windups. Known limits:

- turns aren't strictly fair: nothing tracks who has waited longest, and in 16 s with N = 1 two of five never got in;
- an attacker backing out sometimes walks up to 1.5 cells past the ring before it comes back. The cause hasn't been found.

Nobody has reported:

- the measured time between commits or strikes, or a look for a third windup when two units commit on the same tick;
- two unit types or two windup lengths on one target, or AI-driven targets.

Melee units standing idle (stalling) in older builds has not been traced. Two candidates, both from reading the data: before the hold, an attacker that died mid-windup left the slot taken for the rest of its duration; and an attacker whose commit set fails its recheck may still spend its cooldown (`TimeUse`).

## Gotchas

Each cost a test round:

- **Placeholder spheres**: a new `CActorUnit` with `parent` the stock unit's actor finds no model, since `unitName` is bound there. Parent it on `GenericUnitStandard`, set `unitName` by its id, and copy the stock actor's `Model`, macros and events.
- **Autocast never fires**: a distance validator (`CValidatorLocationCompareRange`) in `AutoCastValidatorArray` breaks autocast. Put distance checks on the commit set.
- **Autocast cancelled every tick**: a driver issuing `stop` each period cancels the autocast. Stop only while the unit has a move order (`CValidatorUnitOrderQueue`, `AbilLink move`, `Find 1`).
- **Strike faces nowhere**: an arc search faces its effect's target point. With the windup persistent on the caster, the arc has no direction. Put the persistent at `TargetUnit` and the search at `ImpactLocation CasterUnit`.
- **Unit slides during the windup**: the winding buff needs `SuppressMoving` and `SuppressTurning`, not only `DisableAbils`.
- **Marker outlives its attacker**: a circle on the ground belongs to the windup, not to the unit, so it stays when the attacker dies, and the player dodges a hit that never comes. Give the windup persistent `PeriodicValidator` CasterNotDead, and close a lobbed shot's marker when the shot is lost.
- **Marker vanishes early**: a model actor that plays one non-looping clip ends with the clip. Loop `Stand` in an `AnimBracketStart BSD Birth Stand Death` and close the bracket on the strike's search or on `ActorOrphan`.
- **Effect model never shows**: many impact models have only a `Death` clip. Parent the actor on `ModelAnimationStyleOneShot`, which plays it once and destroys the actor.
- **Ranged units walk into melee**: `move` on the target follows into contact. Order a move to a point one cell inside range on the line to the target (an offset vector, below).
- **Ranged units in range still walk in**: a `CEffectSwitch` whose picked case fails its own validators runs its default. With "stop, only if walking" as the hold case, a standing unit fails it and gets the default, the approach. Put the stop in a `CEffectSet` and point the case at the set.
- **Offset lands past the target**: an offset vector runs from `OffsetVectorStartLocation`, SourceUnit when left out. With the end at CasterUnit, both ends are the same unit, so the offset follows the caster's facing: "7 cells back from the target" is 7 cells beyond it, and a unit backing off walks through its enemy. Name both ends.
- **Ring units never count as waiting**: `CValidatorLocationCompareRange` measures between the units' edges, not their centres. "Closer than 3" was closer than 3.9 between centres, so units on a ring at 3.5 backed out on the spot forever, and no attacker ever made room. Take both radii off the distance you mean.
- **Waiting units jerk**: a move order every driver tick makes a unit stutter. Give one order, and mark the unit as heading there until it stands.
- **Waiting units look panicked**: picking a new random point on the ring every 1.5 s keeps them running. Hold the side they came from.
- **Slots never hold, attacks pile up**: `CasterIsAlive` exists only in Blizzard's multiplayer mods. In a Mod without them, a combine that names it always fails, so the hold ends at once. Use `CasterNotDead`.
- **An attacker told to leave strikes again**: autocast doesn't know the driver's plans. Put `ForecastCasterNotLeaving` in may-commit.
- **Targets workers or air**: search filters need `Ground` in the required list.
- **Hits land together**: the gap spaces commits, so it spaces strikes only when the windups match. A 1 s windup committed 0.8 s after a 1.75 s one lands 0.05 s after it. Give every melee forecast that can land on one target the same windup, or lengthen the gap by the difference. (From arithmetic.)
- **Stack timers**: accounts differ on whether reapplying a stacking buff refreshes every stack's duration, and it hasn't been tested here. The melee slot doesn't depend on it: the hold removes each caster's stack, and `Duration` is only a backstop.
- **Quiet in the slot's `Duration`**: a Mod built before the hold kept the melee quiet there. Move it to the quiet buff, and change any script that rewrites the slot's `Duration` at run time to rewrite the quiet's.
