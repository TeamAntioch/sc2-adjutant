# Releasing

sc2-adjutant releases through [changesets](https://changesets.dev). Each pull request says what it changed in a changeset, a standing Version Packages pull request gathers them, and merging that pull request is the release. The plugin, its package and the public npm packages share one version (the `fixed` group in `.changeset/config.json`).

## 1. Each pull request adds a changeset

A pull request that changes anything under `packages/` adds a file under `.changeset/`. Make one with `pnpm changeset`, which asks for the bump and the summary, or write it by hand:

```md
---
"sc2-adjutant-claude-plugin": minor
---

**Paint Regions.** A Blueprint can paint a texture into part of a Zone ([#149](https://github.com/TeamAntioch/sc2-adjutant/pull/149)).
```

- **The package** can be any of the fixed group, since they all take the one version. Name `sc2-adjutant-claude-plugin`, the plugin mappers install.
- **The bump**, before 1.0: `minor` for a new tool, skill, command or Blueprint field, or a change a mapper has to act on; `patch` for a fix or a doc. `major` waits for 1.0. A minor release also makes each mapper update core in their Workspace, since the plugin warns when its `major.minor` and core's differ.
- **The summary** is the line mappers read in `CHANGELOG.md` and on the site's Changelog page: what they can now do, in the glossary's words, with the pull request linked. A list of several items is fine.
- **A change no mapper would notice** (tests, CI, repo tooling, a refactor) adds an empty changeset: `pnpm changeset --empty`.

CI's Changeset check fails a pull request that changes a package without one. In a stack, each layer adds its own.

## 2. The Version Packages pull request

On each push to `main`, the Publish workflow (`.github/workflows/publish.yml`) opens or updates a pull request named **Version Packages**, on the branch `changeset-release/main`. It runs `pnpm run version-packages` (`scripts/version-packages.mjs`), which:

- bumps every public package, the plugin's `package.json` and its `.claude-plugin/plugin.json` to the new version, and core's exact dependencies on the other public packages
- keeps each package's peer range on core at `^major.minor.0`
- writes the release's section at the top of `CHANGELOG.md`, from the changesets, under Breaking changes, Features and Fixes
- deletes the changesets, and updates `pnpm-lock.yaml`

A pull request made with the workflow's own token starts no other workflow, so the Publish workflow starts CI on that branch itself, which gives it `main`'s required checks.

Read the new `CHANGELOG.md` section before merging, and edit it in the pull request if a line reads badly. A push to `main` rewrites the branch, so make the edit after the last merge you want in the release.

## 3. Merge it, or let Monday do it

Merging the Version Packages pull request is the release. Every Monday at 15:00 UTC the Publish workflow merges it itself, if its checks have passed, and publishes in the same run; if they haven't, the run fails, so a stuck release shows. To release sooner, merge it by hand, or run `gh workflow run publish.yml`, which does what Monday does.

- **The plugin** reaches mappers at once. Claude Code updates an installed plugin when the `version` in its `plugin.json` changes, at its next marketplace update or straight away with `/plugin marketplace update sc2-adjutant`. A plugin change merged without a release reaches no one.
- **The npm packages** publish from the same push. The Publish workflow sees the version isn't on npm yet, runs the build and the tests, publishes each package in order (core first) through npm's trusted publishing, then tags the commit `v<version>`. A package already on npm is skipped, so a failed run can be re-run. Watch it with `gh run watch`, then check with `npm view @team-antioch/sc2-adjutant version`.

The plugin's MCP server runs the core installed in the mapper's Workspace, so between the merge and the publish (the length of the tests) a mapper on the new plugin still has the old core. The update skill updates both.

`node scripts/publish-packages.mjs check` checks the versions match, and runs in the Publish workflow on every pull request and before every release.

## Trusted publishing

Each package's settings on npmjs.com name TeamAntioch / sc2-adjutant / `publish.yml` as its trusted publisher, so the workflow's file name must stay `publish.yml`. A new public package has to be published by hand once (`npm publish --access public` from its folder) before it can be given a trusted publisher. Add it to `scripts/public-packages.mjs` and to the fixed group in `.changeset/config.json` first.
