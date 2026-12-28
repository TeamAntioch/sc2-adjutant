// Reading and driving the game's processes on the Mac, for the capture's game ownership (the
// logic, shared with the Windows adapter, is core's game-ownership.ts).

import { execFile } from "node:child_process";
import { promisify } from "node:util";

import type { GameProcess, GameSystem } from "@team-antioch/sc2-adjutant/plugin-sdk";

const run = promisify(execFile);

/**
 * The processes running the program `name`, in `ps -axww -o pid=,lstart=,ucomm=,command=` output. The
 * program's own name (`ucomm`) decides, not the command alone: a shell command that only mentions
 * the game's path, such as a script waiting for the game to quit, was taken for a game and refused
 * three captures (2026-12-28), and `quitOtherGames` would have killed it.
 */
function running(output: string, name: string): (GameProcess & { readonly command: string })[] {
  const line = new RegExp(`^\\s*(\\d+)\\s+(\\w{3} \\w{3}\\s+\\d+ \\d\\d:\\d\\d:\\d\\d \\d{4})\\s+${name}\\s+(/.*)$`);
  return output.split("\n").flatMap((each) => {
    const match = line.exec(each);
    return match ? [{ pid: Number(match[1]), startedAt: match[2]!, command: match[3]!.trim() }] : [];
  });
}

/** The game processes in that output: the start time is `lstart`'s, as printed, and only compared; the command is kept for the log. */
export const parseGames = (output: string): GameProcess[] =>
  // The game's executable inside its bundle, followed by its arguments.
  running(output, "SC2").filter((each) => `${each.command} `.includes(".app/Contents/MacOS/SC2 "));

/**
 * Whether `ps` output in parseGames' format shows the game's sign-in browser, started since the game
 * was. The game opens it only for Battle.net's sign-in page, and only one that started after it is
 * its own: the Editor has the same browser.
 */
export const showsSignIn = (output: string, game: GameProcess): boolean =>
  running(output, "BlizzardBrowser").some(
    (each) => each.command.includes("/BlizzardBrowser.app/Contents/MacOS/BlizzardBrowser") && Date.parse(each.startedAt) >= Date.parse(game.startedAt),
  );

/** Every process, with its start time, program name and command, as parseGames reads them. */
const processes = async (): Promise<string> =>
  (await run("ps", ["-axww", "-o", "pid=,lstart=,ucomm=,command="], { env: { ...process.env, LC_ALL: "C" }, maxBuffer: 16 * 1024 * 1024 })).stdout;

/** Whether this game has Battle.net's sign-in page open (showsSignIn). */
export const askedToSignIn = async (game: GameProcess): Promise<boolean> => showsSignIn(await processes(), game);

/**
 * The real machine: `ps`, and SIGKILL on a game's pid. It has no graceful quit. The game's own Quit
 * menu item works in the background, but opens a Confirm Exit dialog that ignored Return, Y, Space
 * and a click sent to its process there (2026-12-27); bringing the game forward for Cmd+Option+Q and Y took the
 * author's focus twice, and all but 6 of 426 games were killed 20 s later anyway.
 */
export const macSystem: GameSystem = {
  async list() {
    return parseGames(await processes());
  },
  async kill(pid) {
    process.kill(pid, "SIGKILL");
  },
  sleep: (seconds) => new Promise((resolve) => setTimeout(resolve, seconds * 1000)),
};
