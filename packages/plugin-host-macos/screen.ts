// Whether the Mac's screen lets a capture start its game. With the screen locked or the display off,
// Accessibility sees no windows and the Editor can't come forward, so Test Document never starts the
// game. A capture used to take that for a busy author and wait 15 minutes. Of the 413 games captures
// started from 2026-12-23 to 2026-12-30, none started with the display off, and the two captures
// whose display went off within 12 s of their start never got one.

import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

/** Prints "1" while the main display is asleep. */
const DISPLAY_ASLEEP = `
ObjC.import('CoreGraphics');
function run() { return String($.CGDisplayIsAsleep($.CGMainDisplayID())); }`;

/**
 * Whether `ioreg -n Root -d1 -a` says the screen is locked: the login session on the console has
 * CGSSessionScreenIsLocked, a key an unlocked one leaves out. Another user's session, switched away
 * from, can be locked too, and says nothing of the screen.
 */
export const consoleLocked = (ioreg: string): boolean =>
  (ioreg.match(/<dict>(?:(?!<\/?dict>)[\s\S])*<\/dict>/g) ?? []).some(
    (session) => /<key>kCGSSessionOnConsoleKey<\/key>\s*<true\/>/.test(session) && /<key>CGSSessionScreenIsLocked<\/key>\s*<true\/>/.test(session),
  );

/** What the checks ask the Mac. A question it can't answer counts as no: a capture isn't stopped on a guess. */
export type Screen = { readonly locked: () => Promise<boolean>; readonly off: () => Promise<boolean> };

const macScreen: Screen = {
  locked: () =>
    run("ioreg", ["-n", "Root", "-d1", "-a"], { maxBuffer: 16 * 1024 * 1024 })
      .then(({ stdout }) => consoleLocked(stdout))
      .catch(() => false),
  off: () =>
    run("osascript", ["-l", "JavaScript", "-e", DISPLAY_ASLEEP])
      .then(({ stdout }) => stdout.trim() === "1")
      .catch(() => false),
};

const ADVICE =
  "so the Editor can't come forward to start the game. Unlock the Mac, then capture again. " +
  "For captures to run while you're away, keep the display on from before you leave (`caffeinate -d -t <seconds>`).";

/** Refuses a capture while the screen is locked. A display that is only off is woken by the capture. */
export async function refuseLockedScreen(screen: Screen = macScreen): Promise<void> {
  if (await screen.locked()) throw new Error(`the screen is locked, ${ADVICE}`);
}

/** `check`, for a wait that can't come true with the screen locked or off: throws once it is and `check` is still false. */
export const whileScreenOn =
  (check: () => Promise<boolean>, screen: Screen = macScreen) =>
  async (): Promise<boolean> => {
    if (await check()) return true;
    if (await screen.locked()) throw new Error(`the screen locked before the game started, ${ADVICE}`);
    if (await screen.off()) throw new Error(`the display went off before the game started, ${ADVICE}`);
    return false;
  };
