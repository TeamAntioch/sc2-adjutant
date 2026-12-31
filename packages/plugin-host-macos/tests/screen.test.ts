// The checks that stop a capture whose screen is locked or off, without the Mac's own answers.
import { describe, expect, it } from "vitest";

import { consoleLocked, refuseLockedScreen, type Screen, whileScreenOn } from "../screen.ts";

const session = (...keys: readonly (readonly [key: string, value: boolean])[]) =>
  `<dict>\n${keys.map(([key, value]) => `\t<key>${key}</key>\n\t<${value}/>\n`).join("")}\t<key>kCGSSessionUserIDKey</key>\n\t<integer>501</integer>\n</dict>`;
const ioreg = (...sessions: readonly string[]) => `<plist version="1.0">\n<dict>\n<key>IOConsoleUsers</key>\n<array>\n${sessions.join("\n")}\n</array>\n</dict>\n</plist>`;

const screen = (state: { locked?: boolean; off?: boolean }): Screen => ({ locked: async () => state.locked ?? false, off: async () => state.off ?? false });

describe("whether the screen is locked", () => {
  it("is told by the session on the console", () => {
    expect(consoleLocked(ioreg(session(["kCGSSessionOnConsoleKey", true], ["CGSSessionScreenIsLocked", true])))).toBe(true);
    expect(consoleLocked(ioreg(session(["CGSSessionScreenIsLocked", true], ["kCGSSessionOnConsoleKey", true])))).toBe(true);
    // An unlocked session leaves the key out.
    expect(consoleLocked(ioreg(session(["kCGSSessionOnConsoleKey", true])))).toBe(false);
    expect(consoleLocked("")).toBe(false);
  });

  it("isn't told by another user's session, switched away from", () => {
    const away = session(["kCGSSessionOnConsoleKey", false], ["CGSSessionScreenIsLocked", true]);
    expect(consoleLocked(ioreg(session(["kCGSSessionOnConsoleKey", true]), away))).toBe(false);
  });
});

describe("a capture whose screen can't show the Editor", () => {
  it("is refused at the start when the screen is locked, saying what to do", async () => {
    await expect(refuseLockedScreen(screen({ locked: true }))).rejects.toThrow(/^the screen is locked, .*Unlock the Mac, then capture again/);
  });

  it("isn't refused at the start for a display that is only off, which it wakes", async () => {
    await expect(refuseLockedScreen(screen({ off: true }))).resolves.toBeUndefined();
  });

  it("stops waiting once the screen locks or the display goes off", async () => {
    const state = { locked: false, off: false };
    const look = whileScreenOn(async () => false, { locked: async () => state.locked, off: async () => state.off });
    expect(await look()).toBe(false);
    state.off = true;
    await expect(look()).rejects.toThrow("the display went off before the game started");
    state.locked = true;
    await expect(look()).rejects.toThrow("the screen locked before the game started");
  });

  it("goes on when what it waits for has come", async () => {
    expect(await whileScreenOn(async () => true, screen({ locked: true, off: true }))()).toBe(true);
  });
});
