/**
 * The work of a clone that none of its folders shows: other branches, the branch of a rebase
 * as it was before, commits of a worktree whose folder is gone, and stashes.
 */
import { existsSync, statSync } from "node:fs"
import { basename, join } from "node:path"

import { attempt, git, lines, treesOf } from "./git.mjs"
import { withoutKeys } from "./keys.mjs"
import * as pack from "./pack.mjs"

/** Branches and stashes of one clone, the newest first. */
const MOST = 60

/**
 * Everything in a clone that leads to commits: [{ kind, name, sha, at, own }], the newest
 * first. `own` is false when a folder that is not in the save has it open.
 */
async function tipsOf(clone, since) {
  const tips = []
  const trees = await treesOf(clone)
  const add = (kind, name, sha, seconds, own = true) => {
    const log = join(clone, "logs", "refs", "heads", name)
    const at =
      kind === "branch" && existsSync(log)
        ? statSync(log).mtimeMs
        : Number(seconds) * 1000
    if (at >= since) tips.push({ kind, name, sha, at, own })
  }
  const isOpen = (tree) => existsSync(tree.path)
  for (const line of lines(
    await git(clone, [
      "for-each-ref",
      "--format=%(objectname) %(committerdate:unix) %(refname:lstrip=2)",
      "refs/heads",
    ])
  )) {
    const [sha, seconds, ...words] = line.split(" ")
    const name = words.join(" ")
    const own = !trees.some((tree) => tree.branch === name && isOpen(tree))
    add("branch", name, sha, seconds, own)
  }
  for (const tree of trees)
    if (!tree.branch && tree.head)
      add(
        ...["branch", `worktree-${basename(tree.path)}`, tree.head],
        await attempt(
          git(clone, ["log", "-1", "--format=%ct", tree.head]),
          "0"
        ),
        !isOpen(tree)
      )
  lines(
    await attempt(git(clone, ["log", "-g", "--format=%H %ct", "refs/stash"]))
  ).forEach((line, index) => add("stash", `stash-${index}`, ...line.split(" ")))
  return tips.sort((a, b) => b.at - a.at)
}

/**
 * `clone` is the git folder of the clone, which stays when a worktree goes. `shown`: commits
 * that a folder shows, and that are in a save with it. `since`: only what changed after that,
 * because on a person's computer a clone has branches of many sessions.
 */
export async function lookAtRest(
  { repo, clone },
  { shown = [], seen = [], since = 0 } = {}
) {
  const known = await pack.knownOf(clone)
  const rows = []
  const leftOut = []
  let total = 0
  for (const { kind, name, sha, own } of await tipsOf(clone, since)) {
    // A commit that is gone from the clone cannot be the end of a range.
    const range = ["--ignore-missing", sha, ...known, ...shown]
    const ahead = await pack.countNew(clone, range, seen)
    if (ahead === 0) continue
    const label = `${kind} ${name}`
    if (rows.length === MOST) {
      leftOut.push(`${label} (more than ${MOST} branches and stashes)`)
      continue
    }
    const title = withoutKeys(
      await git(clone, ["log", "-1", "--format=%s", sha])
    )
    await pack.apart(clone, "1000000000 +0000", async (temp, env) => {
      const row = { kind, name, repo, clone, own, ahead, title, leftOut: [] }
      let commit = sha
      // Without `shown`: a bundle may only build on what GitHub has.
      let packed = await pack.bundleOf(clone, sha, known, env)
      const why = await pack.badIn(clone, temp, packed, [sha], known)
      if (why) {
        await pack.gitIndex(clone, ["read-tree", sha], { env })
        const words = `Files of ${label} of ${clone}`
        commit = await pack.filesOnly(
          ...[clone, temp, env, sha, known, row.leftOut, words]
        )
        packed = await pack.bundleOf(clone, commit, known, env)
        Object.assign(row, { kind: "branch", withoutCommits: why })
      }
      if (total + packed.bundle.length > pack.BUNDLE_LIMIT)
        return leftOut.push(`${label} (too large)`)
      total += packed.bundle.length
      row.leftOut = pack.shortOf(row.leftOut)
      rows.push({ ...row, ...packed, commit })
    })
  }
  return { rows, leftOut: pack.shortOf(leftOut) }
}
