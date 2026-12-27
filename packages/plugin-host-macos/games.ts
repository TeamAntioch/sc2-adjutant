// Reading and driving the game's processes on the Mac, for the capture's game ownership (the
// logic, shared with the Windows adapter, is core's game-ownership.ts).

import { execFile } from "node:child_process";
import { promisify } from "node:util";

import type { GameProcess, GameSystem } from "@team-antioch/sc2-adjutant/plugin-sdk";

const run = promisify(execFile);

/** The game processes in `ps -axww -o pid=,lstart=,command=` output: the start time is `lstart`'s, as printed, and only compared; the command is kept for the log. */
export function parseGames(output: string): GameProcess[] {
  const games: GameProcess[] = [];
  for (const line of output.split("\n")) {
    const match = /^\s*(\d+)\s+(\w{3} \w{3}\s+\d+ \d\d:\d\d:\d\d \d{4})\s+(.*)$/.exec(line);
    // The same test pgrep made: the game's executable inside its bundle, followed by its arguments.
    if (match && match[3]!.includes("MacOS/SC2 ")) games.push({ pid: Number(match[1]), startedAt: match[2]!, command: match[3]!.trim() });
  }
  return games;
}

/**
 * The real machine: `ps`, and SIGKILL on a game's pid. It has no graceful quit. The game's own Quit
 * menu item works in the background, but opens a Confirm Exit dialog that ignored Return, Y, Space
 * and a click sent to its process there (2026-12-27); bringing the game forward for Cmd+Option+Q and Y took the
 * author's focus twice, and all but 6 of 426 games were killed 20 s later anyway.
 */
export const macSystem: GameSystem = {
  async list() {
    const { stdout } = await run("ps", ["-axww", "-o", "pid=,lstart=,command="], { env: { ...process.env, LC_ALL: "C" }, maxBuffer: 16 * 1024 * 1024 });
    return parseGames(stdout);
  },
  async kill(pid) {
    process.kill(pid, "SIGKILL");
  },
  sleep: (seconds) => new Promise((resolve) => setTimeout(resolve, seconds * 1000)),
};
