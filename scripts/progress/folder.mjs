/**
 * Packs what GitHub does not have of a folder into bundles for scripts/progress.mjs.
 *
 *   lookAt      one folder: its unpushed commits, its changed and its new files
 *   lookAtRest  one clone: branches that no folder shows, and stashes
 *
 * Nothing in a folder changes: no file, no index, no ref, and no object.
 */
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"

import { attempt, bytes, git, lines, parts, remotesOf, run } from "./git.mjs"
import { NEVER, keysIn, withoutKeys } from "./keys.mjs"

const FILE_LIMIT = 10_000_000
/** Of all changed files of a folder. Below BUNDLE_LIMIT, so that the small ones always fit. */
const ALL_LIMIT = 30_000_000
const BUNDLE_LIMIT = 40_000_000
/** Branches and stashes of one clone, the newest first. */
const REST_LIMIT = 30
/** git knows this tree without having it. */
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904"
const NONE = "0".repeat(40)

const read = (path) => (existsSync(path) ? readFileSync(path, "utf8") : "")

/** Runs `work` with a temporary folder, and with settings that keep new objects in there. */
async function apart(path, date, work) {
  const temp = mkdtempSync(join(tmpdir(), "ktrader-progress-"))
  try {
    mkdirSync(join(temp, "objects"))
    writeFileSync(join(temp, "never"), NEVER)
    return await work(temp, {
      GIT_INDEX_FILE: join(temp, "index"),
      GIT_OBJECT_DIRECTORY: join(temp, "objects"),
      GIT_ALTERNATE_OBJECT_DIRECTORIES: await placeOf(path, "objects"),
      // The same files make the same commit, so a save without news costs nothing.
      GIT_AUTHOR_DATE: date,
      GIT_COMMITTER_DATE: date,
    })
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}

const placeOf = (path, name) =>
  git(path, ["rev-parse", "--path-format=absolute", "--git-path", name])

/**
 * What GitHub has, as arguments for rev-list. A cloud clone is cut off after some commits,
 * and those at the cut came from GitHub too, also when no branch leads to them any more.
 */
const knownOf = async (path) => [
  "--not",
  ...(await remotesOf(path)).map(({ name }) => `--remotes=${name}`),
  ...lines(read(await placeOf(path, "shallow"))),
]

/** Which of these files hold secrets by their name, whatever the project ignores. */
async function secretNames(temp, files) {
  if (files.length === 0) return new Set()
  const rules = join(temp, "rules")
  if (!existsSync(rules)) {
    await git(temp, ["init", "-q", rules])
    mkdirSync(join(rules, ".git", "info"), { recursive: true })
    copyFileSync(join(temp, "never"), join(rules, ".git", "info", "exclude"))
  }
  const found = await git(
    rules,
    [
      ...["-c", "core.excludesFile=/dev/null"],
      ...["check-ignore", "--no-index", "-z", "--stdin"],
    ],
    { input: `${files.join("\0")}\0` }
  ).catch((error) => {
    if (error.status === 1) return "" // none of them
    throw error
  })
  return new Set(parts(found))
}

/** The contents of blobs, by their id. */
async function blobs(folder, ids, env) {
  const all = new Map()
  if (ids.length === 0) return all
  const out = await bytes(folder, "git", ["cat-file", "--batch"], {
    env,
    input: `${ids.join("\n")}\n`,
  })
  for (let at = 0; at < out.length;) {
    const end = out.indexOf(10, at)
    const [id, , size] = out.toString("latin1", at, end).split(" ")
    const length = Number(size) || 0
    all.set(id, out.toString("latin1", end + 1, end + 1 + length))
    at = end + 1 + length + 1
  }
  return all
}

/**
 * The tree of the index in `env`, without what a save may not hold: files that are too
 * large, and new files with secrets by their name, which stay as in `base`. A key is cut
 * out of its file, but not one that `base` has there: that one is made up, for a test.
 * `leftOut` says all of it.
 */
async function treeOn(folder, temp, env, base, leftOut) {
  const raw = parts(
    await git(
      folder,
      ["diff-index", "--cached", "--raw", "-z", "--no-renames", base],
      { env }
    )
  )
  const entries = []
  for (let at = 0; at < raw.length; at += 2) {
    const [mode, newMode, id, newId] = raw[at].slice(1).split(" ")
    if (newMode !== "000000" && newMode !== "160000")
      entries.push({ file: raw[at + 1], mode, newMode, id, newId })
  }
  const asked = await git(folder, ["cat-file", "--batch-check=%(objectsize)"], {
    env,
    input: entries.map((entry) => `${entry.newId}\n`).join(""),
  })
  lines(asked).forEach((size, index) => (entries[index].size = Number(size)))
  const secret = await secretNames(
    temp,
    entries.filter(({ id }) => id === NONE).map(({ file }) => file)
  )
  let total = 0
  const small = []
  const back = []
  for (const entry of entries.sort((a, b) => a.size - b.size)) {
    if (secret.has(entry.file)) {
      back.push([entry, "holds secrets, by its name"])
      continue
    }
    total += entry.size
    if (entry.size <= FILE_LIMIT && total <= ALL_LIMIT) small.push(entry)
    else back.push([entry, "too large"])
  }
  const now = await blobs(folder, [...new Set(small.map((e) => e.newId))], env)
  const rows = back.map(([e]) => `${e.mode} ${e.id}\t${e.file}\0`)
  for (const entry of small) {
    const text = now.get(entry.newId) ?? ""
    const keys = keysIn(text)
    if (keys.size === 0) continue
    const old =
      entry.id === NONE
        ? new Set()
        : keysIn((await blobs(folder, [entry.id], env)).get(entry.id) ?? "")
    if ([...keys].every((key) => old.has(key))) continue
    const id = await git(folder, ["hash-object", "-w", "--stdin"], {
      env,
      input: Buffer.from(withoutKeys(text, old), "latin1"),
    })
    rows.push(`${entry.newMode} ${id}\t${entry.file}\0`)
    back.push([entry, "a key in it was cut out"])
  }
  for (const [entry, reason] of back) leftOut.push(`${entry.file} (${reason})`)
  if (rows.length)
    await git(folder, ["update-index", "-z", "--index-info"], {
      env,
      input: rows.join(""),
    })
  return git(folder, ["write-tree"], { env })
}

/** Whether commits that GitHub lacks have a key or a file with secrets in them. */
async function secretIn(folder, temp, tips, known) {
  const log = (...args) =>
    run(folder, "git", ["log", "--no-color", ...args, ...tips, ...known])
  const [messages, plain, solved, names] = await Promise.all([
    log("--no-patch", "--format=%B"),
    log("--no-merges", "-p", "-U0", "--text", "--format="),
    // Of a merge only the lines that neither side has: the solution of a conflict.
    log("--merges", "--cc", "-U0", "--text", "--format="),
    log("--diff-filter=A", "--name-only", "-z", "--format="),
  ])
  const added = (text, sign) =>
    lines(text)
      .filter((line) => line.startsWith(sign))
      .map((line) => line.slice(sign.length))
      .join("\n")
  const files = parts(names)
    .map((name) => name.replace(/^\n+/, ""))
    .filter(Boolean)
  if ((await secretNames(temp, files)).size) return true
  const keys = keysIn(
    [messages, added(plain, "+"), added(solved, "++")].join("\n")
  )
  if (keys.size === 0) return false
  // A key that GitHub has already is made up, for a test that was moved or copied.
  const [base] = lines(
    await git(folder, ["rev-list", "--boundary", ...tips, ...known])
  )
    .filter((line) => line.startsWith("-"))
    .map((line) => line.slice(1))
  for (const key of keys) {
    const longest = key.split("\n").sort((a, b) => b.length - a.length)[0]
    const there =
      base &&
      (await attempt(git(folder, ["grep", "-lF", "-e", longest, base, "--"])))
    if (!there) return true
  }
  return false
}

/**
 * A bundle that `git fetch <file> refs/heads/save` reads. By hand: git makes one only of
 * refs. Not compressed, so that the next one differs from it in few places.
 */
async function bundleOf(folder, commit, known, env) {
  const list = await git(folder, ["rev-list", "--boundary", commit, ...known], {
    env,
  })
  const needs = lines(list)
    .filter((line) => line.startsWith("-"))
    .map((line) => line.slice(1))
  const pack = await bytes(
    folder,
    "git",
    [
      ...["-c", "pack.compression=0", "-c", "pack.threads=1"],
      ...["pack-objects", "--revs", "--thin", "--delta-base-offset"],
      ...["--no-reuse-object", "--stdout", "-q"],
    ],
    { env, input: `${[commit, ...needs.map((sha) => `^${sha}`)].join("\n")}\n` }
  )
  const head = `# v2 git bundle\n${needs.map((sha) => `-${sha} \n`).join("")}${commit} refs/heads/save\n\n`
  return { needs, bundle: Buffer.concat([Buffer.from(head), pack]) }
}

/** The files that differ from the index, sorted by what has to happen to the index. */
async function changesOf(path, temp, leftOut) {
  const listed = parts(
    await git(path, [
      "ls-files",
      ...["-z", "-m", "-d", "-o", "--exclude-standard"],
      `--exclude-from=${join(temp, "never")}`,
    ])
  )
  // Both sides of a conflict, also when neither name is there any more.
  const conflicts = new Set(
    parts(await git(path, ["ls-files", "-u", "-z"])).map((entry) =>
      entry.slice(entry.indexOf("\t") + 1)
    )
  )
  const gone = []
  const there = []
  let modules
  for (const file of new Set([...listed, ...conflicts])) {
    if (file.includes("\ufffd")) {
      leftOut.push(`${file} (its name is not UTF-8)`)
      continue
    }
    let at
    try {
      at = lstatSync(join(path, file), { throwIfNoEntry: false })
    } catch (error) {
      if (error.code !== "ENOTDIR") throw error // a folder gave way to a file
    }
    if (at?.isDirectory()) {
      if (file.endsWith("/")) continue // a clone inside this folder
      modules ??= new Set(
        parts(await git(path, ["ls-files", "-s", "-z"]))
          .filter((entry) => entry.startsWith("160000"))
          .map((entry) => entry.slice(entry.indexOf("\t") + 1))
      )
      // A submodule at another commit, or a file that gave way to a folder.
      if (modules.has(file)) there.push(file)
      else gone.push(file)
    } else if (!at) gone.push(file)
    else if (at.size <= FILE_LIMIT) there.push(file)
    else {
      leftOut.push(`${file} (too large)`)
      if (conflicts.has(file)) gone.push(file)
    }
  }
  return { gone, there }
}

/**
 * One folder: what a save says about it, and `bundle`, the bytes of all work that GitHub
 * does not have: unpushed commits, and `onTop` of them one commit with every changed and
 * new file. `bundle` is null when GitHub has everything.
 */
export async function lookAt({ path, repo }) {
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
    knownOf(path),
  ])
  const [index, merging, picking, ...rebasing] = places.split("\n")
  const merge = lines(read(merging))
  const rebased = rebasing.map(read).find(Boolean)?.trim()
  const [last, date] = head
    ? (await git(path, ["log", "-1", "--format=%h %s%n%ct"])).split("\n")
    : ["none yet", "1000000000"]
  const unpushed = head
    ? Number(await git(path, ["rev-list", "--count", "HEAD", ...known]))
    : 0

  return apart(path, `${date} +0000`, async (temp, env) => {
    if (existsSync(index)) copyFileSync(index, env.GIT_INDEX_FILE)
    const leftOut = []
    const { gone, there } = await changesOf(path, temp, leftOut)
    if (gone.length)
      await git(path, ["update-index", "-z", "--index-info"], {
        env,
        input: gone.map((file) => `0 ${NONE}\t${file}\0`).join(""),
      })
    if (there.length)
      await git(
        path,
        ["update-index", "--add", "--replace", "--remove", "-z", "--stdin"],
        { env, input: `${there.join("\0")}\0` }
      )
    const tree = await treeOn(path, temp, env, head ?? EMPTY_TREE, leftOut)
    const files = lines(
      await git(
        path,
        ["diff-tree", "-r", "--name-status", head ?? EMPTY_TREE, tree],
        { env }
      )
    )
    const row = {
      path,
      name: basename(path),
      repo,
      // In the middle of a rebase git shows no branch.
      branch:
        shown ||
        (rebased?.startsWith("refs/heads/") ? rebased.slice(11) : null),
      head,
      last: withoutKeys(last),
      unpushed,
      changed: files.length,
      files: files.slice(0, 60),
      leftOut,
      merge,
      doing: rebased ? "a rebase" : existsSync(picking) ? "a cherry-pick" : "",
      onTop: files.length > 0 || merge.length > 0,
      bundle: null,
      needs: [],
    }
    if (!row.onTop && unpushed === 0) return row
    const save = (id, parents, message) =>
      git(
        path,
        [
          ...["commit-tree", id, "-m", message],
          ...parents.flatMap((parent) => ["-p", parent]),
        ],
        { env }
      )
    let commit = row.onTop
      ? await save(
          tree,
          head ? [head, ...merge] : [],
          `Unsaved files of ${path}`
        )
      : head
    let packed = await bundleOf(path, commit, known, env)
    if (
      (unpushed > 0 || merge.length > 0) &&
      (packed.bundle.length > BUNDLE_LIMIT ||
        (await secretIn(path, temp, [head, ...merge], known)))
    ) {
      // So the files go without these commits, on top of the last one that GitHub has.
      const range = ["HEAD", ...known]
      const oldest = lines(
        await git(path, ["rev-list", "--first-parent", ...range])
      ).at(-1)
      const base = oldest
        ? await attempt(
            git(path, ["rev-parse", "-q", "--verify", `${oldest}^`])
          )
        : head
      const said = await git(path, ["log", "--format=- %s", ...range])
      commit = await save(
        await treeOn(path, temp, env, base || EMPTY_TREE, leftOut),
        base ? [base] : [],
        withoutKeys(
          `Files of ${path}, without its commits, which have a secret or are too large\n\n${said}`
        )
      )
      packed = await bundleOf(path, commit, known, env)
      Object.assign(row, { withoutCommits: true, onTop: true, merge: [] })
    }
    if (packed.bundle.length > BUNDLE_LIMIT)
      throw new Error("its work is too large for a save. Push its branch")
    row.leftOut = [...new Set(leftOut)]
    return { ...row, ...packed, commit }
  })
}

