/** Bundles of what GitHub does not have, without secrets. For folder.mjs and rest.mjs. */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { attempt, bytes, git, lines, parts, remotesOf, run } from "./git.mjs"
import { JUNK, SECRET_NAMES, keysIn, withoutKeys } from "./keys.mjs"

export const FILE_LIMIT = 10_000_000
/** Of all changed files of a folder. Below BUNDLE_LIMIT, so that the small ones always fit. */
export const ALL_LIMIT = 30_000_000
export const BUNDLE_LIMIT = 40_000_000
/** git knows this tree without having it. */
export const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904"
export const NONE = "0".repeat(40)

export const read = (path) =>
  existsSync(path) ? readFileSync(path, "utf8") : ""

/**
 * git with an index in a temporary folder. With a split index or a file monitor, git would
 * write into the clone, or believe what the monitor said about another index.
 */
export const gitIndex = (path, args, options) =>
  git(
    path,
    [...["-c", "core.splitIndex=false", "-c", "core.fsmonitor=false"], ...args],
    options
  )

export const placeOf = (path, name) =>
  git(path, ["rev-parse", "--path-format=absolute", "--git-path", name])

/**
 * Runs `work` with a temporary folder, and with settings that keep new objects and the index
 * in there. The same files with the same date make the same commit, so a save without news
 * costs nothing.
 */
export async function apart(path, date, work) {
  const temp = mkdtempSync(join(tmpdir(), "ktrader-progress-"))
  try {
    mkdirSync(join(temp, "objects"))
    writeFileSync(join(temp, "junk"), JUNK)
    return await work(temp, {
      GIT_INDEX_FILE: join(temp, "index"),
      GIT_OBJECT_DIRECTORY: join(temp, "objects"),
      GIT_ALTERNATE_OBJECT_DIRECTORIES: await placeOf(path, "objects"),
      GIT_AUTHOR_DATE: date,
      GIT_COMMITTER_DATE: date,
    })
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}

/**
 * What GitHub has now, as arguments for rev-list. A cloud clone is cut off after some
 * commits, and those at the cut came from GitHub too, also when no branch leads to them.
 */
export const knownOf = async (path) => [
  "--not",
  ...(await remotesOf(path)).map(({ name }) => `--remotes=${name}`),
  ...lines(read(await placeOf(path, "shallow"))),
]

/** A file that a save left out: false when it only names a secret. */
export const isWork = (what) =>
  !/\((?:holds secrets, by its name|a key in it was cut out)\)$/.test(what)
/** The first 20 names, work first: a folder with data can have thousands of large files. */
export function shortOf(leftOut) {
  const all = [...new Set(leftOut)].sort((a, b) => isWork(b) - isWork(a))
  return all.length > 20 ? [...all.slice(0, 20), "and more like these"] : all
}

/**
 * How many commits of `range` were never on GitHub. `seen` are commits that were: after a
 * squash merge the branch is deleted there, and its commits look as if nobody pushed them.
 */
export const countNew = async (path, range, seen) =>
  Number(
    await git(
      path,
      // The last --not ends the one in `range`. Without it, older versions of git would turn
      // around what stands in the input too.
      ["rev-list", "--count", "--ignore-missing", ...range, "--not", "--stdin"],
      { input: [...seen].map((sha) => `^${sha}\n`).join("") }
    )
  )

/** Which of these files hold secrets by their name, whatever the project ignores. */
async function secretNames(temp, files) {
  if (files.length === 0) return new Set()
  const rules = join(temp, "rules")
  if (!existsSync(rules)) {
    await git(temp, ["init", "-q", rules])
    mkdirSync(join(rules, ".git", "info"), { recursive: true })
    writeFileSync(join(rules, ".git", "info", "exclude"), SECRET_NAMES)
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
export async function treeOn(folder, temp, env, base, leftOut) {
  const raw = parts(
    await gitIndex(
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
    await gitIndex(folder, ["update-index", "-z", "--index-info"], {
      env,
      input: rows.join(""),
    })
  return gitIndex(folder, ["write-tree"], { env })
}

export const commitTree = (path, env, tree, parents, message) =>
  git(
    path,
    [
      ...["commit-tree", tree, "-m", message],
      ...parents.flatMap((parent) => ["-p", parent]),
    ],
    { env }
  )

/**
 * One commit with the files of the index in `env`, on top of the last commit below `tip`
 * that GitHub has: for commits that no save may hold.
 */
export async function filesOnly(path, temp, env, tip, known, leftOut, title) {
  const range = tip ? [tip, ...known] : null
  const oldest =
    range &&
    lines(await git(path, ["rev-list", "--first-parent", ...range])).at(-1)
  const base = oldest
    ? await attempt(git(path, ["rev-parse", "-q", "--verify", `${oldest}^`]))
    : tip
  const said = range && (await git(path, ["log", "--format=- %s", ...range]))
  const tree = await treeOn(path, temp, env, base || EMPTY_TREE, leftOut)
  return commitTree(
    path,
    env,
    tree,
    base ? [base] : [],
    withoutKeys(`${title}, without its commits\n\n${said ?? ""}`)
  )
}

/** Why a save may not hold these commits, or null. */
export async function badIn(folder, temp, { bundle }, tips, known) {
  if (await secretIn(folder, temp, tips, known)) return "a secret in a commit"
  return bundle.length > BUNDLE_LIMIT ? "the size of its commits" : null
}

/** Whether commits that GitHub lacks have a key or a file with secrets in them. */
async function secretIn(folder, temp, tips, known) {
  const log = (...args) =>
    run(folder, "git", [
      ...["log", "--no-color", "--no-renames", ...args, ...tips, ...known],
    ])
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
export async function bundleOf(folder, commit, known, env) {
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
