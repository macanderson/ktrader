/** git for scripts/progress.mjs: runs it, and finds the ktrader folders of this machine. */
import { execFile } from "node:child_process"
import { existsSync, readdirSync, realpathSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"

/**
 * The three repositories, by the address of a remote. The made-up ones of tests lie in the
 * folder KTRADER_CLONES. A program that runs with it sees only those, and one without it
 * only the real ones, so that no test touches real work, and nobody saves that of a test.
 */
const OURS = /macanderson\/(ktrader(?:-data|-contracts)?)(?:\.git)?\/?$/
const ADDRESS = /^(?:https?:\/\/|ssh:\/\/|git@)/
const MADE_UP = process.env.KTRADER_CLONES
const NOT_ENTERED = new Set([
  ".git",
  "node_modules",
  ".venv",
  ".next",
  ".turbo",
  ".pnpm-store",
  "__pycache__",
])

/**
 * git tells a hook in which repository it runs, and every git below that hook then works
 * there, whatever its folder is. A commit starts the saver, so these must not be passed on.
 */
const OF_ONE_REPOSITORY = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_COMMON_DIR",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_NAMESPACE",
  "GIT_PREFIX",
]
const environment = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !OF_ONE_REPOSITORY.includes(name)
    )
  ),
  GIT_TERMINAL_PROMPT: "0",
  GH_PROMPT_DISABLED: "1",
  // The lock of the index belongs to the session that works in the folder.
  GIT_OPTIONAL_LOCKS: "0",
  GIT_AUTHOR_NAME: "ktrader progress",
  GIT_AUTHOR_EMAIL: "progress@ktrader.invalid",
  GIT_COMMITTER_NAME: "ktrader progress",
  GIT_COMMITTER_EMAIL: "progress@ktrader.invalid",
}

/**
 * Runs a program and gives its output as bytes. Never waits for a password or for ever.
 * The error has the exit code in `status`.
 */
export const bytes = (
  cwd,
  program,
  args,
  { input, env = {}, wait = 60_000 } = {}
) =>
  new Promise((resolve, reject) => {
    let last
    const child = execFile(
      program,
      args,
      {
        cwd,
        encoding: "buffer",
        // SIGTERM lets git end the programs that it started. SIGKILL would leave them.
        timeout: wait,
        maxBuffer: 256 * 1024 * 1024,
        env: { ...environment, ...env },
      },
      (error, out, err) => {
        clearTimeout(last)
        if (!error) return resolve(out)
        const text = String(err).trim().split("\n").slice(-4).join(" ")
        const late = error.killed ? `no end after ${wait / 1000} seconds. ` : ""
        reject(
          Object.assign(
            new Error(`${program} ${args[0]}: ${late}${text || error.message}`),
            { status: error.code }
          )
        )
      }
    )
    last = setTimeout(() => child.kill("SIGKILL"), wait + 5000)
    child.stdin.on("error", () => {}) // the program ended before it read all
    child.stdin.end(input ?? "")
  })

export const run = async (...args) => (await bytes(...args)).toString("utf8")

export const git = async (cwd, args, options) =>
  (await run(cwd, "git", args, options)).trimEnd()

export const lines = (text) => text.split("\n").filter(Boolean)
export const parts = (text) => text.split("\0").filter(Boolean)
export const attempt = async (promise, otherwise = "") =>
  promise.catch(() => otherwise)

/** The remotes of a folder that are one of the three repositories: [{ name, repo }], origin first. */
export async function remotesOf(folder) {
  const urls = await attempt(
    git(folder, ["config", "--get-regexp", "^remote\\..*\\.url$"])
  )
  return lines(urls)
    .map((line) => {
      const url = line.slice(line.indexOf(" ") + 1)
      const ours = MADE_UP ? url.includes(MADE_UP) : ADDRESS.test(url)
      return {
        name: line.slice("remote.".length, line.indexOf(".url ")),
        repo: ours ? OURS.exec(url)?.[1] : undefined,
      }
    })
    .filter(({ repo }) => repo)
    .sort((a, b) => (b.name === "origin") - (a.name === "origin"))
}

function clonesBelow(folder, depth, found) {
  let entries
  try {
    entries = readdirSync(folder, { withFileTypes: true })
  } catch {
    return // removed a moment ago, or not readable for us
  }
  if (entries.some((entry) => entry.name === ".git")) found.add(folder)
  if (depth === 0) return
  for (const entry of entries)
    if (entry.isDirectory() && !NOT_ENTERED.has(entry.name))
      clonesBelow(join(folder, entry.name), depth - 1, found)
}

/** The folder of a clone or worktree that a path lies in, or null. `seen` is a cache. */
function topOf(path, seen) {
  if (seen.has(path)) return seen.get(path)
  const above = dirname(path)
  const top = existsSync(join(path, ".git"))
    ? path
    : above === path
      ? null
      : topOf(above, seen)
  seen.set(path, top)
  return top
}

/**
 * Every ktrader folder: [{ path, repo, clone }], where worktrees of one clone have the same
 * `clone`. `roots` is [[folder, how deep], ...]: all that lies there, with every worktree.
 * `used` are paths that a session worked with: only the folder that each one lies in,
 * because on a person's computer the other worktrees belong to other sessions.
 */
export async function findFolders(roots, used = []) {
  const found = new Set()
  for (const [root, depth] of roots) clonesBelow(root, depth, found)
  for (const path of [...found])
    for (const part of parts(
      await attempt(git(path, ["worktree", "list", "--porcelain", "-z"]))
    ))
      if (part.startsWith("worktree ")) found.add(part.slice(9))
  const seen = new Map()
  for (const path of used) {
    const top = topOf(path.replace(/^~(?=\/)/, homedir()), seen)
    if (top) found.add(top)
  }
  const result = new Map()
  for (const place of found) {
    if (!existsSync(join(place, ".git"))) continue
    const path = realpathSync(place)
    if (result.has(path)) continue
    const repo = (await remotesOf(path))[0]?.repo
    const clone =
      repo &&
      (await attempt(
        git(path, ["rev-parse", "--path-format=absolute", "--git-common-dir"])
      ))
    if (clone) result.set(path, { path, repo, clone })
  }
  return [...result.values()].sort((a, b) => a.path.localeCompare(b.path))
}