/**
 * The commits of a clone that no folder of it shows: other branches, the branch of a
 * rebase as it was before, and stashes. Only what changed after `since`, because on a
 * person's computer a clone has branches of many sessions.
 */
export async function lookAtRest({ path, repo, clone }, since = 0) {
  const known = await knownOf(path)
  const heads = parts(
    await git(path, ["worktree", "list", "--porcelain", "-z"])
  )
    .filter((part) => part.startsWith("HEAD ") && !part.endsWith(NONE))
    .map((part) => part.slice(5))
  const tips = []
  const add = (kind, name, sha, seconds) => {
    const log = join(clone, "logs", "refs", "heads", name)
    const at =
      kind === "branch" && existsSync(log)
        ? statSync(log).mtimeMs
        : Number(seconds) * 1000
    if (at >= since) tips.push({ kind, name, sha, at })
  }
  for (const line of lines(
    await git(path, [
      "for-each-ref",
      "--format=%(objectname) %(committerdate:unix) %(refname:lstrip=2)",
      "refs/heads",
    ])
  )) {
    const [sha, seconds, ...name] = line.split(" ")
    add("branch", name.join(" "), sha, seconds)
  }
  lines(
    await attempt(git(path, ["log", "-g", "--format=%H %ct", "refs/stash"]))
  ).forEach((line, index) => add("stash", `stash-${index}`, ...line.split(" ")))
  const rows = []
  const leftOut = []
  let total = 0
  for (const { kind, name, sha } of tips.sort((a, b) => b.at - a.at)) {
    const range = [sha, ...known, ...heads]
    const ahead = Number(await git(path, ["rev-list", "--count", ...range]))
    if (ahead === 0) continue
    const label = `${kind} ${name}`
    if (rows.length === REST_LIMIT) {
      leftOut.push(`${label} (more than ${REST_LIMIT} branches and stashes)`)
      continue
    }
    await apart(path, "1000000000 +0000", async (temp, env) => {
      if (await secretIn(path, temp, [sha], [...known, ...heads]))
        return leftOut.push(`${label} (has a secret in it)`)
      // Without the heads: a bundle may only build on what GitHub has.
      const packed = await bundleOf(path, sha, known, env)
      if (total + packed.bundle.length > BUNDLE_LIMIT)
        return leftOut.push(`${label} (too large)`)
      total += packed.bundle.length
      const title = await git(path, ["log", "-1", "--format=%s", sha])
      rows.push({
        ...{ kind, name, repo, clone, ahead, commit: sha },
        ...{ title: withoutKeys(title), ...packed },
      })
    })
  }
  return { rows, leftOut }
}
