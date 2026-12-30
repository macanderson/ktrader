/**
 * What GitHub does not have of one ktrader folder: its unpushed commits, its changed and its
 * new files. Nothing in the folder changes: no file, no index, no ref, and no object.
 */
import {
  copyFileSync,
  existsSync,
  lstatSync,
  statSync,
  utimesSync,
} from "node:fs"
import { basename, join } from "node:path"

import { attempt, git, lines, parts, remotesOf } from "./git.mjs"
import { withoutKeys } from "./keys.mjs"
import * as pack from "./pack.mjs"

/** Changed, deleted and new files, without what the project ignores. */
const listOf = (path, temp) =>
  pack
    .gitIndex(path, [
      "ls-files",
      ...["-z", "-m", "-d", "-o", "--exclude-standard"],
      ...(temp ? [`--exclude-from=${join(temp, "junk")}`] : []),
    ])
    .then(parts)

/** The state of a file, or null. A folder above it can have given way to a file. */
const stateOf = (path) => {
  try {
    return lstatSync(path, { throwIfNoEntry: false }) ?? null
  } catch (error) {
    if (error.code === "ENOTDIR") return null
    throw error
  }
}

/** Whether somebody committed in a folder, or changed a file that is not committed, since then. */
export async function changedSince(path, since) {
  const log = await pack.placeOf(path, "logs/HEAD")
  if (existsSync(log) && statSync(log).mtimeMs >= since) return true
  return (await listOf(path)).some(
    (file) => stateOf(join(path, file))?.mtimeMs >= since
  )
}

/** The files that differ from the index, sorted by what has to happen to the index. */
async function changesOf(path, temp, leftOut) {
  const listed = await listOf(path, temp)
  // Both sides of a conflict, also when neither name is there any more.
  const conflicts = new Set(
    parts(await git(path, ["ls-files", "-u", "-z"])).map((entry) =>
      entry.slice(entry.indexOf("\t") + 1)
    )
  )
  const gone = []
  const there = []
  const files = []
  let modules
  for (const file of new Set([...listed, ...conflicts])) {
    if (file.includes("\ufffd")) {
      leftOut.push(`${file} (its name is not UTF-8)`)
      continue
    }
    const at = stateOf(join(path, file))
    if (at?.isDirectory()) {
      if (file.endsWith("/")) {
        // A repository inside this folder. One of ours has a save of its own.
        if ((await attempt(remotesOf(join(path, file)), [])).length === 0)
          leftOut.push(`${file} (a repository of its own)`)
        continue
      }
      modules ??= new Set(
        parts(await git(path, ["ls-files", "-s", "-z"]))
          .filter((entry) => entry.startsWith("160000"))
          .map((entry) => entry.slice(entry.indexOf("\t") + 1))
      )
      // A submodule at another commit, or a file that gave way to a folder.
      if (modules.has(file)) there.push(file)
      else gone.push(file)
    } else if (!at) gone.push(file)
    else files.push({ file, size: at.size })
  }
  // The small ones first, and before git reads them: gigabytes of data take minutes.
  let total = 0
  for (const { file, size } of files.sort((a, b) => a.size - b.size)) {
    total += size
    if (size <= pack.FILE_LIMIT && total <= pack.ALL_LIMIT) there.push(file)
    else {
      leftOut.push(`${file} (too large)`)
      if (conflicts.has(file)) gone.push(file)
    }
  }
  return { gone, there }
}

/** Puts files into the index in `env`. One that git cannot read does not keep back the others. */
async function add(path, env, files, leftOut) {
  if (files.length === 0) return
  try {
    await pack.gitIndex(
      path,
      ["update-index", "--add", "--replace", "--remove", "-z", "--stdin"],
      { env, input: `${files.join("\0")}\0` }
    )
  } catch (error) {
    if (files.length === 1) {
      leftOut.push(`${files[0]} (git could not read it: ${error.message})`)
      return
    }
    const half = files.length >> 1
    await add(path, env, files.slice(0, half), leftOut)
    await add(path, env, files.slice(half), leftOut)
  }
}

