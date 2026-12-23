// editor.refresh on Windows (#169), short of the Editor: the editor helper is replaced by a fake
// Editor that answers `windows`, `menu`, `post`, `buttons` and `click` as the 32-bit Editor does
// (docs/windows-host.md), and `compile_map` with `refresh` runs through the adapter's capabilities.
// What the real Editor does with them still needs a check on Windows (windows-host.md lists it).
import { EventEmitter } from "node:events";
import { cp, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { brokerSocketPath } from "@team-antioch/sc2-adjutant/src/capture/editor-broker-client.js";
import { startEditorBroker, type EditorBroker } from "@team-antioch/sc2-adjutant/src/capture/editor-broker.js";
import type { Host } from "@team-antioch/sc2-adjutant/src/host/host.js";
import { hostContext, loadMachineConfig } from "@team-antioch/sc2-adjutant/src/host/machine-config.js";
import { createServer } from "@team-antioch/sc2-adjutant/src/mcp/server.js";
import type { HostContext } from "@team-antioch/sc2-adjutant/plugin-sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** One document the fake Editor has open, by its whole path with forward slashes. */
type Document = { path: string; unsaved: boolean };

/** The File menu's ids in this fake session, and the first Window menu item's. */
const CLOSE = 18;
const TEST_DOCUMENT = 28;
const WINDOW_ITEMS = 400;
const MAIN = "983180";
const PROMPT = "198508";

/** A StarCraft II Editor as the editor helper sees it: one main window holding every document. */
class FakeEditor {
  documents: Document[] = [];
  active = -1;
  prompts: { hwnd: string; title: string; text: string }[] = [];
  /** Every `post` and `click` the adapter sent, in order. */
  readonly sent: string[] = [];
  /** The Window menu shows no `*`, only the title does (not yet seen either way on Windows). */
  menuHidesMark = false;
  /** File > Close asks to save even a document whose title showed no `*` (an edit just after the read). */
  askOnClose = false;
  /** File > Close does nothing. */
  ignoresClose = false;
  /** The author brings `to` forward on the read after one that showed `from` in front, unless a Close came between. */
  switchAway: { from: string; to: string } | undefined;
  private sawFrom = false;
  private closePosted = false;
  /** After a Close, the main window's menu reads as nothing, as a failed `menu` does. */
  menuFailsAfterClose = false;
  /** After a Close, `windows` fails. */
  windowsFailAfterClose = false;
  /** The main window's menu reads as nothing on these reads of it (1 is the first). */
  menuFailsOn: readonly number[] = [];
  private menuReads = 0;

  open(file: string, unsaved = false): void {
    const shown = file.replaceAll("\\", "/");
    if (!this.documents.some((document) => document.path === shown)) this.documents.push({ path: shown, unsaved });
    this.active = this.documents.findIndex((document) => document.path === shown);
  }

  run(args: readonly string[]): string {
    const [command, hwnd, id] = args;
    if (command === "windows") {
      if (this.windowsFailAfterClose && this.closePosted) throw new Error("the helper failed");
      if (this.switchAway && this.sawFrom && !this.closePosted) this.active = this.documents.findIndex((document) => document.path === this.switchAway!.to);
      const output = this.windows();
      this.sawFrom = this.switchAway !== undefined && this.documents[this.active]?.path === this.switchAway.from;
      return output;
    }
    if (command === "menu") {
      if (hwnd !== MAIN) return "";
      if (this.menuFailsOn.includes(++this.menuReads)) return "";
      return this.menuFailsAfterClose && this.closePosted ? "" : this.menu();
    }
    if (command === "post") {
      this.sent.push(`post ${id}`);
      this.post(Number(id));
      return "";
    }
    if (command === "buttons") {
      const prompt = this.prompts.find((each) => each.hwnd === hwnd);
      return prompt ? `67440\t1\t&Yes\n67442\t1\t&No\n67444\t1\tCancel\ntext\t${prompt.text}\n` : "";
    }
    if (command === "click") {
      this.sent.push(`click ${hwnd}`);
      return "";
    }
    if (command === "pids" || command === "games") return "";
    throw new Error(`the fake Editor has no ${args.join(" ")}`);
  }

  private windows(): string {
    const document = this.documents[this.active];
    const title = document ? `Terrain - [${document.path}/${document.unsaved ? "*" : ""}] - StarCraft II Editor` : "Terrain - StarCraft II Editor";
    return [
      `328610\t0\t11140\tSC2Editor\t#32770\t1\t1\tMessages - StarCraft II Editor`,
      `${MAIN}\t0\t11140\tSC2Editor\t#32770\t1\t1\t${title}`,
      ...this.prompts.map((prompt) => `${prompt.hwnd}\t${MAIN}\t11140\tSC2Editor\t#32770\t1\t0\t${prompt.title}`),
    ].join("\r\n");
  }

  /** The Window menu elides a path harder than the title: its first part, `...`, its folder and its name. */
  private menu(): string {
    const elided = (file: string) => {
      const parts = file.split("/");
      return [parts[0], "...", ...parts.slice(-2)].join("/");
    };
    return [
      `&File\t${CLOSE}\t0\t&Close\t`,
      `&File\t20\t0\t&Save\tCtrl+S`,
      `&File\t${TEST_DOCUMENT}\t0\t&Test Document\tCtrl+F9`,
      ...this.documents.map((document, index) => `&Window\t${WINDOW_ITEMS + index}\t${index === this.active ? 1 : 0}\t&${index + 1} ${elided(document.path)}/${document.unsaved && !this.menuHidesMark ? "*" : ""}\t`),
    ].join("\r\n");
  }

  private post(id: number): void {
    if (id >= WINDOW_ITEMS && id < WINDOW_ITEMS + this.documents.length) {
      this.active = id - WINDOW_ITEMS;
      return;
    }
    if (id !== CLOSE) return;
    this.closePosted = true;
    if (this.ignoresClose) return;
    const document = this.documents[this.active];
    if (!document) return;
    if (document.unsaved || this.askOnClose) {
      this.prompts.push({ hwnd: PROMPT, title: "Warning", text: `Save changes to '${document.path}/'?` });
      return;
    }
    this.documents.splice(this.active, 1);
    this.active = this.documents.length > 0 ? 0 : -1;
  }
}

const fake = vi.hoisted(() => ({ editor: undefined as unknown as FakeEditor, exe: "" }));

vi.mock("../helpers.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../helpers.ts")>();
  return {
    ...actual,
    helper: async () => "editor-helper.exe",
    runHelper: async (_exe: string, args: readonly string[]) => fake.editor.run(args),
    sleep: async () => {},
    // Counted in waits rather than time, so a wait that never ends ends at once here.
    deadline: (seconds: number) => {
      let waits = 0;
      return () => ++waits > seconds;
    },
  };
});

