// capture_clips (#236): the MCP tool over captureClips. A Host Adapter that can run a Capture Tour
// but can't record one (no editor.recordTour, as the Windows one) is refused at once, before any
// tour is queued, so nothing is filmed only to find no video at the end. The `studio` fixture host
// is that Host Adapter: it has editor.captureTour and no editor.recordTour.
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";

import { bareHost, loadHost } from "../../src/host/host.js";
import { loadMachineConfig } from "../../src/host/machine-config.js";
import { clipFiles } from "../../src/map/build-test-map.js";
import { createServer } from "../../src/mcp/server.js";
import { closeTestBrokers, startTestBroker } from "../support/editor-broker.js";
import { copyOf, tempFolder, text } from "./harness.js";

const studio = fileURLToPath(new URL("../fixtures/hosts/studio/", import.meta.url));

const clients: Client[] = [];
afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()));
  await closeTestBrokers();
});

/** The `field` Workspace with a built test map and its clip copy, served on the studio host (`adapter`) or none, with a broker for its cacheDir. */
async function setup({ adapter = true }: { adapter?: boolean } = {}) {
  const root = await copyOf("field");
  const cacheDir = path.join(await tempFolder(), "cache");
  await mkdir(cacheDir, { recursive: true });
  const file = path.join(path.dirname(cacheDir), "machine.json");
  await writeFile(file, JSON.stringify({ hostAdapter: adapter ? studio : "none", cacheDir }));
  const config = await loadMachineConfig({ file, env: {} });
  const host = adapter ? await loadHost(config) : bareHost(config);
  if (adapter) await startTestBroker(host);
  const testMap = path.join(root, "missions", "lava-field", "tests", "output", "Bots.SC2Map");
  const { map, list } = clipFiles(testMap);
  await mkdir(map, { recursive: true });
  await writeFile(list, JSON.stringify({ title: "Bots", map: path.basename(map), bank: "ClipRun", leadSeconds: 12, clips: [{ mark: 1, label: "Clip 1", description: "What clip 1 shows", seconds: 2 }] }));

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await createServer({ workspaceRoot: root, host }).connect(serverTransport);
  const client = new Client({ name: "test", version: "0.0.0" });
  await client.connect(clientTransport);
  clients.push(client);
  return { cacheDir, client, testMap };
}

describe("capture_clips", () => {
  it("refuses at once, filming nothing, on a Host Adapter that can capture but not record", async () => {
    const { cacheDir, client, testMap } = await setup();
    const refused = await client.callTool({ name: "capture_clips", arguments: { mapPath: testMap, name: "first" } });

    expect(refused.isError).toBe(true);
    expect(text(refused)).toContain("capture_clips needs a Host Adapter that can run editor.captureTour and editor.recordTour");
    expect(text(refused)).toContain("this machine's (studio-host) can't run editor.recordTour");
    // It names the Host Adapters that have both, and the setting that picks one.
    expect(text(refused)).toContain("(bundled:host-macos)");
    expect(text(refused)).toContain("hostAdapter");
    expect(text(refused)).toContain("Nothing was filmed.");
    // No tour was queued, and no capture folder made.
    const log = await readFile(path.join(cacheDir, "host.log"), "utf8").catch(() => "");
    expect(log).not.toContain("tour ");
    expect(existsSync(path.join(path.dirname(testMap), "clip-captures"))).toBe(false);
    // A job id is refused the same way, rather than looked up.
    expect(text(await client.callTool({ name: "capture_clips", arguments: { job: "any" } }))).toContain("can't run editor.recordTour");
  });

  it("names both capabilities on a machine with no Host Adapter", async () => {
    const { client, testMap } = await setup({ adapter: false });
    const refused = await client.callTool({ name: "capture_clips", arguments: { mapPath: testMap } });
    expect(refused.isError).toBe(true);
    expect(text(refused)).toContain("this machine's (none) can't run editor.captureTour or editor.recordTour");
  });
});
