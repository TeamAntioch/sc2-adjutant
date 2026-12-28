# Design Lessons

The ratified visual Design Lessons from the Exemplar Maps: rules to follow during Mission Blueprint co-design. Each gives its **Rule**, its **Weight** (how much to trust it) and its **Blueprint hook**, the part of the Mission Blueprint it shapes. The numbers, frames and author's words behind each one, with the longer wording some had before, are in [`LESSONS-EVIDENCE.md`](LESSONS-EVIDENCE.md): open it to explain a lesson or to change one, not to apply it.

"Ground for play" means terrain units walk on. "Main level" is the cliff level with the most playable cells.

## DL-01. Backdrop levels get one texture and no floor clutter, but are never left empty; natural ground is never one texture; flourishes are the exception

**Rule.** Give every level that isn't ground for play (pits, abyss floors, unreachable heights) one signature texture, and keep ground clutter (rubble, small rocks, plants, decals) off its floor; the fine dressing goes on ground for play and on the cliff lips that frame it. The exception is a flourish: a place off the route with no gameplay job, there only to be enjoyed, and dressed as carefully as a set piece. Give each main area one. A small pit, a few cells across, can stay bare: its dark walls and shaded foot read as depth (DL-10). A larger backdrop is never left as a bare, visible floor:
- **Cover it** with lava or water (DL-13), open sky through a hidden lowest level (DL-14), or fog thick enough to drown it. Choose the cover from the mood: lava reads hot, fog and water read cold.
- **Dress it vertically:** rock or structure hung down the walls under the rims, a few large silhouettes standing up out of the cover (boulders, ruins, fallen towers), and some motion (falls, rising heat or wind, drifting rock).

On natural ground, no area is ever a single texture: add touches of other textures everywhere, strong enough to see clearly. Built or tiled interior floors (labs, ships, temple halls) can be a single texture. Outdoor built areas such as cities still mix floors inside every view: paving, plaza tile, courtyard grass, road.

**Weight.** Strong.

**Blueprint hook.** Mark each level band as play space or backdrop. Zone texturing: give backdrop one texture and no floor clutter, and cover a large backdrop (`water`, `sky.hideLowestLevel`, `sky` fog) with a few silhouettes and wall pieces (set pieces in the backdrop Zone); give natural Zones a base texture plus touches; let built interior Zones use single-texture floors; give outdoor built Zones (cities) mixed floors.

## DL-02. Elevation reads from the cliff, and best with a texture change too

**Rule.** Make every change of level readable from its cliff set and trim. Pair the change of level with a change of texture as well; that is the best version. A pit's texture may run up over its edge where the story wants it.

**Weight.** Strong.

**Blueprint hook.** Cliff set and trim choice per Zone boundary; a different texture on each side of a cliff by default (the palette's `low` and `high`), the same only where the story wants it.

## DL-03. Blend at borders; choose the blend width per area

**Rule.** Put blending where two textures meet, never scattered evenly across a field. Built or tiled floors meet at thin, hard seams, natural ground is a patchwork of small interlocking patches, and one weathered material is blended wide and soft. Blend wide only between textures of the same tone.

**Weight.** Strong; the three styles rest on a few frames each.

**Blueprint hook.** Zone texturing: record each Zone's blend style (seams, patchwork or weathered) alongside its textures.

## DL-04. Choose each area's cliff set together with the ground it borders

**Rule.** Pick the cliff set and the texture of the ground it borders as a pair, per area: a natural cliff with natural ground, a built cliff with paving. On a map with pits and high ground, use one variant for the pit rims and the other for the high walls. Keep one main cliff family and bring in others only as accents for specific areas.

**Weight.** Strong.

**Blueprint hook.** Per map: the `cliffPalette` (a `natural` set, a `built` set for cliffs under built zones, a `pit` set for cliffs dropping below the main level), from one main family; per group of Zones: `cliffSets` entries (`{ cliffSet, zones }`, `*` patterns allowed) where an area's ground calls for another family; per Zone: an accent `cliff` where the story wants one. Blizzard names `…Cliff0` sets Organic and `…Cliff1` Manmade, but the pictures (the cliff catalog's descriptions, 2026-10-26) show 10 lab, platform and city `Cliff0` sets are built and 4 `Cliff1` sets natural: judge by the picture.

## DL-05. On ground with cliffs, dress the cliffs first

**Rule.** Where the terrain has cliffs, dress cliff lips and feet first. Along cliff feet, use small rock piles in the cliff's own colour: a few rock variations at varying sizes, heaped together and pushed into the cliff's slope, never one doodad alone. A built cliff gets technical or organic clutter piled the same way.