// The Editor is "started" on a map by handing the map to the fake one.
vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return {
    ...actual,
    spawn: (command: string, args: readonly string[], options: object) => {
      if (command !== fake.exe) return actual.spawn(command, args as string[], options);
      const child = Object.assign(new EventEmitter(), { unref: () => {} });
      setImmediate(() => {
        fake.editor.open(path.dirname(args[0]!));
        child.emit("spawn");
      });
      return child;
    },
  };
});

const { refreshEditor } = await import("../editor.ts");
const plugin = (await import("../index.ts")).default;

const folders: string[] = [];
const clients: Client[] = [];
const brokers: EditorBroker[] = [];
const brokerLog: string[] = [];
beforeEach(() => {
  fake.editor = new FakeEditor();
});
afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()));
  await Promise.all(brokers.splice(0).map((broker) => broker.close()));
  brokerLog.splice(0);
  for (const folder of folders.splice(0).reverse()) await rm(folder, { recursive: true, force: true, maxRetries: 5 });
});

async function tempFolder(): Promise<string> {
  const folder = await mkdtemp(path.join(tmpdir(), "sc2-adjutant-refresh-"));
  folders.push(folder);
  return folder;
}

const CONTEXT = { machine: {}, requirePath: () => "unused" } as unknown as HostContext;
const MAP = path.resolve("/maps/campaign/missions/m1/Spike.SC2Map");
const OTHER = path.resolve("/maps/campaign/missions/m2/Other.SC2Map");

