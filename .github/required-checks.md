# GitHub settings for this repository

These are for the owner to set. No workflow and no agent changes them.

## 1. Protect `main`

Settings, Rules, Rulesets, New branch ruleset. Target: the default branch. Turn on:

- **Restrict deletions** and **Block force pushes**
- **Require a pull request before merging**, with 0 approvals. Nobody can approve their own.
- **Require status checks to pass**, with these seven names:

| Check                           | What it proves                                                                           |
| ------------------------------- | ---------------------------------------------------------------------------------------- |
| `Lint, type-check, test, build` | Lint with the import rules, types, unit tests, build, and the rules in `.github/checks/` |
| `Browser tests`                 | All parts of the browser tests passed, on the production build                           |
| `The AWS templates`             | Both servers' templates are valid. Each server reads only the keys of what runs on it    |
| `New dependencies`              | A pull request adds no package with a known serious hole                                 |
| `No secrets`                    | The new commits hold no key                                                              |
| `The recorder's image`          | The image builds, starts and refuses to run without a key                                |
| `The bot's image`               | The same for the bot, and its sign of life                                               |

- **Require branches to be up to date before merging**. Two pull requests can each be green
  and break `main` together. With this on, the second one is tested again with the first in it.

Require `Browser tests` and not its parts: the number of parts can change. Do not require
the check of `infra.yml`. It only runs when `infra/` changes, and a required check that does
not run blocks the merge for ever.

A check can only be chosen after it has run once, so merge the pull request that adds it first.

No check here looks at the live database, and none can: CI has no login for it. A pull
request with a migration can be green while the database still lacks it. The production
build on Vercel guards that order. It fails while a migration is missing, and the version
before stays live. `packages/db/scripts/README.md` says what to do then.

## 2. Turn on the dependency graph

Settings, Advanced Security, Dependency graph. Until then `New dependencies` passes with
the warning that it checked nothing.

## 3. Leave on

Secret scanning and push protection, in the same place.