**Weight.** Strong on cliffed maps; not for flat or built ones.

**Blueprint hook.** Zone dressing order: cliff lips and feet first, then set pieces, then the open ground between them (DL-06).

## DL-06. Concentrate dressing into set pieces; never leave the ground between them plain

**Rule.** On open terrain, put most props into a few dense set pieces. The ground between them is never plain: every screen of it has at least two of a second texture you can clearly see, a change in height, a pool of light, and ground detail such as cracks, roots and stones, with loose paving sunk level (DL-19). Large props can stand there too, when they're part of the area's story. Built rooms are the exception, and are dressed denser still: put the dressing on the walls and in the 2 cells beside them, and keep the floor between clear for play. Most of what dresses a wall stands at its foot, at floor height, against the cliff or pushed into it; only signs, screens, rails and some cables hang on its face (DL-19). A hero-mission interior carries about 18 doodads per 100 floor cells, most of them on its walls, with 60-90% of its floor clear of solid props; under 12 is sparse. Targets per room type, and the order to dress a room in, are in the pack's `knowledge/INTERIORS.md`. Dress denser and more complex than feels necessary: more members per set piece and pile, more kinds of doodad, mixed sizes.

**Weight.** Strong.

**Blueprint hook.** Zone dressing: name the Zone's set pieces and where they sit, and say which two of the four its open ground has (`texturePalette.variety` or `paint_region`, sculpted height, point lights in the dark, ground detail). A built room is dressed wall first and measured against `knowledge/INTERIORS.md`'s targets for its function (the wall line, lanes and density check the compiler still needs are TeamAntioch/sc2-adjutant#530).

## DL-07. Build missing shapes as Doodad Composites, and keep them as recipes

**Rule.** When the asset list lacks a shape, build it from ordinary models: stack, roll, stretch, sink or tint them into a Doodad Composite. Save each composite as a named recipe (members with relative offsets, yaw, pitch, roll, scale, tint and height) and reuse it across maps. Exact recipes are for shapes only (a tower, a crowned column, a sunk stain, a console with its screens hung above it, crates packed into a stack), where being a few units off breaks the shape; places are generated from mood mixtures, never copied (DL-08, DL-15). A working place's kit (a machine with its supply line, stock, light and floor marks) is a place: generate it from the kit's roles in `knowledge/INTERIORS.md`, not from offsets. This is the default for anything meant to be noticed: landmarks, machines, pillars and cliff dressing. There's no set number: when a place's story calls for something the asset list lacks, propose one, say why it belongs there, and let the author decide. Every part has to look like it belongs to the same builder.

**Weight.** Strong: the author's own verdicts on frames.

**Blueprint hook.** `composites` recipes (kind `landmark` or `detail`, `style`, `scale` range, members with offsets, height, yaw, pitch, roll, scale, tint, variation or `"any"`, `noFootprint`), stamped by a set piece member `{ "composite": id }`; the shared library is the pack's `composites.json` (rebuilt by `build-composites.mjs` from the Exemplar Maps, then Blizzard's recipes from `blizzard-composites.json`); `npm run capture-composite` from an Editor region. Scope agreed with the user 2026-10-27: "we wouldn't want to exactly reproduce a composite" applies to places; shapes keep exact recipes.

## DL-08. Place story props as families

**Rule.** Before dressing any set piece, say in one line what the place is or what happened there (a battle, a collapse, an abandonment). Then place that story's whole family of props together, with enough of them to make it unmistakable: corpses with tar stains and torn banners, temples with bricks and fragments, carcasses with blood splats. Bodies come in numbers, with a stain or glow under them. Two things that don't usually belong together (jungle and temple, neon and decay) make a strong place when the story gives them a reason to meet. Never one solid prop alone: give every one company within 2.5 cells. A built place's family is its function's kit: the machine, what feeds it (a hose, cable or pipe), its stock, its light and the marks on the floor where it works, sometimes a fault (smoke, sparks); the kits are in `knowledge/INTERIORS.md`. Generate each family's arrangement from a mood mixture (which types, in what shares, how dense and how far apart), learned from how the exemplar authors dressed that mood; never copy an exemplar's layout.

**Weight.** Strong.

**Blueprint hook.** Set pieces: give each its story event and prop family; a built place's set piece holds its kit.

## DL-09. One light for the mission's mood; change it at Beats

**Rule.** Give the mission one light, chosen for its mood and retuned in the map-local catalog. Change the light by trigger at a Beat when its story calls for it: an instant cut for a new place, a slow drift for time passing, or a 1-3 s pulse for an event, with the music in the same trigger step. Light a place differently in data only where it is a different space, such as an interior or a lab.

