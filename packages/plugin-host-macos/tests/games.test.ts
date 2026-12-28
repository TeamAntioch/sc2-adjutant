// Reading the Mac's process table for the games a capture may quit.
import { describe, expect, it } from "vitest";

import { parseGames, showsSignIn } from "../games.ts";

describe("reading the process table", () => {
  it("takes the game's processes with their start times and commands, and nothing else", () => {
    const ps = [
      "  501 Tue Nov 24 10:00:00 2026 SC2              /Applications/StarCraft II/Versions/Base95841/SC2.app/Contents/MacOS/SC2 -run Test/EditorTest.SC2Map",
      "  777 Mon Nov  3 09:05:09 2026 SC2              /Applications/StarCraft II/Versions/Base95841/SC2.app/Contents/MacOS/SC2 -displaymode 0",
      "  900 Tue Nov 24 10:00:00 2026 SC2Switcher      /Applications/StarCraft II/Support/SC2Switcher.app/Contents/MacOS/SC2Switcher",
      "  910 Tue Nov 24 10:00:01 2026 tail             /usr/bin/tail -f MacOS/SC2",
    ].join("\n");
    expect(parseGames(ps)).toEqual([
      { pid: 501, startedAt: "Tue Nov 24 10:00:00 2026", command: "/Applications/StarCraft II/Versions/Base95841/SC2.app/Contents/MacOS/SC2 -run Test/EditorTest.SC2Map" },
      { pid: 777, startedAt: "Mon Nov  3 09:05:09 2026", command: "/Applications/StarCraft II/Versions/Base95841/SC2.app/Contents/MacOS/SC2 -displaymode 0" },
    ]);
  });

  it("leaves alone a command that only mentions the game's path", () => {
    const path = "/Applications/StarCraft II/Versions/Base98310/SC2.app/Contents/MacOS/SC2 ";
    const ps = [
      `  920 Mon Dec 28 06:44:00 2026 zsh              /bin/zsh -c until ! pgrep -f "${path}" >/dev/null; do sleep 5; done`,
      `  921 Mon Dec 28 06:44:01 2026 pgrep            pgrep -f ${path}`,
      `  922 Mon Dec 28 06:44:02 2026 open             /usr/bin/open ${path}-displaymode 0`,
    ].join("\n");
    expect(parseGames(ps)).toEqual([]);
  });
});


describe("telling that a game asks for a Battle.net sign-in", () => {
  const game = { pid: 501, startedAt: "Sun Dec 27 14:30:28 2026" };
  const browser = (started: string) => `  640 ${started} BlizzardBrowser  /Applications/StarCraft II/Support/BlizzardBrowser/BlizzardBrowser.app/Contents/MacOS/BlizzardBrowser`;

  it("sees the browser the game opened", () => {
    expect(showsSignIn(browser("Sun Dec 27 14:30:45 2026"), game)).toBe(true);
  });

  it("leaves alone a command that only mentions the browser's path", () => {
    const ps = "  641 Sun Dec 27 14:30:45 2026 zsh              /bin/zsh -c pgrep -f /Applications/StarCraft II/Support/BlizzardBrowser/BlizzardBrowser.app/Contents/MacOS/BlizzardBrowser";
    expect(showsSignIn(ps, game)).toBe(false);
  });

  it("leaves alone a browser that ran before the game, and a table without one", () => {
    expect(showsSignIn(browser("Sun Dec 27 14:29:59 2026"), game)).toBe(false);
    expect(showsSignIn("  501 Sun Dec 27 14:30:28 2026 SC2              /Applications/StarCraft II/Versions/Base98310/SC2.app/Contents/MacOS/SC2 -run Test/EditorTest.SC2Map", game)).toBe(false);
  });
});
