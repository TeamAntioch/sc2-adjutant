# The unit tour

The unit tour films the game's units and their Skins in the game itself, for a units gallery: three stills of each look, and one clip of it standing, walking, attacking and dying. It is the [effect tour](./effect-tour.md)'s sibling and shares its base map, watch, recorder and encoder.

Code: `packages/core/src/capture/unit-tour.ts` (the batch's script, its Cues and the cutting) and `src/cli/unit-tour.ts` (the command's arguments).

## Running it

```sh
npm run effect-tour -- base                        # compile the flat map, into missions/effect-tour (git-ignored)
npm run unit-tour -- film <units.json> --base missions/effect-tour/Effect-Tour.SC2Map --out <folder>
npm run unit-tour -- cut <folder>                  # cut the stills and clips again, without the game
npm run unit-tour -- script <units.json>           # print the Galaxy a list films with
```

A list is an array of looks, 81 at most, one a pad: `[{ "unit": "Stalker", "skin": "StalkerTaldarim" }, ...]`. A look can also have:

| Field | For |
| --- | --- |
| `size` | The model's `[across, bottom, top]` in cells, which the camera is set by. Without it the unit's radius is used, a poor guess for a tall or wide model |
| `structure` | One that doesn't walk: its Work animation is filmed, and the camera goes round it instead of turning it |
| `powered` | One that needs a power field: a hidden Pylon is made beside it |
| `behavior` | A look the game puts on by a behavior: an infested building's growth is `InfestedVisual`, and `SuppressCloak` shows a cloaked unit solid |
| `needs` | A unit its player must have for it to live, made out of sight: a primal pack leader dies without its lair |
| `settle` | Seconds before its first still, for one that takes a while to reach its pose |
| `death` | Seconds its death is filmed, 5 at most |

`<folder>` gets `stills/<look>-<front|side|back>.jpg`, `clips/<look>.mp4` and an `index.html` contact sheet. The command exits 1 and names the looks it has no clip for.

A unit is only found when the base map's dependencies define it. The effect tour's base has Void (Campaign), which holds the melee and campaign units. Co-op units, and some Skins, need a copy of that map that depends on the co-op mod, and a commander kept in a package of its own needs that package. A unit the map lacks is skipped and reported as not filmed.

## How a look is filmed

Each unit is made on a pad of its own, faced 300° and turned for its stills, then given real orders: move, attack a target that can't die, and die. Every picture is cut from the recording by the Cue saved as each phase starts. The watch's screenshots aren't used, as one landed up to two seconds late, on the next phase.

- **The walk is filmed by a still camera**, far enough back to hold the whole path. A camera that follows the unit jerks.
- **The pads are used from the middle outward**, every second one first. A big unit's frame reaches the map's edge from an outer pad, and smoke drifts to the next one.
- **A flyer is brought down near the ground**, so its shadow and its target stay in frame.

## What the game does, as found filming it

About 1,560 looks were filmed on 2026-12-24 and 25.

- **A unit with `Turnable` off ignores the facing it is created with.** `UnitSetFacing` still turns it.
- **Critters stroll by their fidget**, not a behavior: `UnitSetState(u, c_unitStateFidget, false)` stops it. Cows and sheep also walk to each other by an ability, `HerdInteract`.
- **Some units don't die by `UnitKill`**, so each is removed after its death.
- **A unit made in a morphed Form can play the morph first.** A lowered Supply Depot starts raised and takes several seconds: give it `settle` 8.
- **Two units with the same model can still look different.** The actor puts the model in another state as it is made (a Hive is a Hatchery model with an animation group applied, a Warp Gate a Gateway's), attaches something to it, or tints it (`SetLocalTintColor` on a disguised Changeling). To film a shared model once, compare the actors' creation events too, not only the model, scale and textures.
- **A model that can't be loaded shows as a small ball**, and most are named in the game's `Alerts.txt` log as `Unable to create this model`.
