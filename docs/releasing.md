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

Dependabot's pull requests (`.github/dependabot.yml`) skip the check, as it can't write a changeset. Their updates ship with the next release something else starts. When a mapper needs one sooner, such as a security fix in a dependency core installs, add a `patch` changeset in a pull request of its own.

## 2. The Version Packages pull request

On each push to `main`, the Publish workflow (`.github/workflows/publish.yml`) opens or updates a pull request named **Version Packages**, on the branch `changeset-release/main`. It runs `pnpm run version-packages` (`scripts/version-packages.mjs`), which:

- bumps every public package, the plugin's `package.json` and its `.claude-plugin/plugin.json` to the new version, and core's exact dependencies on the other public packages
- keeps each package's peer range on core at `^major.minor.0`
- writes the release's section at the top of `CHANGELOG.md`, from the changesets, under Breaking changes, Features and Fixes
- deletes the changesets, and updates `pnpm-lock.yaml`

The workflow pushes the branch and opens the pull request with the [release App](#the-release-app)'s token, so the pull request's CI and Publish runs start by themselves, and their checks are `main`'s required checks. With the workflow's own token (`GITHUB_TOKEN`), GitHub holds those runs until a person approves them. Starting CI on the branch by hand doesn't stand in for them: GitHub doesn't count a `workflow_dispatch` run's jobs towards a pull request's required checks ([GitHub's docs](https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/collaborating-on-repositories-with-code-quality-features/troubleshooting-required-status-checks)).

Read the new `CHANGELOG.md` section before merging. If a line reads badly, edit the changeset it came from, under `.changeset/`, in a pull request to `main`: merging that rebuilds this one. Don't edit `CHANGELOG.md` on `changeset-release/main`, since every push to `main` rewrites that branch and the edit is lost.

## 3. Merge it, or let Monday do it

Merging the Version Packages pull request is the release. Every Monday at 15:00 UTC the Publish workflow merges it itself, if its checks have passed, and publishes in the same run; if they haven't, the run fails, so a stuck release shows. A merge to `main` just before rebuilds the pull request and restarts its checks, which fails the run too: run it again once they pass. A check counts for seven days, so after a Monday that failed and a quiet week, re-run the pull request's CI first. To release sooner, merge it by hand, or run `gh workflow run publish.yml`, which does what Monday does.

- **The plugin** reaches mappers at once. Claude Code updates an installed plugin when the `version` in its `plugin.json` changes, at its next marketplace update or straight away with `/plugin marketplace update sc2-adjutant`. A plugin change merged without a release reaches no one.
- **The npm packages** publish from the same push. The Publish workflow sees the version isn't on npm yet, runs the build and the tests, publishes each package in order (core first) through npm's trusted publishing, then tags the commit `v<version>`. A package already on npm is skipped, so a failed run can be re-run. Watch it with `gh run watch`, then check with `npm view @team-antioch/sc2-adjutant version`.

The plugin's MCP server runs the core installed in the mapper's Workspace, so between the merge and the publish (the length of the tests) a mapper on the new plugin still has the old core. The update skill updates both.

`node scripts/publish-packages.mjs check` checks the versions match, and runs in the Publish workflow on every pull request and before every release.

Monday's merge uses the workflow's own token on purpose. A push made with it starts no workflow, so the run that merged is the only one that publishes. A merge by a person, or with the App's token, starts a push run that publishes; if Monday's run merged that way, the two would both set out to publish the one version. They couldn't overlap, as runs on `main` queue, and the second would find the packages on npm, but a run that isn't needed could also cancel one that's waiting.

## The release App

The Publish workflow's token for the Version Packages pull request comes from a GitHub App the author sets up once, owned by TeamAntioch and installed on this repo only:

1. Create it under the organization's settings, Developer settings, GitHub Apps. It needs no webhook, and these repository permissions: **Contents** read and write, **Pull requests** read and write.
2. Install it on TeamAntioch/sc2-adjutant alone.
3. In the repo's Actions settings, add the variable `RELEASE_APP_CLIENT_ID` (the App's client ID, not its App ID) and the secret `RELEASE_APP_PRIVATE_KEY` (a private key made on the App's page, the whole `.pem` file).

It needs no bypass in the **Protect main** ruleset: it never pushes to `main`. Without the variable and secret, a push to `main` fails at "Get the release App's token" whenever there's something to release; publishing a version that has already merged still works.

## Trusted publishing

Each package's settings on npmjs.com name TeamAntioch / sc2-adjutant / `publish.yml` as its trusted publisher, so the workflow's file name must stay `publish.yml`. A new public package has to be published by hand once (`npm publish --access public` from its folder) before it can be given a trusted publisher. Add it to `scripts/public-packages.mjs` and to the fixed group in `.changeset/config.json` first.
