// Which of CI's jobs a change needs (#252).
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

/** Which jobs run: core's test shards, the `rest` jobs, macOS's, and the tree test in the gate. */
export interface Jobs {
  core: boolean;
  rest: boolean;
  macos: boolean;
  tree: boolean;
}

/** A task of `turbo run … --dry=json`, the parts read here. */
export interface Task {
  taskId: string;
  /** The task's package's folder, from the repo's root. */
  directory: string;
  /** Every file the task's hash covers, by path from `directory`. */
  inputs: Record<string, string>;
  /** The tasks it waits on. */
  dependencies: string[];
  resolvedTaskDefinition: { inputs: string[] };
}

export interface Graph {
  tasks: Task[];
  /** The files Turborepo hashes into every task, by path from the repo's root. */
  globalCacheInputs?: { files: Record<string, string> };
}

const CORE_TEST = "@team-antioch/sc2-adjutant#test";

/** A path from the repo's root, with forward slashes. */
const fromRoot = (directory: string, file: string) => path.posix.normalize(path.posix.join(directory.replaceAll("\\", "/"), file.replaceAll("\\", "/")));

/** A Turborepo input glob (`*`, `**`, `{a,b}`) as a regular expression over paths from the repo's root. */
function globPattern(glob: string): RegExp {
  let source = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (glob.startsWith("**/", i)) (source += "(?:.*/)?"), (i += 2);
    else if (glob.startsWith("**", i)) (source += ".*"), (i += 1);
    else if (c === "*") source += "[^/]*";
    else if (c === "?") source += "[^/]";
    else if (c === "{") source += "(?:";
    else if (c === "}") source += ")";
    else if (c === ",") source += "|";
    else source += c.replace(/[.+^$()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${source}$`);
}

/**
 * Whether `file` is one of `task`'s inputs: a file its hash covers now, or, for a file the change
 * deleted, which no input list holds any more, a file in its package's folder (when its inputs
 * include `$TURBO_DEFAULT$`, as every task's do when it names none) or a match for a glob it names.
 */
function readBy(task: Task, file: string): boolean {
  if (Object.keys(task.inputs).some((input) => fromRoot(task.directory, input) === file)) return true;
  const declared = task.resolvedTaskDefinition.inputs;
  const directory = fromRoot(task.directory, ".");
  if ((declared.length === 0 || declared.includes("$TURBO_DEFAULT$")) && (directory === "." || file.startsWith(`${directory}/`))) return true;
  return declared.some((glob) => !glob.startsWith("$") && !glob.startsWith("!") && globPattern(fromRoot(task.directory, glob)).test(file));
}

/** The tasks a change affects: those it changes an input of, and every task that waits on one. */
function affectedTasks(graph: Graph, changed: readonly string[]): Set<string> {
  const affected = new Set<string>();
  for (const task of graph.tasks) if (changed.some((file) => readBy(task, file))) affected.add(task.taskId);
  let grew = true;
  while (grew) {
    grew = false;
    for (const task of graph.tasks) {
      if (affected.has(task.taskId) || !task.dependencies.some((id) => affected.has(id))) continue;
      affected.add(task.taskId);
      grew = true;
    }
  }
  return affected;
}

/**
 * Files that change what every job runs or how, which no task's inputs name: CI itself, the root's
 * Turborepo, pnpm and npm config, and the root's scripts (turbo.mjs's catalog stamp, the checks).
 */
const EVERYTHING = /^(\.github\/|scripts\/|turbo\.json$|package\.json$|pnpm-lock\.yaml$|pnpm-workspace\.yaml$|\.npmrc$)/;

/** What macOS checks that Linux and Windows can't: the macOS Host, dependencies, and CI. */
const MACOS = /^(packages\/plugin-host-macos\/|\.github\/|pnpm-lock\.yaml$|pnpm-workspace\.yaml$|(.+\/)?package\.json$)/;

/** GitHub lists at most this many of a pull request's files, so a list this long may be cut short. */
export const MAX_LISTED = 3000;

/**
 * The jobs a run needs. Every run but a pull request's runs them all. A pull request runs core's
 * shards when it changes an input of core's tests, or of a task they wait on, and the `rest` jobs
 * likewise for any other package's tests or lint; when the `rest` jobs don't run, the gate runs
 * core's tree test, which reads every file. `changed` is every path the pull request adds or
 * changes, `gone` every path it deletes or renames away from, and `graph` Turborepo's dry run of
 * `test lint`.
 */
export function jobsFor({ event, changed, gone = [], graph }: { event: string; changed: readonly string[]; gone?: readonly string[]; graph: Graph }): Jobs {
  const files = [...changed, ...gone];
  if (event !== "pull_request" || files.length >= MAX_LISTED) return { core: true, rest: true, macos: true, tree: false };
  const macos = files.some((file) => MACOS.test(file));
  const global = new Set(Object.keys(graph.globalCacheInputs?.files ?? {}));
  if (files.some((file) => EVERYTHING.test(file) || global.has(file))) return { core: true, rest: true, macos, tree: false };
  const affected = affectedTasks(graph, files);
  const core = affected.has(CORE_TEST);
  // A deleted or renamed file may be a link's target: the plugin's tests check the links in its
  // skills and docs/reference, wherever they point.
  const rest = gone.length > 0 || [...affected].some((id) => id !== CORE_TEST && /#(test|lint)$/.test(id));
  return { core, rest, macos, tree: !rest };
}

const ROOT = path.resolve(import.meta.dirname, "..");

/**
 * Turborepo's graph of every package's test and lint and the builds they wait on, from a dry run
 * through scripts/turbo.mjs, which hashes nothing it doesn't run for real. The whole graph rather
 * than `--affected`, which goes by packages, not inputs: it misses a file outside a package that a
 * task names (core's tests' tools/cutscene) and a task that waits on another package's build
 * without depending on the package (core's tests on the Style Pack's).
 */
export function turboGraph(): Graph {
  // Without the variables of a turbo run this may be inside (core's tests, run by turbo).
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("TURBO_")));
  const out = execFileSync(process.execPath, [path.join(ROOT, "scripts", "turbo.mjs"), "run", "test", "lint", "--dry=json"], {
    cwd: ROOT,
    env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
    maxBuffer: 256 * 1024 * 1024,
  });
  return JSON.parse(out) as Graph;
}

/** The paths listed in a file, one a line. */
const listed = (file: string | undefined) => (file ? readFileSync(file, "utf8").split(/\r?\n/).filter((line) => line !== "") : []);

// Usage, from the repo root: node scripts/ci-jobs.ts <event> [<changed paths file> [<gone paths file>]]
// Prints `core=true` and so on, a line a job, for $GITHUB_OUTPUT. Only a pull request's needs the
// packages installed: Turborepo is one of them.
if (import.meta.main) {
  const [event = "", changedFile, goneFile] = process.argv.slice(2);
  const graph = event === "pull_request" ? turboGraph() : { tasks: [] };
  const jobs = jobsFor({ event, changed: listed(changedFile), gone: listed(goneFile), graph });
  for (const [job, run] of Object.entries(jobs)) console.log(`${job}=${run}`);
}
