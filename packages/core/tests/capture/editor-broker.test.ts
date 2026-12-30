// The Editor Broker (#639): one process owns the Host and runs its editor.captureTour jobs one at a
// time, for clients on a Unix socket (a named pipe on Windows). Run against a fake host whose tour writes one frame per stop
// of the capture copy's Triggers, each frame holding its stop's x, so a job's frames can be told
// from another's. The broker runs in this process, on a socket in a temp folder.
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { hideErrorsDuringTest, type CopyRecipe } from "../../src/capture/capture-copy.js";
import { brokerPipePath, brokerSocketPath, brokerUnixSocketPath, EditorBusyError, editorBrokerStatus, runCaptureJob, runEditorJob, type CaptureJob } from "../../src/capture/editor-broker-client.js";
import { bankRuns } from "../../src/capture/bank-snapshots.js";
import { startEditorBroker, type EditorBroker } from "../../src/capture/editor-broker.js";
import { testInGame } from "../../src/map/test-in-game.js";
import type { Host } from "../../src/host/host.js";
import { emptyMachineConfig } from "../../src/host/machine-config.js";
import { FOREIGN_GAME_REFUSAL, type CaptureTourRequest, type CaptureTourResult, type GameProcess } from "../../src/plugins/plugin-api.js";
import { writeMapInfo } from "../../src/terrain/write-map-info.js";
import { withCustomScript, withoutCustomScriptInMapScript } from "../../src/triggers/custom-script.js";

const folders: string[] = [];
const brokers: EditorBroker[] = [];
afterEach(async () => {
  await Promise.all(brokers.splice(0).map((broker) => broker.close()));
  await Promise.all(folders.splice(0).map((folder) => rm(folder, { recursive: true, force: true })));
});

type Tour = (request: CaptureTourRequest) => Promise<CaptureTourResult | void>;

/** A host whose tour runs `before` (to hold it or fail it), then writes a frame per stop; it records every call. */
async function setup({ before, processes, late = [], leftOpen = () => false }: { before?: Tour; processes?: boolean; late?: readonly number[]; leftOpen?: () => boolean } = {}) {
  const folder = await mkdtemp(path.join(tmpdir(), "broker-"));
  folders.push(folder);
  const cacheDir = path.join(folder, "cache");
  const calls: string[] = [];
  let running = 0;
  let overlapped = false;
  // With `processes`, a fake process table: game.list and game.quit work on it, and a tour refuses
  // while a game runs (or, asked to quitOtherGames, quits it first), starts one it leaves running, and reports it.
  const table: GameProcess[] = [];
  const quits: string[] = [];
  const closeGames: (readonly GameProcess[] | undefined)[] = [];
  // Each tour's hold, as the request gave it.
  const holds: (number | undefined)[] = [];
  const runnings: (number | undefined)[] = [];
  // What each tour ran on: its map, its bank, whether the map was there before writeMap, and its files after.
  const built: { mapPath: string; bank: string; existed: boolean; triggers: string; mapInfo: Buffer; mapScript?: string; attach?: true }[] = [];
  let nextPid = 500;
  const spawnGame = (): GameProcess => {
    const game = { pid: nextPid++, startedAt: `start-${nextPid}` };
    table.push(game);
    return game;
  };
  const tour = async (request: CaptureTourRequest): Promise<CaptureTourResult> => {
    running++;
    if (running > 1) overlapped = true;
    if (processes && !request.attach) {
      if (request.quitOtherGames) for (const other of table.splice(0)) quits.push(`other ${other.pid}`);
      if (table.length > 0) {
        running--;
        throw new Error(FOREIGN_GAME_REFUSAL);
      }
      request.onGameStarted?.(spawnGame());
    }
    calls.push(`tour ${path.basename(request.mapPath)}`);
    holds.push(request.holdSeconds);
    runnings.push(request.runningSeconds);
    try {
      const early = await before?.(request);
      if (early) return early;
      const existed = existsSync(request.mapPath);
      await request.writeMap?.();
      const triggers = (await readFile(path.join(request.mapPath, "Triggers"), "utf8")).replace(/&quot;/g, '"');
      const mapScript = path.join(request.mapPath, "MapScript.galaxy");
      built.push({
        mapPath: request.mapPath,
        bank: request.bank,
        existed,
        triggers,
        mapInfo: await readFile(path.join(request.mapPath, "MapInfo")),
        ...(existsSync(mapScript) ? { mapScript: await readFile(mapScript, "utf8") } : {}),
        ...(request.attach ? { attach: true as const } : {}),
      });
      const xs = [...triggers.matchAll(/exTourX\[(\d+)\] = ([\d.]+);/g)].map((match) => match[2]!);
      await mkdir(request.outputDir, { recursive: true });
      // The stops in `late` were captured after their hold: no frame, and listed late.
      for (const [i, x] of xs.entries()) {
        if (late.includes(i + 1)) continue;
        const stop = String(i + 1).padStart(request.frameDigits, "0");
        await writeFile(path.join(request.outputDir, `${stop}.jpg`), `x=${x}`);
        await writeFile(path.join(request.outputDir, "stops.txt"), `${i + 1} ${x} 1.5\n`, { flag: "a" });
        request.log?.(`stop ${i + 1}`);
      }
      const lateHere = late.filter((stop) => stop <= xs.length);
      return { frames: xs.length - lateHere.length, end: "done", late: lateHere, ...(leftOpen() ? { leftOpen: true } : {}) };
    } finally {
      running--;
    }
  };
  // The game a Test Document started, until the test quits it.
  let game = false;
  const host: Host = {
    machine: { ...emptyMachineConfig(path.join(folder, "machine.json")), cacheDir },
    adapter: undefined,
    has: (name) => ["editor.captureTour", "editor.closeCaptureCopies", "editor.testDocument", "editor.save", "game.running", "game.banksDir", ...(processes ? ["game.list", "game.quit"] : [])].includes(name),
    run: ((name: string, request: never) => {
      if (name === "editor.captureTour") return tour(request);
      if (name === "editor.testDocument" || name === "editor.save") {
        if (running > 0) overlapped = true;
        calls.push(`${name} ${path.basename((request as { mapPath: string }).mapPath)}`);
        if (name === "editor.testDocument") {
          game = true;
          if (processes) spawnGame();
        }
        return Promise.resolve();
      }
      if (name === "game.list") return Promise.resolve(table.map((each) => ({ ...each })));
      if (name === "game.quit") {
        const { game: target } = request as unknown as { game: GameProcess };
        const at = table.findIndex((each) => each.pid === target.pid && each.startedAt === target.startedAt);
        if (at < 0) return Promise.resolve("gone");
        table.splice(at, 1);
        quits.push(String(target.pid));
        return Promise.resolve("closed");
      }
      if (name === "game.running") return Promise.resolve(game);
      if (name === "game.banksDir") return Promise.resolve(path.join(folder, "Banks"));
      if (name === "editor.closeCaptureCopies") {
        calls.push("close copies");
        const own = (request as { games?: readonly GameProcess[] }).games;
        closeGames.push(own);
        // As the real one does: quits exactly the games it is given.
        for (const target of own ?? []) {
          const at = table.findIndex((each) => each.pid === target.pid && each.startedAt === target.startedAt);
          if (at >= 0) quits.push(String(table.splice(at, 1)[0]!.pid));
        }
        return Promise.resolve();
      }
      return Promise.reject(new Error(`no ${name}`));
    }) as Host["run"],
  };
  // Windows has no Unix sockets: a broker there listens on the named pipe production names for a cacheDir.
  const socketPath = process.platform === "win32" ? brokerPipePath(folder) : path.join(folder, "b.sock");
  // The broker's own log, without its timestamps.
  const brokerLog: string[] = [];
  const start = async (idleMs = 60_000, script?: string) => {
    const broker = await startEditorBroker({ host, socketPath, idleMs, holdPollMs: 10, log: (line) => brokerLog.push(line), ...(script ? { script } : {}) });
    if (broker) brokers.push(broker);
    return broker;
  };
  const maps: Record<string, string> = {};
  const map = async (name: string) => {
    const mapPath = path.join(folder, `${name}.SC2Map`);
    await mkdir(mapPath, { recursive: true });
    await writeFile(path.join(mapPath, "MapInfo"), writeMapInfo({ width: 96, height: 80, tilesetId: "Shakuras", fogType: "Dark", playableBounds: [20, 20, 76, 60], players: [] }));
    await writeFile(path.join(mapPath, "Triggers"), "<TriggerData/>");
    maps[name] = mapPath;
    return mapPath;
  };
  /** A map whose own script announces `xs` as its stops (as the fake tour reads them), with a MapScript.galaxy and data errors shown. */
  const ownMap = async (name: string, xs: readonly number[]) => {
    const mapPath = path.join(folder, `${name}.SC2Map`);
    await mkdir(mapPath, { recursive: true });
    await writeFile(path.join(mapPath, "MapInfo"), writeMapInfo({ width: 96, height: 80, tilesetId: "Shakuras", fogType: "Dark", playableBounds: [20, 20, 76, 60], players: [], hideErrorsDuringTest: false }));
    await writeFile(path.join(mapPath, "Triggers"), `<TriggerData>\n    <Root>\n    </Root>\n<!-- ${xs.map((x, i) => `exTourX[${i}] = ${x.toFixed(2)};`).join(" ")} -->\n</TriggerData>\n`);
    await writeFile(path.join(mapPath, "MapScript.galaxy"), OWN_MAP_SCRIPT);
    return mapPath;
  };
  /** A job that films `source` with its own script, which saves bank OwnBank. */
  const ownJob = (source: string, label: string, copy: Partial<Extract<CopyRecipe, { script: "own" }>> = {}, extra: Partial<Extract<CaptureJob, { kind: "capture" }>> = {}): Extract<CaptureJob, { kind: "capture" }> => ({
    kind: "capture",
    source,
    label,
    copy: { script: "own", bank: "OwnBank", ...copy },
    settings: { frameDigits: 2, width: 1600, quality: 85, startSeconds: 300, pressSpaceAfterSeconds: 30 },
    outputDir: path.join(folder, "out", label),
    ...extra,
  });
  const job = (source: string, label: string, xs: readonly number[], extra: Partial<Extract<CaptureJob, { kind: "capture" }>> = {}): Extract<CaptureJob, { kind: "capture" }> => ({
    kind: "capture",
    source,
    label,
    copy: { script: "generated", stops: xs.map((x) => [x, 30] as const) },
    settings: { frameDigits: 2, recordKeys: ["x", "y"], width: 1600, quality: 85, startSeconds: 300, pressSpaceAfterSeconds: 30 },
    outputDir: path.join(folder, "out", label),
    ...extra,
  });
  return { folder, cacheDir, host, socketPath, start, map, ownMap, job, ownJob, built, calls, holds, runnings, brokerLog, overlapped: () => overlapped, quitGame: () => (game = false), table, quits, closeGames, spawnGame };
}

