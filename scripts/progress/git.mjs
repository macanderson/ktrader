/** git for scripts/progress.mjs: runs it, and finds the ktrader folders of this machine. */
import { spawn } from "node:child_process"
import { existsSync, readdirSync, realpathSync } from "node:fs"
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

/** A problem that the reader can act on. Shown without a stack. */
export class Problem extends Error {}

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
    // In a group of its own, because git starts programs for a push that outlive it.
    const child = spawn(program, args, {
      ...{ cwd, detached: true, env: { ...environment, ...env } },
    })
    const out = []
    const err = []
    let late = ""
    const clock = setTimeout(() => {
      late = `no end after ${wait / 1000} seconds. `
      try {
        process.kill(-child.pid, "SIGKILL")
      } catch {
        // It ended by itself a moment ago.
      }
    }, wait)
    const fail = (text, status) => {
      clearTimeout(clock)
      const said = String(Buffer.concat(err)).trim().split("\n").slice(-4)
      const words = said.join(" ") || text
      reject(
        Object.assign(new Error(`${program} ${args[0]}: ${late}${words}`), {
          status,
        })
      )
    }
    child.stdout.on("data", (part) => out.push(part))
    child.stderr.on("data", (part) => err.push(part))
    child.on("error", (error) => fail(error.message))
    child.on("close", (status, signal) => {
      if (status !== 0) return fail(`ended with ${signal ?? status}`, status)
      clearTimeout(clock)
      resolve(Buffer.concat(out))
    })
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
  const urls = await git(folder, [
    ...["config", "--get-regexp", "^remote\\..*\\.url$"],
  ]).catch((error) => {
    if (error.status === 1) return "" // it has none
    throw error
  })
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

/** Every worktree of a clone: [{ path, head, branch }], also those whose folder is gone. */
export async function treesOf(folder) {
  const text = await git(folder, ["worktree", "list", "--porcelain", "-z"])
  return text
    .split("\0\0")
    .map((block) => parts(block))
    .filter((block) => block.length)
    .map((block) => {
      const field = (name) =>
        block.find((one) => one.startsWith(`${name} `))?.slice(name.length + 1)
      const head = field("HEAD")
      return {
        path: field("worktree"),
        head: /^0*$/.test(head ?? "") ? null : head,
        branch: field("branch")?.replace("refs/heads/", ""),
      }
    })
}

/**
 * ktrader folders: [{ path, repo, clone }], where worktrees of one clone have the same `clone`.
 * `roots` is [[folder, how deep], ...]: all that lies there. `paths`: the folder that each one
 * lies in. `trees`: also every other worktree of what was found.
 */
export async function findFolders({ roots = [], paths = [], trees = false }) {
  const found = new Set()
  for (const [root, depth] of roots) clonesBelow(root, depth, found)
  const seen = new Map()
  for (const path of paths) {
    const top = topOf(path, seen)
    if (top) found.add(top)
  }
  const result = new Map()
  const clones = new Set()
  // The set grows while the worktrees come in.
  for (const place of found) {
    if (!existsSync(join(place, ".git"))) continue
    const path = realpathSync(place)
    if (result.has(path)) continue
    const repo = (await attempt(remotesOf(path), []))[0]?.repo
    const clone =
      repo &&
      (await attempt(
        git(path, ["rev-parse", "--path-format=absolute", "--git-common-dir"])
      ))
    if (!clone) continue
    result.set(path, { path, repo, clone })
    if (!trees || clones.has(clone)) continue
    clones.add(clone)
    for (const tree of await attempt(treesOf(path), [])) found.add(tree.path)
  }
  return [...result.values()].sort((a, b) => a.path.localeCompare(b.path))
}
