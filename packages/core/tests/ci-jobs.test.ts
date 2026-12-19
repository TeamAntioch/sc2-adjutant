// scripts/ci-jobs.ts: which of CI's jobs a change needs, from the files it changes and Turborepo's
// graph of tasks (#252). The graphs here are cut-down `turbo run test lint --dry=json` output.
import { beforeAll, describe, expect, it } from "vitest";

import { type Graph, jobsFor, turboGraph } from "../../../scripts/ci-jobs.ts";

const EVERYTHING = { core: true, rest: true, macos: true, tree: false };

/** A task as `--dry=json` gives it: its inputs keyed by path from its package's folder. */
function task(taskId: string, directory: string, inputs: string[], more: { dependencies?: string[]; declared?: string[] } = {}) {
  return {
    taskId,
    directory,
    inputs: Object.fromEntries(inputs.map((file) => [file, "hash"])),
    dependencies: more.dependencies ?? [],
    resolvedTaskDefinition: { inputs: more.declared ?? [] },
  };
}

const GRAPH = {
  tasks: [
    task("@team-antioch/sc2-adjutant#build", "packages/core", ["src/index.ts", "README.md"]),
    task("@team-antioch/sc2-adjutant#test", "packages/core", ["src/index.ts", "tests/a.test.ts", "../../tools/cutscene/analyze.py"], {
      dependencies: ["@team-antioch/sc2-adjutant#build", "@team-antioch/sc2-adjutant-style-antioch#build"],
      declared: ["../../tools/cutscene/**"],
    }),
    task("@team-antioch/sc2-adjutant-style-antioch#build", "packages/plugin-style-antioch", ["rules.ts"]),
    task("sc2-adjutant-claude-plugin#test", "packages/claude-plugin", ["skills/debug-menu/SKILL.md"], { dependencies: ["@team-antioch/sc2-adjutant#build"], declared: ["../../docs/reference/**"] }),
    task("sc2-adjutant-site#build", "site", ["tutorials/01-first-mission.mdx", "../CHANGELOG.md"], { declared: ["../CHANGELOG.md", "../packages/claude-plugin/**"] }),
    task("sc2-adjutant-site#test", "site", ["tests/tutorials.test.ts"], { dependencies: ["sc2-adjutant-site#build"] }),
  ],
};

const pr = (...changed: string[]) => jobsFor({ event: "pull_request", changed, graph: GRAPH });