/** A MapScript.galaxy as the Editor writes one, cut down to what a custom script is compiled into. */
const OWN_MAP_SCRIPT = `include "TriggerLibs/NativeLib"

void InitLibs () {
    libNtve_InitLib();
}

//--------------------------------------------------------------------------------------------------
// Map Initialization
//--------------------------------------------------------------------------------------------------
void InitMap () {
    InitLibs();
}
`;

/** Whether MapInfo has Hide Errors During Test Document on. */
const hidesErrors = (mapInfo: Buffer): boolean => hideErrorsDuringTest(mapInfo).equals(mapInfo);

/** A promise and the function that settles it. */
function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { opened, open };
}

/** Waits for `opened`, or rejects as the macOS tour does once the request's signal aborts. */
const heldUntil = (opened: Promise<void>, request: CaptureTourRequest): Promise<void> =>
  Promise.race([
    opened,
    new Promise<void>((_, reject) => {
      const stop = () => reject(new Error("the capture was cancelled"));
      if (request.signal?.aborted) stop();
      request.signal?.addEventListener("abort", stop);
    }),
  ]);

async function until(check: () => Promise<boolean> | boolean): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("timed out");
}

const queued = (socketPath: string, n: number) => async () => ((await editorBrokerStatus(socketPath))?.queue.length ?? 0) === n;