describe("editor.refresh on Windows", () => {
  it("closes the map when it is the active document and clean", async () => {
    fake.editor.open(MAP);
    await refreshEditor({ mapPath: MAP }, CONTEXT);
    expect(fake.editor.documents).toEqual([]);
    expect(fake.editor.sent).toEqual([`post ${CLOSE}`]);
  });

  it("makes the map the active document first, so Close acts on it and not on the one in front", async () => {
    fake.editor.open(MAP);
    fake.editor.open(OTHER);
    await refreshEditor({ mapPath: MAP }, CONTEXT);
    expect(fake.editor.documents.map((document) => document.path)).toEqual([OTHER.replaceAll("\\", "/")]);
    expect(fake.editor.sent).toEqual([`post ${WINDOW_ITEMS}`, `post ${CLOSE}`]);
  });

  it("leaves the Editor alone when it doesn't have the map open", async () => {
    fake.editor.open(OTHER);
    await refreshEditor({ mapPath: MAP }, CONTEXT);
    expect(fake.editor.documents).toHaveLength(1);
    expect(fake.editor.sent).toEqual([]);
  });

  it("refuses a map with unsaved changes, posting nothing", async () => {
    fake.editor.open(MAP, true);
    await expect(refreshEditor({ mapPath: MAP }, CONTEXT)).rejects.toThrow(/unsaved changes in Spike\.SC2Map/);
    expect(fake.editor.documents).toHaveLength(1);
    expect(fake.editor.sent).toEqual([]);
  });

  it("reads the title again once the map is in front, and refuses the * it shows there", async () => {
    fake.editor.menuHidesMark = true;
    fake.editor.open(MAP, true);
    fake.editor.open(OTHER);
    await expect(refreshEditor({ mapPath: MAP }, CONTEXT)).rejects.toThrow(/unsaved changes in Spike\.SC2Map/);
    expect(fake.editor.documents).toHaveLength(2);
    // Brought to the front, never closed.
    expect(fake.editor.sent).toEqual([`post ${WINDOW_ITEMS}`]);
  });

  it("never answers a save prompt that the Close brings up: the map stays open for the author", async () => {
    fake.editor.askOnClose = true;
    fake.editor.open(MAP);
    await expect(refreshEditor({ mapPath: MAP }, CONTEXT)).rejects.toThrow(/the Editor is asking: Save changes to '.*Spike\.SC2Map\/'\?; Spike\.SC2Map is still open/);
    expect(fake.editor.documents).toHaveLength(1);
    expect(fake.editor.sent).toEqual([`post ${CLOSE}`]);
  });

  it("refuses while the Editor shows a dialog, posting nothing under it", async () => {
    fake.editor.open(MAP);
    fake.editor.prompts.push({ hwnd: PROMPT, title: "Trigger Errors", text: "Script failed to compile" });
    await expect(refreshEditor({ mapPath: MAP }, CONTEXT)).rejects.toThrow(/showing a dialog \("Trigger Errors"\)/);
    expect(fake.editor.sent).toEqual([]);
  });

  it("says the map is still open when Close does nothing", async () => {
    fake.editor.ignoresClose = true;
    fake.editor.open(MAP);
    await expect(refreshEditor({ mapPath: MAP }, CONTEXT)).rejects.toThrow(/still has Spike\.SC2Map open after 5 s/);
  });

  it("closes the map, not the document the author brings forward just after the adapter's read", async () => {
    fake.editor.open(OTHER);
    fake.editor.open(MAP);
    fake.editor.switchAway = { from: MAP.replaceAll("\\", "/"), to: OTHER.replaceAll("\\", "/") };
    await refreshEditor({ mapPath: MAP }, CONTEXT);
    expect(fake.editor.documents.map((document) => document.path)).toEqual([OTHER.replaceAll("\\", "/")]);
    // Brought forward again from the Window menu, then closed straight after the read that showed it in front.
    expect(fake.editor.sent).toEqual([`post ${WINDOW_ITEMS + 1}`, `post ${CLOSE}`]);
  });

  it("waits out a menu that fails to read while it brings the map in front, rather than take the map as gone", async () => {
    fake.editor.open(MAP);
    fake.editor.open(OTHER);
    fake.editor.menuFailsOn = [3];
    await refreshEditor({ mapPath: MAP }, CONTEXT);
    expect(fake.editor.documents.map((document) => document.path)).toEqual([OTHER.replaceAll("\\", "/")]);
    expect(fake.editor.sent).toEqual([`post ${WINDOW_ITEMS}`, `post ${CLOSE}`]);
  });

  it("doesn't take an Editor whose menu no longer reads after the Close for one that closed the map", async () => {
    fake.editor.ignoresClose = true;
    fake.editor.menuFailsAfterClose = true;
    fake.editor.open(MAP);
    await expect(refreshEditor({ mapPath: MAP }, CONTEXT)).rejects.toThrow(/still has Spike\.SC2Map open/);
  });

  it("says the map may still be open when the Editor's windows can't be read after the Close", async () => {
    fake.editor.ignoresClose = true;
    fake.editor.windowsFailAfterClose = true;
    fake.editor.open(MAP);
    await expect(refreshEditor({ mapPath: MAP }, CONTEXT)).rejects.toThrow(/windows couldn't be read after it \(.*the helper failed\), so Spike\.SC2Map may still be open/);
  });

  describe("a Window menu item that is another worktree's copy of the map", () => {
    // Both copies' Window menu items read `/.../m1/Spike.SC2Map`; only the title's longer path tells them apart.
    const COPY = path.resolve("/maps/other-worktree/missions/m1/Spike.SC2Map");

    it("refuses at once when choosing it brings another document in front, closing nothing", async () => {
      fake.editor.open(COPY);
      fake.editor.open(OTHER);
      await expect(refreshEditor({ mapPath: MAP }, CONTEXT)).rejects.toThrow(/the Editor shows .*other-worktree.*: that item may be another copy of Spike\.SC2Map.*Nothing was closed/);
      expect(fake.editor.sent).toEqual([`post ${WINDOW_ITEMS}`]);
    });

    it("refuses soon when the copy is already in front, so choosing it changes nothing", async () => {
      fake.editor.open(OTHER);
      fake.editor.open(COPY);
      await expect(refreshEditor({ mapPath: MAP }, CONTEXT)).rejects.toThrow(/may be another copy of Spike\.SC2Map/);
      expect(fake.editor.sent).toEqual([`post ${WINDOW_ITEMS + 1}`]);
    });
  });
});

describe("editor.checkClosed", () => {
  const MAP = path.resolve("/maps/campaign/missions/m1/Spike.SC2Map");
  const check = () => plugin.capabilities!["editor.checkClosed"]!({ mapPath: MAP }, { machine: {}, requirePath: () => "" } as unknown as HostContext);

  it("says the map is open, with no code", async () => {
    fake.editor.open(MAP);
    const error = await check().catch((caught: unknown) => caught);
    expect(error).toMatchObject({ message: expect.stringContaining("the Editor has Spike.SC2Map open") });
    expect(error).not.toHaveProperty("code");
  });

  it("says by its code that it couldn't tell when the Editor's menus don't read", async () => {
    fake.editor.menuFailsOn = [1];
    await expect(check()).rejects.toMatchObject({ code: "EDITOR_CHECK_FAILED", message: expect.stringContaining("couldn't tell whether the Editor has Spike.SC2Map open") });
  });
});

describe("compile_map with refresh through the Windows host", () => {
  const FIELD = fileURLToPath(new URL("../../core/tests/fixtures/workspaces/field/", import.meta.url));

  /** A copy of core's `field` Workspace, and a client for it on a machine whose Host Adapter is this one's Editor capabilities. */
  async function connect(options: { readonly brokered?: boolean } = {}): Promise<{ client: Client; mapPath: string; root: string }> {
    const root = await tempFolder();
    await cp(FIELD, root, { recursive: true });
    const machineFolder = await tempFolder();
    fake.exe = path.join(machineFolder, "SC2Editor.exe");
    await writeFile(fake.exe, "");
    const file = path.join(machineFolder, "machine.json");
    await writeFile(file, JSON.stringify({ editorPath: fake.exe, cacheDir: "./cache" }));
    const machine = await loadMachineConfig({ file, env: {} });
    const context = hostContext(machine);
    // Without editor.captureTour, core runs these directly rather than through the Editor Broker; with
    // it, through a broker started here in this process, so it reaches the same fake Editor.
    const names = ["editor.open", "editor.checkClosed", "editor.refresh", ...(options.brokered ? ["editor.captureTour"] : [])];
    const capabilities = plugin.capabilities as Record<string, (request: unknown, context: HostContext) => Promise<unknown>>;
    const host = {
      machine,
      adapter: undefined,
      has: (name: string) => names.includes(name),
      run: (name: string, request: unknown) => capabilities[name]!(request, context),
    } as unknown as Host;
    if (options.brokered) {
      const cacheDir = context.requirePath("cacheDir");
      await mkdir(cacheDir, { recursive: true });
      const socketPath = brokerSocketPath(cacheDir);
      const broker = await startEditorBroker({ host, socketPath, log: (line) => brokerLog.push(line) });
      if (!broker) throw new Error(`another Editor Broker answers on ${socketPath}`);
      brokers.push(broker);
    }
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await createServer({ workspaceRoot: root, host }).connect(serverTransport);
    const client = new Client({ name: "test", version: "0.0.0" });
    await client.connect(clientTransport);
    clients.push(client);
    return { client, root, mapPath: path.join(root, "missions", "lava-field", "Lava-Field.SC2Map") };
  }

  const text = (reply: Awaited<ReturnType<Client["callTool"]>>) => (reply.content as { type: string; text?: string }[]).map((part) => part.text ?? "").join("\n");

  it("closes the open map, compiles, and opens the same package again", async () => {
    const { client, mapPath, root } = await connect();
    fake.editor.open(mapPath);
    const reply = await client.callTool({ name: "compile_map", arguments: { mission: "lava-field", refresh: true } });
    expect(text(reply)).toContain("closed before the compile and opened again");
    expect(reply.isError).toBeFalsy();
    expect(await readdir(path.join(root, "missions", "lava-field"))).toContain("Lava-Field.SC2Map");
    expect(fake.editor.sent).toEqual([`post ${CLOSE}`]);
    expect(fake.editor.documents).toEqual([{ path: mapPath.replaceAll("\\", "/"), unsaved: false }]);
  });

  it("closes and reopens through the Editor Broker on a machine that captures", async () => {
    const { client, mapPath } = await connect({ brokered: true });
    fake.editor.open(mapPath);
    const reply = await client.callTool({ name: "compile_map", arguments: { mission: "lava-field", refresh: true } });
    expect(text(reply)).toContain("closed before the compile and opened again");
    expect(fake.editor.sent).toEqual([`post ${CLOSE}`]);
    expect(fake.editor.documents).toEqual([{ path: mapPath.replaceAll("\\", "/"), unsaved: false }]);
    // Both went to the broker as editor jobs, which it ran and finished, in order.
    const done = brokerLog.filter((line) => line.startsWith("done ")).map((line) => line.replace(/^done \S+: /, ""));
    expect(done).toEqual(["editor.refresh", "editor.open"]);
  });

  it("compiles nothing while the map has unsaved changes", async () => {
    const { client, mapPath, root } = await connect();
    fake.editor.open(mapPath, true);
    const reply = await client.callTool({ name: "compile_map", arguments: { mission: "lava-field", refresh: true } });
    expect(reply.isError).toBe(true);
    expect(text(reply)).toMatch(/^Not compiled: the Editor shows unsaved changes in Lava-Field\.SC2Map[^\n]*\nOver to the author:\n1\. Close the map/);
    expect(await readdir(path.join(root, "missions", "lava-field"))).not.toContain("Lava-Field.SC2Map");
    expect(fake.editor.sent).toEqual([]);
  });

  it("neither closes nor opens a map the Editor doesn't have open", async () => {
    const { client, root } = await connect();
    const reply = await client.callTool({ name: "compile_map", arguments: { mission: "lava-field", refresh: true } });
    expect(reply.isError).toBeFalsy();
    expect(await readdir(path.join(root, "missions", "lava-field"))).toContain("Lava-Field.SC2Map");
    expect(fake.editor.sent).toEqual([]);
    expect(fake.editor.documents).toEqual([]);
  });
});