**Weight.** Strong for one mood light; medium for changing it at Beats.

**Blueprint hook.** A lighting per Zone; for each Beat, its lighting change (cut, drift or pulse) and what changes with it.

## DL-10. Darken cliff feet; run the Editor's shadow bake last

**Rule.** Every cliff foot should read darker than the open ground around it. Run the Editor's bake, Data > Generate Static Shadows (Cmd-Shift-L), as the last step, because any cliff edit wipes it. Where the bake isn't available, use a dark texture blend at the cliff feet.

**Weight.** Medium.

**Blueprint hook.** Finishing steps: after the last cliff edit, the author runs the bake in the Editor. The compiler won't reproduce it (the user, 2026-10-26: "I have no interest of reproducing generate static shadows").

## DL-11. Rotate natural props freely; snap built props and decals to 45°

**Rule.** Give every rock, plant and tree its own yaw, with no grid to it. Snap architecture, ruins, built props and decals to a 45° step. Keep built pieces at scale 1: vary scale only on decals, plants, effects, lights and loose paving (DL-19).

**Weight.** Strong for rotation and for built pieces at scale 1; low for scale jitter on natural props.

**Blueprint hook.** Doodad placement: the placer randomises yaw for natural props and snaps built props and decals to 45°. Scale stays 1 for built pieces and lone props (doodad anchors still default to a random 0.85-1.15: set `scale: 1` until TeamAntioch/sc2-adjutant#530 changes it), but piles and clutter vary in size on purpose (the user's piles, 2026-10-26): a member's `scale` range in the blueprint, with pile defaults of 0.8-1.15 for large pieces and 0.45-0.9 for small ones.

## DL-12. Finish every dark place with point lights; give each prop family one colour

**Rule.** Wherever the light is dark (a night map, an interior, a cave, the void), point lights are expected: without them the dark ground has nothing to catch the eye, so lights carry much of the colour and the focal points. A lighting pass is the last step on every dark map. Under a daylit sky or in a bright interior, leave them out, because a point light barely shows there. Wherever an area uses them, pick one colour per prop family and place the lights with that family: for example cyan or green on vegetation, red on temple architecture, white floodlights on Terran bases. Each light picks out something worth seeing: a prop group, a fixture, a patch of grass, a statue, a flag. Some dark maps also light whole cliffs, as the Exemplar Map 2-3 does. Otherwise, don't scatter lights on their own or set them in rows. Indoors, aim for about one omni light per 170 floor cells, plus one or two glowing fixtures (floodlights, ground lights, alarm lights) per 100 floor cells.

**Weight.** Strong in dark places.

**Blueprint hook.** Zone dressing: a `pointLights` setting naming one colour per prop family, on by default for a dark Zone (night, interior, cave, void) and off under a daylit sky; until it exists, lights are placed in set pieces and Composites beside their props (`knowledge/LIGHTING.md`).

## DL-13. Water or lava fills a pit, or a pool dug into play ground, and is never a flat sheet; raise it at a Beat

**Rule.** A pit or void floor (the backdrop of DL-01) can carry a water or lava surface in the area's palette. Water doesn't need a lower cliff level: a pool can be dug into a play level with the height tool, deep enough to hold the surface, then painted unpathable with the pathing tool so units walk round it. Borrow another planet's water type when it fits the palette better than the tileset's own. Each pool height needs its own `CWater` entry. A waterline is never the zone's exact polygon: the floor rises into banks that wander above and below the surface, dressed densely with rock piles, plants and sunken pieces in colours that sit on the ground around them. The open water is never a flat sheet either: near the banks and the route, sink pieces in it that fit the story (rocks, ruins, a wrecked ship), let some just break the surface, and tone its reflections down to suit what's around it. A waterfall lands in the pool it feeds, with no gap between them. For a flood or eruption Beat, raise the surface with a water state change, and change its colour or make it damage in the same step if the story needs it.

**Weight.** Medium.

**Blueprint hook.** `water` pools (zone, stock type, height, colour, `bank`, named states), each compiled to its own CWater; `dressing.shores` (pile, fringe, sunken, lights for a dark mood); a transition's `water` moves a pool to a state over some seconds. Damage in water is out of scope (the author, 2026-10-27: "water damage is rare and I don't think even appears in my campaign"). A pool's `dig` (`{ depth }`) puts it on its zone's own level instead: the compiler sinks the zone into a bowl with a wandering rim and writes `CellAttribute_Pnp` over the flooded cells.

## DL-14. Build a map-local tileset: one main planet plus accents

**Rule.** Pick one main planet for most of the ground, plus 0-3 accent texture families from other planets. Borrow the skybox, fog and water from whichever planet fits the mood. Put the whole set, with its lighting, in a map-local `CTerrain`.

**Weight.** Medium.

**Blueprint hook.** Map setup, compiled to a map-local `CTerrain` override: `tilesetId`, `texturePalette` (accent families), `cliffPalette` and `cliffSets` (cliff families), `lighting` and `sky` (skybox, parallax layer, fog, hidden lowest level). Water is per pool (DL-13).

## DL-15. A city is many small themed places

**Rule.** Give a city Zone a dozen or more small places, each with its own story and prop family: a nightclub, a zoo enclosure, a market, a car lot, an alley. Set them into pockets between buildings and along the streets, and leave the rooftops between them bare. Ask the user whether the places should be populated.

**Weight.** Medium: one map, the author's favourite for this.

**Blueprint hook.** Zone set pieces: a "district" Zone type that lists its places, each with a story and prop family, and an optional `population` list of unit types and counts.

## DL-16. Forest goes in masses, and frames the map from outside

**Rule.** Plant trees as solid canopy, never scattered: one tree type about 1 to 1.5 cells apart, in blocks with clear ground between the blocks for play. Put most of a forest map's trees outside the playable bounds, so dark forest frames the map on every side.

**Weight.** High.

**Blueprint hook.** Zone dressing: a `forest` area type (polygon, tree type, spacing) for canopy blocks inside a Zone, and a forest frame for the band between the map edge and the playable bounds.

## DL-17. On a night map, tell ground types apart by brightness

**Rule.** Under a night light, colour fades and brightness is what tells areas apart. Check each ground type's brightness in a test frame and aim for distinct levels: for example dark canopy, mid-grey paving, and a bright enemy ground.

**Weight.** Medium.

**Blueprint hook.** Lighting review: for a night mood, a test frame per ground type, with the brightness order noted beside the `lighting` choice.

## DL-18. Kerb built edges end to end; let natural lips grow wild

**Rule.** Line a built floor's edge with curbs or trim laid end to end, turned with the edge, on level ground, and cover each broken end with small wreckage. Grow plants and small rocks along a cliff's lip in dense, uneven clumps, right on the crest; plants can lean over it, rocks can't. Indoors, mark routes with lane decals, cables and pipes, and keep guardrails for lips and catwalk edges.

**Weight.** High for natural lips and wear; medium for kerb spacing; strong for painted routes indoors.

**Blueprint hook.** `dressing.edges` (`built`, `lip`) and a zone's `edges`; see the pack's `knowledge/DRESSING.md`. Lanes and a wall line round built rooms are TeamAntioch/sc2-adjutant#530; until then, lay lane decals as a set piece's members or doodad anchors.

## DL-19. Use the vertical: hang, stack, sink and push together

**Rule.** Dress the walls from their foot: most pieces stand at floor height against the cliff or pushed into it, and only signs, screens, rails and some cables and lights hang on its face. Stack crates in layers, sink what should only show its top, and push solid pieces into each other so a group reads as one mass. Loose paving lies in the ground, not on it: use small pieces, and sink each until its top is about level with the floor, so the ground still reads as flat. Left at their own height, slabs and brick groups stand up to half a cell proud, and a floor of them looks uneven. Every effect sits on its cause: steam at a hatch or vent, sparks on broken panels, fire on a breach or wreck.

**Weight.** Strong for interiors; for loose paving, one ruin, judged in game before and after.

**Blueprint hook.** Loose paving: a negative `heightOffset` close to the piece's own height, and a `scale` under 1 (figures in `knowledge/DRESSING.md`). Composite members, set-piece `added` doodads and `edits` take a `height` or `heightOffset`, and doodad anchors the `HeightOffset` flag; the Style Pack's Blizzard recipes hang and sink their members (`blizzard-composites.json`). Raised members on a wall line are TeamAntioch/sc2-adjutant#530.

## DL-20. Snow never fills a screen on its own

**Rule.** Snow never fills a screen on its own. Show bare ground through about a third of it, mix several snow textures, and shape the terrain under it. Snow in patches sits around something, such as rocks.

**Weight.** High: the author's own words, from three disliked frames on two maps.

**Blueprint hook.** `texturePalette.variety` (bare ground and more than one snow texture), `paint_region` for the share of bare ground in a Zone, and sculpted height. It narrows DL-01 and DL-06 for snow.
