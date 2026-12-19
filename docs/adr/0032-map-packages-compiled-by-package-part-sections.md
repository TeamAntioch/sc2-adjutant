# A Map Package Is Compiled by Package Part Sections

`writeMapPackage` had grown into one function of about 850 lines that compiled three kinds of package: melee, a Mission compiled whole, and a Mission compiled beside Kept terrain. The ownership plan (ADR-0010) was meant to decide each part's owner, but the function still branched on the mode throughout. It checked the one-writer rule by peeking at what `PackageOutput` had queued, and gathered the Equivalence Check's names in three mutable sets that a closure read later. The bugs it had were in that orchestration, not in the pure parts. **A package is compiled by sections, one per Package Part, each returning operations, record entries, warnings and the Kept parts it converts. An orchestrator runs them in a declared order, checks one writer per file and per entry once, and only then applies the operations to `PackageOutput`.**

- **Melee is an orchestrator of its own.** It reuses the terrain, objects, MapInfo and catalogs sections and does not fabricate a Mission Blueprint. The sections take only the inputs they use.
- **The compile mode is decided once,** in `domain/`, from the Blueprint: terrain compiled or beside Kept, and a conversation from the Screenplay, Kept, or converted. The ownership plan, the trigger builder, the checker and the converter read it instead of re-deriving it.
- **Map-local catalogs, strings and hotkeys are built by entry** from named contributors: core cosmetic data, Mechanics, Blueprint doodads, texture sets and Declared Content. Two contributors writing one entry is refused, naming both. No contributor takes precedence.
- **Triggers are one model** (`triggers/map-triggers.ts`): Kept elements parsed from the package once, beside GUI Body elements tagged with their owner, serialized once into Triggers and once through the engine into MapScript. The concepts' `TriggerDocument` is lowered to GUI Bodies before it enters, so one XML writer writes every element, completing what ADR-0026 began for Galaxy. Other editors of a package's triggers (the capture copy, test maps) use the same model. Amended on #277: the model reads Triggers into its `<Element>`s and the lines between them (`triggers/trigger-elements.ts`), and MapScript.galaxy into the sections the Editor writes (`triggers/map-script-elements.ts`). It splices on those, and a file read and written unchanged is byte for byte the Editor's. A mod's library Triggers is read through the same element model, scoped to its `<Library Id>`: the mod compile's library splice saves through it, and so do the mod tools' item readers (`convert_library`, `convert_triggers`, the Kept report). The GUI Body reader (`mods/library-xml.ts`) reads a library's elements as it reads a map's through the model's `nodes()`, so it is the one typed reader, not a second model. Two parts of mod reading stay off it, for these reasons. A mod package has no map triggers model: it has no MapScript.galaxy, and holds, concepts and tunes are a map's edits; its Galaxy is `Lib<id>.galaxy` and its header, spliced as text by the library compile (ADR-0011). Plain text scans also stay: the frame-path check reports each ScriptCode call by its line in the file, and the mod compile's check that each file holds one library reads the Blueprint's own source as well as the package's.

ADR-0010's ownership and ADR-0027's "one compile reads it" are unchanged; this moves where their decisions are made.

## Considered Options

- **Sections write to `PackageOutput` as they go.** Rejected: that is what made clash checks peek at the queue and made the order of the code matter in ways nothing stated.
- **Melee stays a mode of the Mission writer.** Rejected: every new Blueprint field had to be added to melee's empty Blueprint, and Mission-only rules ran inside melee.
- **A contributor's entry overrides another's.** Rejected: a silent winner hides a mistake. An entry two contributors need is built by the one that owns it.
- **A triggers model of two element kinds, `TriggerDocument` and GUI Body.** Rejected: it keeps two XML writers for one file. The lowered XML must match the old writer's byte for byte on the golden corpus before that writer is removed.

## Consequences

- Done in order: the catalogs builder, then the sections, then the triggers model inside the triggers section.
- A section can be tested alone by applying its operations to a package in a temp folder; whole-compile tests stay as the integration check.
- `tune-kept-triggers` and `convert-mission-triggers` move to the triggers model after the compile has proven it.
