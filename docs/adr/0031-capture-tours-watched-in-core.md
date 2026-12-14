# Capture Tours Are Watched in Core and Launched by the Host Adapter

Each Host Adapter used to have its own copy of a Capture Tour's watch: read the bank, take a frame at each Stop, drop late frames, press Space at a loading screen, note Cues on the recording. The two copies had already diverged: the macOS copy recorded and noted Cues, and the Windows copy did neither. Core also held constants that only fit the macOS copy's timing. **Core owns the watch (`capture/capture-tour.ts`, exported through `plugin-sdk`), and each Host Adapter launches the Editor and the game as before, then hands the running game to the watch through a port of primitives.** These include reading the bank, capturing the window, pressing Space, an optional `poll()` for its own work each pass, and an optional recorder whose `cue(label)` returns the time into the video. Core decides when Stops and Cues happen and writes `video-stops.txt`, which it also reads.

Whether a Host Adapter can record is its own capability, `editor.recordTour`, a probe that says whether it records sound too. Tools that need video (`capture_clips`, `effect-tour --video`) refuse up front without it, so they don't run a whole tour and find nothing recorded.

## Considered Options

- **Core runs the whole tour, with `editor.captureTour` split into primitives (open the copy, Test Document, screenshot, record, quit).** Rejected for now: the duplication and the divergence were in the watch, not in launching. Launching (Editor retries, crashes, window sizing) differs a lot between platforms, and splitting it would change the Plugin contract (ADR-0005) for every Host Adapter. Worth reopening if a third Host Adapter repeats the launch.
- **The tour's result says what it recorded.** Rejected: that is learnt only after minutes of filming.
- **A static field on the Host Adapter's contribution.** Rejected: a new kind of thing in the Plugin contract, which otherwise knows only capabilities.

## Consequences

- The bank key that notes a Cue is `cue`, and its timeline entries are `c<n>`, so that "Mark" stays the Still Review's word.
- `video-cut` picks its HEVC encoder from what ffmpeg has (VideoToolbox, else `libx265`), so cutting isn't tied to the platform that records.