/**
 * One folder: what a save says about it, and `bundle`, the bytes of all work that GitHub
 * does not have: unpushed commits, and `onTop` of them one commit with every changed and
 * new file. `bundle` is null when GitHub has everything. `seen`: commits that it once had.
 * `withoutCommits` says why the commits themselves are not in it.
 */
export async function lookAt({ path, repo, clone }, seen = []) {
  // Null in a branch that has no commit yet.
  const head =
    (await attempt(git(path, ["rev-parse", "-q", "--verify", "HEAD"]))) || null
  const [shown, places, known] = await Promise.all([
    git(path, ["branch", "--show-current"]),
    git(path, [
      ...["rev-parse", "--path-format=absolute"],
      ...[
        "index",
        "MERGE_HEAD",
        "CHERRY_PICK_HEAD",
        "rebase-merge/head-name",
        "rebase-apply/head-name",
      ].flatMap((name) => ["--git-path", name]),
    ]),
    pack.knownOf(path),
  ])
  const [index, merging, picking, ...rebasing] = places.split("\n")
  const merge = lines(pack.read(merging))
  const rebased = rebasing.map(pack.read).find(Boolean)?.trim()
  const [last, date] = head
    ? (await git(path, ["log", "-1", "--format=%h %s%n%ct"])).split("\n")
    : ["none yet", "1000000000"]
  const unpushed = head
    ? await pack.countNew(path, ["HEAD", ...known], seen)
    : 0

  return pack.apart(path, `${date} +0000`, async (temp, env) => {
    if (existsSync(index)) {
      copyFileSync(index, env.GIT_INDEX_FILE)
      // git trusts the time and size of a file only when the index is younger than it. With
      // a new time on the copy, a file that changed in the second of the last commit would
      // count as unchanged.
      const second = Math.floor(statSync(index).mtimeMs / 1000)
      utimesSync(env.GIT_INDEX_FILE, second, second)
    }
    const leftOut = []
    const { gone, there } = await changesOf(path, temp, leftOut)
    if (gone.length)
      await pack.gitIndex(path, ["update-index", "-z", "--index-info"], {
        env,
        input: gone.map((file) => `0 ${pack.NONE}\t${file}\0`).join(""),
      })
    await add(path, env, there, leftOut)
    const base = head ?? pack.EMPTY_TREE
    const tree = await pack.treeOn(path, temp, env, base, leftOut)
    const files = lines(
      await git(path, ["diff-tree", "-r", "--name-status", base, tree], { env })
    )
    const row = {
      ...{ path, name: basename(path), repo, clone },
      // In the middle of a rebase git shows no branch.
      branch:
        shown ||
        (rebased?.startsWith("refs/heads/") ? rebased.slice(11) : null),
      ...{ head, last: withoutKeys(last), unpushed },
      ...{ changed: files.length, files: files.slice(0, 60), merge },
      doing: rebased ? "a rebase" : existsSync(picking) ? "a cherry-pick" : "",
      onTop: files.length > 0 || merge.length > 0,
      ...{ leftOut: pack.shortOf(leftOut), bundle: null, needs: [] },
    }
    if (!row.onTop && unpushed === 0) return row
    let commit = head
    if (row.onTop)
      commit = await pack.commitTree(
        ...[path, env, tree, head ? [head, ...merge] : []],
        `Unsaved files of ${path}`
      )
    let packed = await pack.bundleOf(path, commit, known, env)
    const tips = [head, ...merge].filter(Boolean)
    const why =
      tips.length && (await pack.badIn(path, temp, packed, tips, known))
    if (why) {
      commit = await pack.filesOnly(
        ...[path, temp, env, head, known, leftOut, `Files of ${path}`]
      )
      packed = await pack.bundleOf(path, commit, known, env)
      Object.assign(row, { withoutCommits: why, onTop: true, merge: [] })
    }
    if (packed.bundle.length > pack.BUNDLE_LIMIT)
      throw new Error("its work is too large for a save")
    row.leftOut = pack.shortOf(leftOut)
    return { ...row, ...packed, commit }
  })
}
