// Keeping the author's app in front while a capture drives the Editor and the game. A capture
// presses window buttons through Accessibility, which works on an app in the background. What still
// brings an app forward is handed back: the game does it itself, several times as it starts
// (three in 13 s, seen 2026-12-27), and so do the menu clicks and keys a capture falls back on.

import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);
const osascript = async (script: string, args: readonly string[] = []): Promise<string> =>
  (await run("osascript", ["-e", script, ...args], { timeout: 15_000, killSignal: "SIGKILL" })).stdout.trim();

/** Prints the frontmost process's id. */
const FRONT_PID = `tell application "System Events" to return unix id of first process whose frontmost is true`;

/**
 * Brings the process argv[1] forward again, but only from the Editor or the game: anything else in
 * front is where the author went meanwhile, and stays.
 */
const RETURN_TO = `
on run argv
  tell application "System Events"
    set frontApp to first process whose frontmost is true
    if name of frontApp is not in {"StarCraft II Editor", "SC2"} then return "kept"
    if unix id of frontApp is ((item 1 of argv) as integer) then return "kept"
    set frontmost of (first process whose unix id is ((item 1 of argv) as integer)) to true
    return "returned"
  end tell
end run`;

/** Runs something that brings the Editor or the game forward, then gives the front back to the app that had it. */
export async function returningFocus<T>(action: () => Promise<T>): Promise<T> {
  const front = await osascript(FRONT_PID).catch(() => "");
  try {
    return await action();
  } finally {
    if (front) await osascript(RETURN_TO, [front]).catch(() => "");
  }
}

/**
 * focus-guard <seconds> <hold>: until its standard input closes, or <seconds> pass, gives the front back whenever the
 * game or the Editor takes it, to the last other app that had it. The line "game" on its input lets the
 * Editor be from then on. An author who starts in the Editor keeps it: it's then the app the front
 * goes back to. <hold> is how long the app may keep the front each time, in seconds, for a menu
 * click that needs it, until the line "back" on its input says the click is done. Sets AXFrontmost,
 * since macOS refuses `activate` from the background. Prints a line each time.
 */
export const FOCUS_GUARD_SWIFT = `import AppKit
import ApplicationServices

setbuf(stdout, nil)
var hold = CommandLine.arguments.count > 2 ? Double(CommandLine.arguments[2]) ?? 0 : 0
let deadline = Date().addingTimeInterval(Double(CommandLine.arguments[1]) ?? 120)
func executable(_ app: NSRunningApplication) -> String { app.executableURL?.lastPathComponent ?? "" }
var last = NSWorkspace.shared.frontmostApplication.flatMap { executable($0) == "SC2" ? nil : $0 }
var guarded: Set<String> = ["SC2", "StarCraft II Editor"]
if let last { guarded.remove(executable(last)) }
DispatchQueue.global().async {
  while let line = readLine() {
    DispatchQueue.main.async { if line == "back" { hold = 0 } else { guarded = ["SC2"] } }
  }
  exit(0)
}
while Date() < deadline {
  RunLoop.main.run(until: Date().addingTimeInterval(0.05))
  guard let front = NSWorkspace.shared.frontmostApplication else { continue }
  let name = executable(front)
  if !guarded.contains(name) {
    last = front
    continue
  }
  let until = Date().addingTimeInterval(hold)
  while hold > 0 && Date() < until { RunLoop.main.run(until: Date().addingTimeInterval(0.05)) }
  // The author may have gone elsewhere meanwhile.
  guard let back = last, !back.isTerminated, NSWorkspace.shared.frontmostApplication == front else { continue }
  let result = AXUIElementSetAttributeValue(AXUIElementCreateApplication(back.processIdentifier), kAXFrontmostAttribute as CFString, kCFBooleanTrue)
  print(result == .success ? "\\(name) came forward; gave the front back" : "\\(name) came forward; couldn't give the front back (\\(result.rawValue))")
  RunLoop.main.run(until: Date().addingTimeInterval(0.3))
}
`;

export type FocusGuard = {
  /** Guards against the game only from here on: the author may want the Editor. */
  readonly gameOnly: () => void;
  /** Ends the hold, for good: what needed the front is done with it. */
  readonly giveBack: () => void;
  readonly stop: () => void;
};

export function startFocusGuard(bin: string, seconds: number, log: (line: string) => void, hold = 0): FocusGuard {
  const child = spawn(bin, [String(seconds), String(hold)], { stdio: ["pipe", "pipe", "ignore"] });
  child.on("error", (error) => log(`no focus guard: ${error.message}`));
  child.stdin.on("error", () => undefined);
  child.stdout.on("data", (data: Buffer) => {
    for (const line of data.toString().split("\n")) if (line) log(line);
  });
  return { gameOnly: () => void child.stdin.write("game\n"), giveBack: () => void child.stdin.write("back\n"), stop: () => void child.stdin.end() };
}
