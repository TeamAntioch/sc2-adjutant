// `pnpm run version-packages`: the release's version step, which the Publish workflow's changesets
// action runs to make the Version Packages pull request (docs/releasing.md). It:
//
//   1. reads the pending changesets in .changeset/, before changesets consumes them
//   2. runs `changeset version`, which bumps the public packages and the plugin's package.json to one
//      version (the fixed group in .changeset/config.json) and deletes the changesets
//   3. sets the plugin's .claude-plugin/plugin.json to that version, which changesets doesn't know about
//   4. sets each public package's peer on another back to ^major.minor.0, which changesets narrows to
//      ^ the new version, and scripts/publish-packages.mjs check requires
//   5. writes the release's section in the root CHANGELOG.md from the changesets, since changesets'
//      own per-package changelogs are off: the site's Changelog page renders that one file
//   6. runs `pnpm install --lockfile-only`, so pnpm-lock.yaml names the new versions
//
// With no pending changeset that releases anything (only empty ones, or none), it consumes the empty
// ones and changes no version or changelog.
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { PUBLIC_PACKAGES } from "./public-packages.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const CHANGESETS = path.join(ROOT, ".changeset");
const PLUGIN = path.join(ROOT, "packages", "claude-plugin");
const CHANGELOG = path.join(ROOT, "CHANGELOG.md");

const BUMPS = ["patch", "minor", "major"];
/** The changelog's heading for the changesets of each bump, in the order they're listed. */
const HEADINGS = { major: "Breaking changes", minor: "Features", patch: "Fixes" };

const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));

/** Rewrites `file`'s text with `edit`, leaving the rest of its formatting (plugin.json keeps arrays on one line). */
const editText = (file, edit) => writeFileSync(file, edit(readFileSync(file, "utf8")));

/**
 * One changeset file's text as `{ bump, summary }`: its largest bump of any package, or undefined for
 * an empty changeset, and the summary under its front matter.
 */
export function parseChangeset(text) {
  const match = /^---\r?\n([\s\S]*?)\r?\n?---\r?\n?([\s\S]*)$/.exec(text);
  if (!match) throw new Error("A changeset starts with front matter between --- lines");
  const bumps = [...match[1].matchAll(/^\s*["']?[^"':]+["']?\s*:\s*(major|minor|patch)\s*$/gm)].map((m) => m[1]);
  const bump = bumps.sort((a, b) => BUMPS.indexOf(b) - BUMPS.indexOf(a))[0];
  return { bump, summary: match[2].trim() };
}

/** A changeset's summary as changelog lines: a list as it is, anything else as one item. */
function asItems(summary) {
  if (/^[-*] /.test(summary)) return summary;
  return `- ${summary.split("\n").join("\n  ")}`;
}

/** The changelog's section for `version`, released on `date`, from parsed changesets. */
export function releaseSection(version, date, changesets) {
  const lines = [`## ${version} (${date})`];
  for (const bump of ["major", "minor", "patch"]) {
    const items = changesets.filter((changeset) => changeset.bump === bump && changeset.summary).map((changeset) => asItems(changeset.summary));
    if (items.length) lines.push("", `### ${HEADINGS[bump]}`, "", ...items);
  }
  return lines.join("\n");
}

/** `changelog` with `section` above its newest release (its first `## ` heading). */
export function withSection(changelog, section) {
  const at = changelog.search(/^## /m);
  if (at === -1) return `${changelog.trimEnd()}\n\n${section}\n`;
  return `${changelog.slice(0, at)}${section}\n\n${changelog.slice(at)}`;
}

/** The pending changesets in .changeset/, parsed, before `changeset version` deletes them. */
function pendingChangesets() {
  return readdirSync(CHANGESETS)
    .filter((file) => file.endsWith(".md") && file !== "README.md")
    .sort()
    .map((file) => parseChangeset(readFileSync(path.join(CHANGESETS, file), "utf8")));
}

function run(command, args) {
  // pnpm is pnpm.cmd on Windows, which Node runs only through a shell.
  execFileSync(command, args, { cwd: ROOT, stdio: "inherit", shell: process.platform === "win32" });
}

function main() {
  const changesets = pendingChangesets();
  const corePackage = path.join(ROOT, "packages", "core", "package.json");
  const before = readJson(corePackage).version;
  run("pnpm", ["exec", "changeset", "version"]);
  const version = readJson(corePackage).version;
  if (version === before) {
    console.log(`No pending changeset releases anything: the packages stay at ${version}.`);
    return;
  }

  editText(path.join(PLUGIN, ".claude-plugin", "plugin.json"), (text) => text.replace(/("version":\s*)"[^"]*"/, `$1"${version}"`));

  const files = PUBLIC_PACKAGES.map((name) => path.join(ROOT, "packages", name, "package.json"));
  const names = files.map((file) => readJson(file).name);
  const peer = `^${version.split(".").slice(0, 2).join(".")}.0`;
  for (const file of files) {
    editText(file, (text) =>
      text.replace(/("peerDependencies":\s*\{)([^}]*)\}/, (_, open, body) =>
        `${open}${body.replace(/"([^"]+)":\s*"[^"]*"/g, (entry, name) => (names.includes(name) ? `"${name}": "${peer}"` : entry))}}`,
      ),
    );
  }

  const date = new Date().toISOString().slice(0, 10);
  writeFileSync(CHANGELOG, withSection(readFileSync(CHANGELOG, "utf8"), releaseSection(version, date, changesets)));

  run("pnpm", ["install", "--lockfile-only"]);
  console.log(`Versioned the packages and the plugin at ${version}, and wrote its section in CHANGELOG.md.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