describe("the Editor Broker", () => {
  it("runs two clients' jobs one at a time, in arrival order, each on its own copy, and closes copies left open on start", async () => {
    const hold = gate();
    const t = await setup({ before: async (request) => (request.mapPath.includes("Alpha") ? hold.opened : undefined) });
    await t.start();
    const [alpha, beta] = [await t.map("Alpha"), await t.map("Beta")];
    const lines: string[] = [];
    const first = runCaptureJob(t.job(alpha, "a", [40]), { socketPath: t.socketPath, log: (line) => lines.push(line) });
    await until(() => t.calls.some((call) => call.startsWith("tour Alpha")));
    const second = runCaptureJob(t.job(beta, "b", [50]), { socketPath: t.socketPath });
    await until(queued(t.socketPath, 1));
    const status = await editorBrokerStatus(t.socketPath);
    expect(status?.running?.map((job) => job.source)).toEqual([alpha]);
    expect(status?.queue.map((job) => job.source)).toEqual([beta]);
    hold.open();

    const [a, b] = await Promise.all([first, second]);
    expect(t.overlapped()).toBe(false);
    expect(t.calls[0]).toBe("close copies");
    expect(t.calls.slice(1).map((call) => call.replace(/-\w+\.SC2Map$/, ""))).toEqual(["tour Alpha a", "tour Beta b"]);
    expect([a.frames, a.end, b.frames, b.end]).toEqual([1, "done", 1, "done"]);
    expect(lines).toContain("stop 1");
    // Each copy has its own name, in the capture maps folder, and a finished one is gone.
    expect(path.dirname(a.copy!)).toBe(path.join(t.cacheDir, "capture", "maps"));
    expect(a.copy).not.toBe(b.copy);
    expect(existsSync(a.copy!)).toBe(false);
  });

  it("keeps a copy the Editor still has open, and closes copies again before the next tour", async () => {
    let first = true;
    const t = await setup({ leftOpen: () => first });
    await t.start();
    const [alpha, beta] = [await t.map("Alpha"), await t.map("Beta")];
    const a = await runCaptureJob(t.job(alpha, "a", [40]), { socketPath: t.socketPath });
    first = false;
    const b = await runCaptureJob(t.job(beta, "b", [50]), { socketPath: t.socketPath });
    await runCaptureJob(t.job(beta, "c", [60]), { socketPath: t.socketPath });

    expect([a.end, a.leftOpen, b.leftOpen]).toEqual(["done", true, undefined]);
    // The host only closes a copy that is on disk.
    expect(existsSync(a.copy!)).toBe(true);
    expect(existsSync(b.copy!)).toBe(false);
    expect(t.calls.map((call) => call.replace(/-\w+\.SC2Map$/, ""))).toEqual(["close copies", "tour Alpha a", "close copies", "tour Beta b", "tour Beta c"]);
  });

  it("merges waiting jobs on the same map and lighting into one tour, and gives each job only its own frames", async () => {
    const hold = gate();
    const t = await setup({ before: async (request) => (request.mapPath.includes("Other") ? hold.opened : undefined) });
    await t.start();
    const [other, yard] = [await t.map("Other"), await t.map("Yard")];
    const blocker = runCaptureJob(t.job(other, "o", [40]), { socketPath: t.socketPath });
    await until(() => t.calls.some((call) => call.startsWith("tour Other")));
    const first = runCaptureJob(t.job(yard, "a", [41, 42]), { socketPath: t.socketPath });
    await until(queued(t.socketPath, 1));
    const lit = runCaptureJob(t.job(yard, "lit", [44], { copy: { script: "generated", stops: [[44, 30]], lighting: "Night" } }), { socketPath: t.socketPath });
    await until(queued(t.socketPath, 2));
    const second = runCaptureJob(t.job(yard, "b", [43]), { socketPath: t.socketPath });
    await until(queued(t.socketPath, 3));
    hold.open();
    const [, a, l, b] = await Promise.all([blocker, first, lit, second]);

    expect(t.calls.filter((call) => call.startsWith("tour Yard")).map((call) => call.replace(/-\w+\.SC2Map$/, ""))).toEqual(["tour Yard a", "tour Yard lit"]);
    expect([a.frames, b.frames, l.frames]).toEqual([2, 1, 1]);
    expect(a.copy).toBe(b.copy);
    const out = (label: string) => path.join(t.folder, "out", label);
    expect((await readdir(out("a"))).sort()).toEqual(["01.jpg", "02.jpg", "stops.txt"]);
    expect([await readFile(path.join(out("a"), "01.jpg"), "utf8"), await readFile(path.join(out("a"), "02.jpg"), "utf8")]).toEqual(["x=41.00", "x=42.00"]);
    expect((await readdir(out("b"))).sort()).toEqual(["01.jpg", "stops.txt"]);
    expect(await readFile(path.join(out("b"), "01.jpg"), "utf8")).toBe("x=43.00");
    expect(await readFile(path.join(out("b"), "stops.txt"), "utf8")).toBe("1 43.00 1.5\n");
    expect(await readFile(path.join(out("a"), "stops.txt"), "utf8")).toBe("1 41.00 1.5\n2 42.00 1.5\n");
  });

  it("asks the host to time a capture copy's frames against its tour's hold, and gives each merged job its own late stops", async () => {
    const hold = gate();
    // The merged tour's stops 2 and 3: a's second and b's first.
    const t = await setup({ late: [2, 3], before: async (request) => (request.mapPath.includes("Other") ? hold.opened : undefined) });
    await t.start();
    const [other, yard] = [await t.map("Other"), await t.map("Yard")];
    const blocker = runCaptureJob(t.job(other, "o", [40]), { socketPath: t.socketPath });
    await until(() => t.calls.some((call) => call.startsWith("tour Other")));
    const first = runCaptureJob(t.job(yard, "a", [41, 42]), { socketPath: t.socketPath });
    await until(queued(t.socketPath, 1));
    const second = runCaptureJob(t.job(yard, "b", [43]), { socketPath: t.socketPath });
    await until(queued(t.socketPath, 2));
    hold.open();
    const [, a, b] = await Promise.all([blocker, first, second]);

    expect(t.holds).toEqual([2.5, 2.5]);
    expect([a.late, b.late]).toEqual([[2], [1]]);
    expect([a.frames, b.frames]).toEqual([1, 0]);
    expect(await readdir(path.join(t.folder, "out", "a"))).toContain("01.jpg");
  });

  describe("a capture copy's recipe", () => {
    it("copies a map with its own script inside writeMap, hiding data errors, and watches the bank it names with no hold", async () => {
      const t = await setup();
      await t.start();
      const source = await t.ownMap("Clips", [12, 13]);
      const result = await runCaptureJob(t.ownJob(source, "clips"), { socketPath: t.socketPath });

      expect([result.frames, result.end]).toEqual([2, "done"]);
      const [copy] = t.built;
      expect(copy!.mapPath).toBe(result.copy);
      expect(path.dirname(copy!.mapPath)).toBe(path.join(t.cacheDir, "capture", "maps"));
      expect(copy!.existed).toBe(false);
      expect(copy!.bank).toBe("OwnBank");
      expect(hidesErrors(copy!.mapInfo)).toBe(true);
      // The map's own script runs, with only the script that says so added, and the host is asked to look for it.
      expect(copy!.triggers).toContain("exTourX[0] = 12.00;");
      for (const script of [copy!.triggers, copy!.mapScript]) {
        expect(script).toContain('lv_bank = BankLoad("OwnBank", 1);');
        expect(script).toContain('BankValueSetFromInt(lv_bank, "tour", "running", 1);');
      }
      expect(withoutCustomScriptInMapScript(copy!.mapScript!, "CaptureCopyRunning")).toBe(OWN_MAP_SCRIPT);
      expect(t.holds).toEqual([undefined]);
      expect(t.runnings).toEqual([30]);
      // The source is left as it was, and the finished copy is gone.
      expect(hidesErrors(await readFile(path.join(source, "MapInfo")))).toBe(false);
      expect(existsSync(result.copy!)).toBe(false);
    });

    it("films a map whose script has no place for the script that says it runs as it is, and doesn't ask the host to look for it", async () => {
      const t = await setup();
      await t.start();
      const source = await t.ownMap("Handmade", [12]);
      await writeFile(path.join(source, "MapScript.galaxy"), "void InitMap () {\n}\n");
      expect((await runCaptureJob(t.ownJob(source, "hand"), { socketPath: t.socketPath })).end).toBe("done");
      expect(t.built[0]!.mapScript).toBe("void InitMap () {\n}\n");
      expect(t.runnings).toEqual([undefined]);
    });

    it("sets a lighting and adds a custom script to an own script's copy, in Triggers and MapScript.galaxy, and keeps errors on screen when asked", async () => {
      const t = await setup();
      await t.start();
      const source = await t.ownMap("Clips", [12]);
      const customScript = { id: "TestScript", script: "void Test_Init () {\n}", init: "Test_Init" };
      await runCaptureJob(t.ownJob(source, "lit", { lighting: "Night", hideErrors: false, customScript }), { socketPath: t.socketPath });

      const [copy] = t.built;
      expect(hidesErrors(copy!.mapInfo)).toBe(false);
      expect(copy!.triggers).toContain('GameSetLighting("Night", 0.0);');
      expect(copy!.triggers).toContain('<Element Type="CustomScript" Id="TestScript">');
      expect(copy!.mapScript).toContain('GameSetLighting("Night", 0.0);');
      expect(copy!.mapScript).toContain("    Test_Init(); // TestScript");
      // The map's own script still announces its stops.
      expect(copy!.triggers).toContain("exTourX[0] = 12.00;");
    });

    it("hides data errors in a generated tour's copy unless asked not to, and adds its custom script beside the tour", async () => {
      const t = await setup();
      await t.start();
      // A map that shows data errors, so the first copy hiding them is the recipe's doing.
      const yard = await t.ownMap("Yard", []);
      await runCaptureJob(t.job(yard, "a", [40]), { socketPath: t.socketPath });
      const customScript = { id: "TestScript", script: "void Test_Init () {\n}", init: "Test_Init" };
      await runCaptureJob(t.job(yard, "b", [41], { copy: { script: "generated", stops: [[41, 30]], hideErrors: false, customScript } }), { socketPath: t.socketPath });

      expect(t.built.map((copy) => hidesErrors(copy.mapInfo))).toEqual([true, false]);
      expect(t.built.map((copy) => copy.bank)).toEqual(["ExTour", "ExTour"]);
      expect(t.built[1]!.triggers).toContain('<Element Type="CustomScript" Id="TestScript">');
      expect(t.built[1]!.triggers).toContain("exTourX[0] = 41.00;");
      expect(t.built[1]!.mapScript).toContain("    Test_Init(); // TestScript");
    });

    it("runs a map with its own script where it is with attach, making no copy, and refuses attach to a generated tour", async () => {
      const t = await setup();
      await t.start();
      const source = await t.ownMap("Sheet", [12]);
      const result = await runCaptureJob(t.ownJob(source, "sheet", {}, { attach: true }), { socketPath: t.socketPath });

      expect(result.copy).toBeUndefined();
      expect(t.built).toEqual([expect.objectContaining({ mapPath: source, bank: "OwnBank", existed: true, attach: true })]);
      await expect(runCaptureJob(t.job(source, "g", [40], { attach: true }), { socketPath: t.socketPath })).rejects.toThrow("attach watches a game already running its own script");
      // What only a copy could take is refused, not dropped, before anything runs.
      await expect(runCaptureJob(t.ownJob(source, "lit", { lighting: "Night", hideErrors: false }, { attach: true }), { socketPath: t.socketPath })).rejects.toThrow("attach makes no copy, so its recipe can't take lighting, hideErrors: false");
      expect(t.built).toHaveLength(1);
    });

    it("puts an own script's custom script in place of its own of the same id, in a map with no MapScript.galaxy, as an effect-tour batch is", async () => {
      const t = await setup();
      await t.start();
      const source = await t.ownMap("Batch", [12]);
      await rm(path.join(source, "MapScript.galaxy"));
      await writeFile(path.join(source, "Triggers"), withCustomScript(await readFile(path.join(source, "Triggers"), "utf8"), "FxTour", "void Fx_Init () {\n    // as made\n}", "Fx_Init"));
      await runCaptureJob(t.ownJob(source, "batch", { customScript: { id: "FxTour", script: "void Fx_Init () {\n    // this run's\n}", init: "Fx_Init" } }), { socketPath: t.socketPath });

      const [copy] = t.built;
      expect(copy!.triggers).toContain("// this run's");
      expect(copy!.triggers).not.toContain("// as made");
      expect(copy!.mapScript).toBeUndefined();
      // The batch's own map is left as it was made.
      expect(await readFile(path.join(source, "Triggers"), "utf8")).toContain("// as made");
    });

    it("never merges waiting jobs that run their own script", async () => {
      const hold = gate();
      const t = await setup({ before: async (request) => (request.mapPath.includes("Other") ? hold.opened : undefined) });
      await t.start();
      const [other, clips] = [await t.map("Other"), await t.ownMap("Clips", [12])];
      const blocker = runCaptureJob(t.job(other, "o", [40]), { socketPath: t.socketPath });
      await until(() => t.calls.some((call) => call.startsWith("tour Other")));
      const first = runCaptureJob(t.ownJob(clips, "a"), { socketPath: t.socketPath });
      await until(queued(t.socketPath, 1));
      const second = runCaptureJob(t.ownJob(clips, "b"), { socketPath: t.socketPath });
      await until(queued(t.socketPath, 2));
      hold.open();
      const [, a, b] = await Promise.all([blocker, first, second]);

      expect(t.calls.filter((call) => call.startsWith("tour Clips")).map((call) => call.replace(/-\w+\.SC2Map$/, ""))).toEqual(["tour Clips a", "tour Clips b"]);
      expect([a.frames, b.frames]).toEqual([1, 1]);
      expect(a.copy).not.toBe(b.copy);
    });
  });

  it("closes the copies after a failing job, reports it in the status, and runs the next", async () => {
    const t = await setup({
      before: async (request) => {
        if (request.mapPath.includes("Broken")) throw new Error("the Editor never opened it");
      },
    });
    await t.start();
    const [broken, fine] = [await t.map("Broken"), await t.map("Fine")];
    const failing = runCaptureJob(t.job(broken, "x", [40]), { socketPath: t.socketPath });
    const next = runCaptureJob(t.job(fine, "y", [40]), { socketPath: t.socketPath });
    await expect(failing).rejects.toThrow("the Editor never opened it");
    expect((await next).end).toBe("done");
    expect(t.calls.map((call) => call.replace(/ \w+-\w+\.SC2Map$/, ""))).toEqual(["close copies", "tour Broken", "close copies", "tour Fine"]);
    expect((await editorBrokerStatus(t.socketPath))?.lastError?.message).toContain("the Editor never opened it");
  });

  it("drops a waiting job whose client went away, and cancels a running one, then closes its copies and runs the next", async () => {
    const hold = gate();
    const t = await setup({ before: async (request) => (request.mapPath.includes("Alpha") ? heldUntil(hold.opened, request) : undefined) });
    await t.start();
    const [alpha, beta] = [await t.map("Alpha"), await t.map("Beta")];
    const running = new AbortController();
    const first = runCaptureJob(t.job(alpha, "a", [40]), { socketPath: t.socketPath, signal: running.signal });
    await until(() => t.calls.some((call) => call.startsWith("tour Alpha")));
    const waiting = new AbortController();
    const dropped = runCaptureJob(t.job(beta, "b", [40]), { socketPath: t.socketPath, signal: waiting.signal });
    await until(queued(t.socketPath, 1));
    waiting.abort();
    await expect(dropped).rejects.toThrow();
    await until(queued(t.socketPath, 0));
    running.abort();
    await expect(first).rejects.toThrow();
    await until(async () => (await editorBrokerStatus(t.socketPath))?.running === null);
    expect(t.calls.filter((call) => call.startsWith("tour"))).toHaveLength(1);
    // Stopped before its frames, its copies closed as after a failure; and no error to report.
    expect(existsSync(path.join(t.folder, "out", "a", "01.jpg"))).toBe(false);
    expect(t.calls.at(-1)).toBe("close copies");
    expect((await editorBrokerStatus(t.socketPath))?.lastError).toBeNull();
    const next = await runCaptureJob(t.job(await t.map("Gamma"), "c", [40]), { socketPath: t.socketPath });
    expect(next.end).toBe("done");
  });

  it("runs a merged tour on while any of its clients is still there", async () => {
    const hold = gate();
    const t = await setup({ before: async (request) => (request.mapPath.includes("Other") || request.mapPath.includes("Yard") ? heldUntil(hold.opened, request) : undefined) });
    await t.start();
    const [other, yard] = [await t.map("Other"), await t.map("Yard")];
    const blocker = runCaptureJob(t.job(other, "o", [40]), { socketPath: t.socketPath });
    await until(() => t.calls.some((call) => call.startsWith("tour Other")));
    const leaving = new AbortController();
    const gone = runCaptureJob(t.job(yard, "a", [41]), { socketPath: t.socketPath, signal: leaving.signal });
    await until(queued(t.socketPath, 1));
    const staying = runCaptureJob(t.job(yard, "b", [42]), { socketPath: t.socketPath });
    await until(queued(t.socketPath, 2));
    hold.open();
    await blocker;
    await until(async () => (await editorBrokerStatus(t.socketPath))?.running?.length === 2);
    leaving.abort();
    await expect(gone).rejects.toThrow();
    expect((await staying).frames).toBe(1);
    expect(t.brokerLog.some((line) => line.includes("but the tour runs on"))).toBe(true);
  });

  // 2026-11-20: a log of "queued" then "running" in the same second read as two jobs running at
  // once, since nothing said the first had ended; and a job's failure had none of its progress.
  it("logs each job's end before the next one runs, its progress lines, and a running job cancelled when its client hangs up", async () => {
    const hold = gate();
    const t = await setup({
      before: async (request) => {
        if (request.mapPath.includes("Alpha")) await heldUntil(hold.opened, request);
        if (request.mapPath.includes("Broken")) {
          request.log?.("closing a stale copy");
          throw new Error("the Editor never opened it");
        }
      },
    });
    await t.start();
    const [alpha, beta, broken] = [await t.map("Alpha"), await t.map("Beta"), await t.map("Broken")];
    const hangUp = new AbortController();
    const first = runCaptureJob(t.job(alpha, "a", [40]), { socketPath: t.socketPath, signal: hangUp.signal });
    await until(() => t.calls.some((call) => call.startsWith("tour Alpha")));
    const second = runCaptureJob(t.job(beta, "b", [50, 51]), { socketPath: t.socketPath });
    // Its rejection is expected from the start: Beta isn't held, so it can fail before the hang-up is logged.
    const third = expect(runCaptureJob(t.job(broken, "x", [40]), { socketPath: t.socketPath })).rejects.toThrow("the Editor never opened it");
    await until(queued(t.socketPath, 2));
    hangUp.abort();
    await expect(first).rejects.toThrow();
    await until(() => t.brokerLog.some((line) => line.includes("hung up")));
    hold.open();
    await second;
    await third;

    const ids = t.brokerLog.flatMap((line) => /^job (\w+) queued/.exec(line)?.[1] ?? []);
    expect(ids).toHaveLength(3);
    const [a, b, x] = ids as [string, string, string];
    const at = (line: string) => t.brokerLog.indexOf(line);
    expect(t.brokerLog).toContain(`job ${a} running; its client hung up, so it is cancelled`);
    expect(at(`cancelled ${a}: the capture was cancelled`)).toBeGreaterThan(-1);
    expect(at(`cancelled ${a}: the capture was cancelled`)).toBeLessThan(at(`running ${b}`));
    expect(t.brokerLog).toContain(`${b}: stop 2`);
    expect(at(`done ${b}: 2 frames, done`)).toBeLessThan(at(`running ${x}`));
    expect(t.brokerLog).toContain(`${x}: closing a stale copy`);
    expect(t.brokerLog).toContain(`failed ${x}: the Editor never opened it`);
  });

  it("names the checkout it was built from in its status, and a client from another checkout hears so", async () => {
    const t = await setup();
    const elsewhere = "/repos/other-worktree/packages/core/dist/cli/editor-broker.js";
    await t.start(60_000, elsewhere);
    expect((await editorBrokerStatus(t.socketPath))?.script).toBe(elsewhere);
    expect(t.brokerLog[0]).toContain(`from ${elsewhere}`);
    const lines: string[] = [];
    const mine = "/repos/this-worktree/packages/core/dist/cli/editor-broker.js";
    await runCaptureJob(t.job(await t.map("Alpha"), "a", [40]), { socketPath: t.socketPath, script: mine, log: (line) => lines.push(line) });
    expect(lines[0]).toMatch(new RegExp(`^The Editor Broker running \\(pid \\d+\\) was built from ${elsewhere}, not ${mine}`));
    // The same checkout's broker says nothing.
    const quiet: string[] = [];
    await runCaptureJob(t.job(await t.map("Beta"), "b", [40]), { socketPath: t.socketPath, script: elsewhere, log: (line) => quiet.push(line) });
    expect(quiet.some((line) => line.includes("built from"))).toBe(false);
  });

  it("runs an Editor action in the queue, after the capture before it", async () => {
    const hold = gate();
    const t = await setup({ before: async (request) => (request.mapPath.includes("Alpha") ? heldUntil(hold.opened, request) : undefined) });
    await t.start();
    const [alpha, drift] = [await t.map("Alpha"), await t.map("Drift")];
    const tour = runCaptureJob(t.job(alpha, "a", [40]), { socketPath: t.socketPath });
    await until(() => t.calls.some((call) => call.startsWith("tour Alpha")));
    const save = runEditorJob({ kind: "editor", action: "editor.save", source: drift }, { socketPath: t.socketPath });
    await until(queued(t.socketPath, 1));
    expect((await editorBrokerStatus(t.socketPath))?.queue).toEqual([expect.objectContaining({ kind: "editor", action: "editor.save", source: drift })]);
    hold.open();
    await Promise.all([tour, save]);
    expect(t.overlapped()).toBe(false);
    expect(t.calls.filter((call) => call !== "close copies").map((call) => call.replace(/ a-\w+\.SC2Map$/, ""))).toEqual(["tour Alpha", "editor.save Drift.SC2Map"]);
  });

  it("refuses an ifIdle Editor action at once while a capture runs, saying which, and queues nothing", async () => {
    const hold = gate();
    const t = await setup({ before: async (request) => heldUntil(hold.opened, request) });
    await t.start();
    const [alpha, mission] = [await t.map("Alpha"), await t.map("Mission")];
    const tour = runCaptureJob(t.job(alpha, "a", [40]), { socketPath: t.socketPath });
    await until(() => t.calls.some((call) => call.startsWith("tour Alpha")));
    const refused = runEditorJob({ kind: "editor", action: "editor.testDocument", source: mission, ifIdle: true }, { socketPath: t.socketPath });
    await expect(refused).rejects.toBeInstanceOf(EditorBusyError);
    await expect(refused).rejects.toThrow(/capture job \w+ of Alpha\.SC2Map is running/);
    expect((await editorBrokerStatus(t.socketPath))?.queue).toEqual([]);
    hold.open();
    await tour;
    expect(t.calls.some((call) => call.startsWith("editor.testDocument"))).toBe(false);
  });

  it("has test_mission's Test Document wait for a running capture, not hand the click to the author", async () => {
    const hold = gate();
    const t = await setup({ before: async (request) => heldUntil(hold.opened, request) });
    // On the socket under the host's cacheDir, where runEditorAction and runBrokeredCapture look.
    const socketPath = brokerSocketPath(t.cacheDir);
    const broker = await startEditorBroker({ host: t.host, socketPath, holdPollMs: 10 });
    brokers.push(broker!);
    const tour = runCaptureJob(t.job(await t.map("Alpha"), "a", [40]), { socketPath });
    await until(() => t.calls.some((call) => call.startsWith("tour Alpha")));
    const handoff = await testInGame(t.host, await t.map("Mission"), 30);
    expect(handoff.automated).toEqual([]);
    expect(handoff.reason).toMatch(/^The Editor is busy .*capture job \w+ of Alpha\.SC2Map is running/);
    expect(handoff.steps).toEqual(["Wait for the Editor to be free, then ask for the test again."]);
    hold.open();
    await tour;
    // Free again, it runs Test Document through the broker.
    expect((await testInGame(t.host, await t.map("Mission"), 30)).automated[0]).toContain("ran Test Document");
    expect(t.calls).toContain("editor.testDocument Mission.SC2Map");
  });

  it("holds the queue after a Test Document until its game quits, and refuses another test meanwhile", async () => {
    const t = await setup();
    await t.start();
    const [mission, alpha] = [await t.map("Mission"), await t.map("Alpha")];
    await runEditorJob({ kind: "editor", action: "editor.testDocument", source: mission, ifIdle: true }, { socketPath: t.socketPath });
    const tour = runCaptureJob(t.job(alpha, "a", [40]), { socketPath: t.socketPath });
    await until(queued(t.socketPath, 1));
    const status = await editorBrokerStatus(t.socketPath);
    expect(status?.running).toEqual([expect.objectContaining({ action: "editor.testDocument", holding: true })]);
    await expect(runEditorJob({ kind: "editor", action: "editor.testDocument", source: mission, ifIdle: true }, { socketPath: t.socketPath })).rejects.toThrow(/still running; quit it first, 1 more waiting/);
    expect(t.calls.some((call) => call.startsWith("tour"))).toBe(false);
    t.quitGame();
    expect((await tour).end).toBe("done");
    expect(t.brokerLog.some((line) => line.endsWith("the test game quit"))).toBe(true);
  });

  it("snapshots the Banks folder before a Test Document and records what the game changed once it quits", async () => {
    const t = await setup();
    await t.start();
    const banks = path.join(t.folder, "Banks");
    await mkdir(banks, { recursive: true });
    await writeFile(path.join(banks, "Kept.SC2Bank"), '<Bank><Section name="S"><Key name="a"><Value int="1"/></Key></Section></Bank>');
    await runEditorJob({ kind: "editor", action: "editor.testDocument", source: await t.map("Mission"), ifIdle: true }, { socketPath: t.socketPath });
    // The game saves a key while it runs.
    await writeFile(path.join(banks, "Kept.SC2Bank"), '<Bank><Section name="S"><Key name="a"><Value int="2"/></Key></Section></Bank>');
    expect((await bankRuns(t.cacheDir))[0]?.state).toBe("running");
    t.quitGame();
    await until(async () => (await bankRuns(t.cacheDir))[0]?.state === "finished");
    const [run] = await bankRuns(t.cacheDir);
    expect(run!.changes).toEqual([{ bank: "Kept.SC2Bank", status: "changed", sections: [{ section: "S", status: "changed", keys: [{ key: "a", status: "changed", before: 'int="1"', after: 'int="2"' }] }] }]);
  });

  it("plays a Test Document on a bank fixture, then puts the author's banks back when the game quits", async () => {
    const t = await setup();
    await t.start();
    const banks = path.join(t.folder, "Banks");
    const bankText = (value: number) => `<Bank><Section name="S"><Key name="a"><Value int="${value}"/></Key></Section></Bank>`;
    await mkdir(banks, { recursive: true });
    await writeFile(path.join(banks, "Kept.SC2Bank"), bankText(1));
    const fixture = path.join(t.folder, "fixture");
    await mkdir(fixture, { recursive: true });
    await writeFile(path.join(fixture, "Kept.SC2Bank"), bankText(50));
    await runEditorJob({ kind: "editor", action: "editor.testDocument", source: await t.map("Mission"), ifIdle: true, bankFixture: { name: "after-two", dir: fixture } }, { socketPath: t.socketPath });
    // The game starts on the fixture's banks and saves a key.
    expect(await readFile(path.join(banks, "Kept.SC2Bank"), "utf8")).toBe(bankText(50));
    await writeFile(path.join(banks, "Kept.SC2Bank"), bankText(51));
    t.quitGame();
    await until(async () => (await bankRuns(t.cacheDir))[0]?.state === "finished");
    expect(await readFile(path.join(banks, "Kept.SC2Bank"), "utf8")).toBe(bankText(1));
    const [run] = await bankRuns(t.cacheDir);
    expect(run!.changes.map((change) => change.resolution)).toEqual(["rolled-back"]);
  });

  it("puts the author's banks back when the Test Document fails, and won't start another test while they aren't back", async () => {
    const t = await setup();
    await t.start();
    const banks = path.join(t.folder, "Banks");
    await mkdir(banks, { recursive: true });
    await writeFile(path.join(banks, "Kept.SC2Bank"), '<Bank><Section name="S"><Key name="a"><Value int="1"/></Key></Section></Bank>');
    const fixture = path.join(t.folder, "fixture");
    await mkdir(fixture, { recursive: true });
    await writeFile(path.join(fixture, "Fixture.SC2Bank"), '<Bank><Section name="S"><Key name="a"><Value int="9"/></Key></Section></Bank>');
    const mission = await t.map("Mission");
    const original = t.host.run;
    t.host.run = ((name: string, request: never) => (name === "editor.testDocument" ? Promise.reject(new Error("Editor not found")) : original(name as never, request))) as Host["run"];
    await expect(runEditorJob({ kind: "editor", action: "editor.testDocument", source: mission, ifIdle: true, bankFixture: { name: "f", dir: fixture } }, { socketPath: t.socketPath })).rejects.toThrow(/Editor not found/);
    expect(existsSync(path.join(banks, "Fixture.SC2Bank"))).toBe(false);
    expect(await bankRuns(t.cacheDir)).toEqual([]);
    // A fixture without a bank is refused before any game, and leaves the folder alone.
    t.host.run = original;
    const empty = path.join(t.folder, "empty");
    await mkdir(empty, { recursive: true });
    await expect(runEditorJob({ kind: "editor", action: "editor.testDocument", source: mission, ifIdle: true, bankFixture: { name: "e", dir: empty } }, { socketPath: t.socketPath })).rejects.toThrow(/holds no .SC2Bank files/);
    expect(t.calls).not.toContain("editor.testDocument Mission.SC2Map");
  });

  describe("owning the games it starts", () => {
    const testDocument = (t: Awaited<ReturnType<typeof setup>>, source: string) => runEditorJob({ kind: "editor", action: "editor.testDocument", source, ifIdle: true }, { socketPath: t.socketPath });

    it("quits the game a capture started, by its pid and start time, once the job is done", async () => {
      const t = await setup({ processes: true });
      await t.start();
      const result = await runCaptureJob(t.job(await t.map("Alpha"), "a", [40]), { socketPath: t.socketPath });
      expect(result.end).toBe("done");
      // The result names the game it ran and when it began, which is how its GameLogs are found.
      expect(result.games?.map((game) => game.pid)).toEqual([500]);
      expect(Date.parse(result.startedAt!)).not.toBeNaN();
      expect(t.quits).toEqual(["500"]);
      expect(t.table).toEqual([]);
      expect((await editorBrokerStatus(t.socketPath))?.games).toEqual([]);
    });

    it("quits the game a failed capture left running, through closing its copies", async () => {
      const t = await setup({ processes: true, before: async () => Promise.reject(new Error("the tour failed")) });
      await t.start();
      await expect(runCaptureJob(t.job(await t.map("Alpha"), "a", [40]), { socketPath: t.socketPath })).rejects.toThrow("the tour failed");
      expect(t.closeGames.at(-1)).toEqual([expect.objectContaining({ pid: 500 })]);
      expect(t.quits).toEqual(["500"]);
    });

    it("refuses a capture while a game it didn't start runs, and leaves that game running", async () => {
      const t = await setup({ processes: true });
      await t.start();
      const foreign = t.spawnGame();
      await expect(runCaptureJob(t.job(await t.map("Alpha"), "a", [40]), { socketPath: t.socketPath })).rejects.toThrow(FOREIGN_GAME_REFUSAL);
      expect(t.table).toEqual([foreign]);
      expect(t.quits).toEqual([]);
    });

    it("hands quitOtherGames on to the host, which quits the game it didn't start and captures", async () => {
      const t = await setup({ processes: true });
      await t.start();
      const foreign = t.spawnGame();
      const base = t.job(await t.map("Alpha"), "a", [40]);
      const result = await runCaptureJob({ ...base, settings: { ...base.settings, quitOtherGames: true } }, { socketPath: t.socketPath });
      expect(result.end).toBe("done");
      expect(t.quits).toEqual([`other ${foreign.pid}`, String(foreign.pid + 1)]);
      expect(t.table).toEqual([]);
    });

    it("records a Test Document's game as the author's, holds the queue for it, and never quits it", async () => {
      const t = await setup({ processes: true });
      await t.start();
      const [mission, alpha] = [await t.map("Mission"), await t.map("Alpha")];
      await testDocument(t, mission);
      expect((await editorBrokerStatus(t.socketPath))?.games).toEqual([expect.objectContaining({ pid: 500, owner: "author" })]);
      const tour = runCaptureJob(t.job(alpha, "a", [40]), { socketPath: t.socketPath });
      await until(queued(t.socketPath, 1));
      expect(t.calls.some((call) => call.startsWith("tour"))).toBe(false);
      // The author's game quits by their own hand: only then does the capture run.
      t.table.length = 0;
      expect((await tour).end).toBe("done");
      expect(t.quits).toEqual(["501"]);
    });

    it("quits the test game the queue is held for when a waiting capture says quitOtherGames, and logs it", async () => {
      const t = await setup({ processes: true });
      await t.start();
      const [mission, alpha] = [await t.map("Mission"), await t.map("Alpha")];
      await testDocument(t, mission);
      const base = t.job(alpha, "a", [40]);
      const result = await runCaptureJob({ ...base, settings: { ...base.settings, quitOtherGames: true } }, { socketPath: t.socketPath });
      expect(result.end).toBe("done");
      // The author's game first, for the hold; then the capture's own, once it is done.
      expect(t.quits).toEqual(["500", "501"]);
      expect(t.brokerLog.some((line) => /quitting game 500, the author's test game the queue is held for, for job \w+ \(quitOtherGames\)/.test(line))).toBe(true);
      expect(t.brokerLog.some((line) => line.endsWith("the test game quit"))).toBe(true);
    });

    it("records what the author's game changed in the banks once that game, and not just any, quits", async () => {
      const t = await setup({ processes: true });
      await t.start();
      const banks = path.join(t.folder, "Banks");
      await mkdir(banks, { recursive: true });
      await writeFile(path.join(banks, "Kept.SC2Bank"), '<Bank><Section name="S"><Key name="a"><Value int="1"/></Key></Section></Bank>');
      await testDocument(t, await t.map("Mission"));
      await writeFile(path.join(banks, "Kept.SC2Bank"), '<Bank><Section name="S"><Key name="a"><Value int="2"/></Key></Section></Bank>');
      expect((await bankRuns(t.cacheDir))[0]?.state).toBe("running");
      t.table.length = 0;
      await until(async () => (await bankRuns(t.cacheDir))[0]?.state === "finished");
      expect((await bankRuns(t.cacheDir))[0]!.changes.map((change) => change.bank)).toEqual(["Kept.SC2Bank"]);
    });

    it("doesn't trust a recorded game whose pid now belongs to another process", async () => {
      // The tour's game exits and another process takes its pid before the broker quits it.
      let swap = () => undefined as void;
      const t = await setup({
        processes: true,
        before: async () => {
          swap();
          throw new Error("the tour failed");
        },
      });
      swap = () => {
        t.table.length = 0;
        t.table.push({ pid: 500, startedAt: "someone-else" });
      };
      await t.start();
      await expect(runCaptureJob(t.job(await t.map("Alpha"), "a", [40]), { socketPath: t.socketPath })).rejects.toThrow("the tour failed");
      expect(t.quits).toEqual([]);
      expect(t.table).toEqual([{ pid: 500, startedAt: "someone-else" }]);
    });
  });

  describe("a broker of another protocol", () => {
    /** A broker from an older build on the socket: it refuses `refusals` jobs as every protocol does, then exits. */
    const oldBroker = (socketPath: string, refusals = 1) =>
      new Promise<net.Server>((resolve) => {
        let left = refusals;
        const server = net.createServer((socket) => {
          socket.on("error", () => undefined);
          socket.once("data", () => {
            socket.end(`${JSON.stringify({ type: "failed", message: "The Editor Broker running (pid 4242) speaks protocol 5, not 6: let it idle out, or stop it" })}\n`);
            if (--left === 0) server.close();
          });
        });
        server.listen(socketPath, () => resolve(server));
      });

    it("refuses the job at once", async () => {
      const t = await setup();
      const server = await oldBroker(t.socketPath);
      await expect(runCaptureJob(t.job(await t.map("Alpha"), "a", [40]), { socketPath: t.socketPath })).rejects.toThrow(/speaks protocol 5, not 6/);
      server.close();
    });

    it("is waited out by a quitOtherGames job, never stopped, and the job runs on the broker started after it", async () => {
      const t = await setup();
      await oldBroker(t.socketPath, 2);
      const base = t.job(await t.map("Alpha"), "a", [40]);
      const log: string[] = [];
      const result = await runCaptureJob({ ...base, settings: { ...base.settings, quitOtherGames: true } }, { socketPath: t.socketPath, start: () => t.start(), otherProtocolRetryMs: 20, log: (line) => log.push(line) });
      expect(result.end).toBe("done");
      expect(log.filter((line) => line.includes("Waiting for it to idle out (quitOtherGames)"))).toHaveLength(1);
    });
  });

  it("is started by the first client when none answers, once for two clients at once, and exits after the idle timeout", async () => {
    const t = await setup();
    const [alpha, beta] = [await t.map("Alpha"), await t.map("Beta")];
    let started = 0;
    const start = async () => {
      if (await t.start(200)) started++;
    };
    const [a, b] = await Promise.all([runCaptureJob(t.job(alpha, "a", [40]), { socketPath: t.socketPath, start }), runCaptureJob(t.job(beta, "b", [40]), { socketPath: t.socketPath, start })]);
    expect([a.end, b.end]).toEqual(["done", "done"]);
    expect(started).toBe(1);
    expect(t.overlapped()).toBe(false);
    expect(t.calls.filter((call) => call === "close copies")).toHaveLength(1);
    expect(await editorBrokerStatus(t.socketPath)).not.toBeNull();
    await brokers[0]!.closed;
    expect(await editorBrokerStatus(t.socketPath)).toBeNull();
  });

  // A named pipe goes away with the process that listened on it, so Windows has no socket file to take over.
  it.skipIf(process.platform === "win32")("takes over a socket a dead broker left behind", async () => {
    const t = await setup();
    const first = await t.start();
    await first!.close();
    // A crashed broker leaves its socket file; stand one in for it.
    await writeFile(t.socketPath, "");
    expect(await t.start()).not.toBeNull();
    expect(await editorBrokerStatus(t.socketPath)).not.toBeNull();
  });

  it("puts the socket under cacheDir, or in the temp folder when that path is too long for a socket", () => {
    expect(brokerUnixSocketPath("/Users/me/Library/Caches/sc2-adjutant", "/tmp")).toBe("/Users/me/Library/Caches/sc2-adjutant/editor-broker.sock");
    const long = brokerUnixSocketPath(`/x/${"a".repeat(120)}`, "/tmp");
    expect(long).toMatch(/^\/tmp\/sc2-adjutant-broker-[0-9a-f]{16}\.sock$/);
    expect(long).toBe(brokerUnixSocketPath(`/x/${"a".repeat(120)}`, "/tmp"));
    expect(brokerSocketPath("/Users/me/Library/Caches/sc2-adjutant", "darwin")).toBe(brokerUnixSocketPath("/Users/me/Library/Caches/sc2-adjutant"));
  });

  it("listens on Windows on a named pipe named for cacheDir, the same however the folder is spelled", () => {
    const pipe = brokerPipePath("C:\\Users\\me\\AppData\\Local\\sc2-adjutant");
    expect(pipe).toMatch(/^\\\\\.\\pipe\\sc2-adjutant-editor-broker-[0-9a-f]{16}$/);
    expect(brokerPipePath("c:/users/ME/AppData/Local/sc2-adjutant/")).toBe(pipe);
    expect(brokerPipePath("C:\\Users\\me\\AppData\\Local\\other")).not.toBe(pipe);
    expect(brokerSocketPath("C:\\Users\\me\\AppData\\Local\\sc2-adjutant", "win32")).toBe(pipe);
  });
});