describe("jobsFor", () => {
  it("runs everything for a push or a run started by hand, whatever changed", () => {
    expect(jobsFor({ event: "push", changed: ["GLOSSARY.md"], graph: { tasks: [] } })).toEqual(EVERYTHING);
    expect(jobsFor({ event: "workflow_dispatch", changed: [], graph: { tasks: [] } })).toEqual(EVERYTHING);
  });

  it("runs only the tree test, in the gate, for a pull request that changes files no task reads", () => {
    expect(pr("docs/adr/0001-round-trip-unpacked-map-packages.md", "GLOSSARY.md", ".changeset/three-toys-greet.md")).toEqual({ core: false, rest: false, macos: false, tree: true });
  });

  it("runs core's shards, and the rest for the tasks that build on core, for a change to core's sources", () => {
    expect(pr("packages/core/src/index.ts")).toMatchObject({ core: true, rest: true });
  });

  it("runs the rest, not core, for a change only another package's tasks read", () => {
    expect(pr("packages/claude-plugin/skills/debug-menu/SKILL.md")).toEqual({ core: false, rest: true, macos: false, tree: false });
    expect(pr("site/tutorials/01-first-mission.mdx")).toMatchObject({ core: false, rest: true });
  });

  it("runs core's shards for a change to a build core's tests wait on, or a file outside core they name", () => {
    expect(pr("packages/plugin-style-antioch/rules.ts")).toMatchObject({ core: true });
    expect(pr("tools/cutscene/analyze.py")).toMatchObject({ core: true });
  });

  it("counts a deleted file, which no task's inputs list any more, by the task's folder or the files it names", () => {
    expect(pr("packages/core/tests/gone.test.ts")).toMatchObject({ core: true });
    expect(pr("tools/cutscene/gone.py")).toMatchObject({ core: true });
    expect(pr("packages/claude-plugin/skills/gone/SKILL.md")).toMatchObject({ core: false, rest: true });
  });

  it("counts a deleted file in the folder of a task that names inputs of its own, which the dry run lists without $TURBO_DEFAULT$", () => {
    const graph = { tasks: [task("sc2-adjutant-claude-plugin#test", "packages/claude-plugin", ["tests/plugin.test.ts"], { declared: ["../../docs/reference/**"] })] };
    expect(jobsFor({ event: "pull_request", changed: ["packages/claude-plugin/tests/gone.test.ts"], graph })).toMatchObject({ rest: true });
  });

  it("runs every Linux and Windows job for a change to CI, the root's config or scripts, or a file Turborepo hashes into every task", () => {
    const graph = { ...GRAPH, globalCacheInputs: { files: { ".gitattributes": "hash" } } };
    for (const file of [".github/actions/setup/action.yml", "scripts/turbo.mjs", "turbo.json", "package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", ".npmrc", ".gitattributes"])
      expect(jobsFor({ event: "pull_request", changed: [file], graph }), file).toMatchObject({ core: true, rest: true, tree: false });
  });

  it("runs macOS for a pull request that changes the macOS Host, a package.json, pnpm's lockfile or workspace file, or CI", () => {
    for (const file of ["packages/plugin-host-macos/src/x.ts", "packages/core/package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", ".github/workflows/ci.yml"]) expect(pr(file).macos, file).toBe(true);
    for (const file of ["packages/core/src/index.ts", "scripts/turbo.mjs"]) expect(pr(file).macos, file).toBe(false);
  });

  it("runs the rest for a deleted or renamed file, whose old path a link checked by the plugin's tests may name", () => {
    expect(jobsFor({ event: "pull_request", changed: ["docs/adr/0031-new-name.md"], gone: ["docs/adr/0031-old-name.md"], graph: GRAPH })).toMatchObject({ core: false, rest: true });
  });

  it("runs everything when the list of changed files may be cut short (GitHub lists at most 3000)", () => {
    const changed = Array.from({ length: 3000 }, (_, i) => `docs/notes/${i}.md`);
    expect(jobsFor({ event: "pull_request", changed, graph: GRAPH })).toEqual(EVERYTHING);
  });
});

describe("jobsFor, on this repo's own graph", () => {
  // One dry run, shared: it hashes every package's files.
  let graph: Graph;
  beforeAll(() => {
    graph = turboGraph();
  }, 120_000);
  const pr = (...changed: string[]) => jobsFor({ event: "pull_request", changed, graph });

  it("runs only the gate for an ADR, the glossary or a changeset", () => {
    expect(pr("docs/adr/0001-round-trip-unpacked-map-packages.md", "GLOSSARY.md", ".changeset/three-toys-greet.md")).toEqual({ core: false, rest: false, macos: false, tree: true });
  });

  it("runs the plugin's tests, not core's, for a skill, a command or a reference doc", () => {
    for (const file of ["packages/claude-plugin/skills/debug-menu/SKILL.md", "packages/claude-plugin/commands/compile.md", "docs/reference/debug-menu.md", "README.md"]) expect(pr(file), file).toMatchObject({ core: false, rest: true });
  });

  it("runs the site's check of the tutorials, not core's tests, for a tutorial", () => {
    expect(pr("site/tutorials/01-first-mission.mdx")).toMatchObject({ core: false, rest: true });
  });

  it("runs core's shards for core's code, the Style Pack its golden compiles with, or the cutscene tools its tests run", () => {
    for (const file of ["packages/core/src/index.ts", "packages/plugin-style-antioch/rules.ts"]) expect(pr(file), file).toMatchObject({ core: true, rest: true });
    expect(pr("tools/cutscene/analyze.py")).toMatchObject({ core: true, rest: false });
  });
});
