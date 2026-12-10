// Builds a test map with a Debug Menu from a spec file (src/map/build-test-map.ts), as the MCP
// server's build_test_map tool does. Any folder will do; close the test map in the Editor first.
//
//   npm run build-test-map -- <spec.json>

import path from "node:path";

import { buildTestMap, describeClipMap, readTestMapSpec } from "../map/build-test-map.js";

async function main(): Promise<void> {
  const [spec, ...rest] = process.argv.slice(2);
  if (!spec || rest.length > 0 || spec.startsWith("--")) {
    console.error("Usage: build-test-map <spec.json>");
    process.exitCode = 2;
    return;
  }
  const result = await buildTestMap(await readTestMapSpec(path.resolve(process.env.INIT_CWD ?? process.cwd(), spec)));
  const { map, buttons, warnings } = result;
  for (const warning of warnings) console.warn(`Warning: ${warning}`);
  console.log(`Wrote ${map}, with a Debug Menu of ${buttons} button${buttons === 1 ? "" : "s"}`);
  for (const line of describeClipMap(result)) console.log(line);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
