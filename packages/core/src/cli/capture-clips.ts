// Films a test map's clips (#221, src/capture/clips.ts), as the MCP tool capture_clips does: its
// clip copy's Clip Run, through the Editor Broker and this machine's Host Adapter
// (editor.captureTour) with the game window recorded, cut into one clip per mark, in
// clip-captures/<name>/ beside the test map, with clips.json. It waits as long as the job takes.
//
//   npm run capture-clips -- <spec.json | Test.SC2Map | Test-clips.SC2Map> [--name <folder>] [--lighting <id>] [--quit-other-games]
//
// Paths are relative to where the command was typed. It exits 1 when a clip is missing or couldn't be cut.

import path from "node:path";
import { parseArgs } from "node:util";

import { captureClips } from "../capture/clips.js";
import { loadHost } from "../host/host.js";
import { loadMachineConfig } from "../host/machine-config.js";

const USAGE = "Usage: capture-clips <spec.json | Test.SC2Map | Test-clips.SC2Map> [--name <folder>] [--lighting <id>] [--quit-other-games]";

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { name: { type: "string" }, lighting: { type: "string" }, "quit-other-games": { type: "boolean" } } });
  const [target, ...rest] = positionals;
  if (!target || rest.length > 0) {
    console.error(USAGE);
    process.exitCode = 2;
    return;
  }
  const given = path.resolve(process.env.INIT_CWD ?? process.cwd(), target).replace(/[\\/]+$/, "");
  const source = given.endsWith(".SC2Map") ? { mapPath: given } : { spec: given };
  const host = await loadHost(await loadMachineConfig());
  const log = (line: string) => console.log(`[${new Date().toTimeString().slice(0, 8)}] ${line}`);
  const result = await captureClips(source, {
    host,
    log,
    ...(values.name ? { name: values.name } : {}),
    ...(values.lighting ? { lighting: values.lighting } : {}),
    ...(values["quit-other-games"] ? { quitOtherGames: true } : {}),
  });
  for (const clip of result.capture.clips) {
    if (clip.files) console.log(`${clip.mark}. ${clip.label}: ${path.join(result.outputDir, clip.files.web)}`);
  }
  console.log(`What each is: ${result.clipsJson}`);
  if (result.missing.length || result.failed.length || result.capture.end !== "done") process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
