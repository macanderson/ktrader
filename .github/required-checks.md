# GitHub settings for this repository

These are for the owner to set. No workflow and no agent changes them.

## 1. Protect `main`

Settings, Rules, Rulesets, New branch ruleset. Target: the default branch. Turn on:

- **Restrict deletions** and **Block force pushes**
- **Require a pull request before merging**, with 0 approvals. Nobody can approve their own.
- **Require status checks to pass**, with these two names:

| Check                           | What it proves                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Lint, type-check, test, build` | Everything but the browser tests: lint with the import rules, types, unit tests, the build, the rules in `.github/checks/`, no key in the new commits, no new package with a known serious hole, valid templates for the servers, the recorder of every market with its Terraform, and the images of the servers, which start and do nothing without their keys |
| `Browser tests`                 | All parts of the browser tests passed, on the production build                                                                                                                                                                                                                                                                                                  |

- **Require branches to be up to date before merging**. Two pull requests can each be green
  and break `main` together. With this on, the second one is tested again with the first in it.

Require these two and no other job of `ci.yml`. The others change from run to run: a pull request
starts only those that its files need. Each of the two always reports a result, and is red when
one of its jobs is red, did not run although it had to, or when nobody could say what had to run. Do not
require the check of `infra.yml`. It only runs when `infra/` changes, and a required check that
does not run blocks the merge for ever.

Do not require the jobs `Hand the ...'s image to its server` for the bot, the recorder and the
web app either. They run after a merge, not in a pull request, and give the server the image of a commit
that passed everything else.

A check can only be chosen after it has run once, so merge the pull request that adds it first.

No check here looks at the live database: CI has no login for it. A merge applies its own
migrations in the production build on Vercel. When one fails, the build fails and the
version before stays live. `packages/db/scripts/README.md` says more.

## 2. Turn on the dependency graph

Settings, Advanced Security, Dependency graph. Until then the check for new packages passes
with the warning that it checked nothing.

## 3. Leave on

Secret scanning and push protection, in the same place.

## 4. How many jobs run at once

The account may run at most **20** jobs at once, over all of its runs, with x86 and arm machines counted
together. That is GitHub's limit for the Free plan
([usage limits](https://docs.github.com/en/actions/reference/limits)), and the times of the jobs
show the same: never more than 20 of them ran at one moment. What comes after that waits, so each
job that a pull request does not start is time for the next one. A run of `ci.yml` in which
everything is due needs at most **16** at the same moment, so that the next one can begin beside
it. `.github/ci/plan.mjs` shares the work out, and `.github/checks/ci-parts.test.mjs` holds the
limit. A larger plan gives more: write its numbers here and in that test, then raise the parts in
`plan.mjs`.
