import { loadHost } from "../host/host.js";
import { loadMachineConfig } from "../host/machine-config.js";
import { parseCompileMapArgs } from "./compile-map-args.js";
import { runCompileMap } from "./compile-map-run.js";

async function main(): Promise<void> {
  let args: ReturnType<typeof parseCompileMapArgs>;
  try {
    args = parseCompileMapArgs(process.argv.slice(2));
  } catch (error) {
    console.error((error as Error).message);
    console.error("By default the Mission compiles in place, into the Map Package beside its Blueprint, and rewrites its compile-record.json.");
    console.error("Any other output folder is written whole, or with --copy gets a copy of that package, compiled as in place, its record beside it; the committed package is left alone.");
    console.error("While the Editor has the package open, the compile refuses; with --refresh the map is closed in the Editor first (never saved) and opened again after.");
    console.error("When the Editor has changed Compiled Content, the compile stops and lists each change: --keep or --discard each one, or all of them.");
    process.exit(1);
  }

  const host = await loadHost(await loadMachineConfig());
  process.exitCode = await runCompileMap(args, host, { log: console.log, warn: console.warn, error: console.error });
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
