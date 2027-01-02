/** Makes the clones for the folders of a lane, for restore.mjs. */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { join } from "node:path"

import { attempt, git } from "./git.mjs"
import { WORK, lives } from "./machine.mjs"

const HUB = process.env.KTRADER_CLONES ?? "https://github.com/macanderson"
const SHARED = join(WORK, ".shared")
/** One checkout of ktrader-data with its `data/` has 3 GB. */
export const SLOW = { wait: 600_000 }
/**
 * What a checkout leaves out. Ten folders of one lane with all of it once filled the disk of a
 * machine, and the work of everybody on it stopped. git takes a hidden file for unchanged.
 */
export const HIDDEN = { "ktrader-data": "data" }
const MAIN = "+refs/heads/main:refs/heads/main"

/**
 * The commits of main, once per machine, because ktrader-data has 2 GB of them. Every clone
 * of a lane borrows from here, so git must never clean up in it. Null when that fails: the
 * clone then gets a copy of its own.
 */
async function sharedOf(repo) {
  const path = join(SHARED, `${repo}.git`)
  try {
    if (!existsSync(path)) {
      mkdirSync(SHARED, { recursive: true })
      // <repo>.git.<process>-<random>. One whose process was stopped is of no use.
      const start = `${repo}.git.`
      for (const name of readdirSync(SHARED))
        if (
          name.startsWith(start) &&
          !lives(parseInt(name.slice(start.length)))
        )
          rmSync(join(SHARED, name), { recursive: true })
      const mine = mkdtempSync(join(SHARED, `${start}${process.pid}-`))
      await git(SHARED, ["init", "-q", "--bare", "-b", "main", mine])
      await git(mine, ["config", "gc.auto", "0"])
      await git(mine, ["remote", "add", "origin", `${HUB}/${repo}.git`])
      await git(mine, ["fetch", "-q", "--no-tags", "origin", MAIN], SLOW)
      try {
        renameSync(mine, path)
      } catch {
        rmSync(mine, { recursive: true }) // another `take` was faster
      }
    }
    // Two at the same time get in each other's way. Then a clone fetches a little more.
    await attempt(git(path, ["fetch", "-q", "--no-tags", "origin", MAIN], SLOW))
    return path
  } catch {
    return null
  }
}

/** The clones in the folder of one lane. */
export class Clones {
  #folder
  #made = new Map()
  /** Clones that have a commit checked out. */
  #used = new Set()

  constructor(folder) {
    this.#folder = folder
  }

  /** The clone of a repository. Nothing is checked out in it yet. */
  of(repo) {
    if (!this.#made.has(repo)) this.#made.set(repo, this.#make(repo))
    return this.#made.get(repo)
  }

  /** The repositories that have a clone here. */
  repos() {
    return [...this.#made.keys()]
  }

  async #make(repo) {
    const clone = join(this.#folder, repo)
    const shared = await sharedOf(repo)
    await git(this.#folder, ["init", "-q", "-b", "main", clone])
    if (shared)
      writeFileSync(
        join(clone, ".git", "objects", "info", "alternates"),
        `${join(shared, "objects")}\n`
      )
    await git(clone, ["remote", "add", "origin", `${HUB}/${repo}.git`])
    // Saves of other sessions are large, and no clone needs them.
    for (const name of ["progress", "claims"])
      await git(clone, [
        ...["config", "--add", "remote.origin.fetch"],
        `^refs/heads/${name}/*`,
      ])
    await git(clone, ["fetch", "-q", "origin"], SLOW)
    await git(clone, ["remote", "set-head", "origin", "main"])
    // Every worktree of the clone begins with the same patterns.
    if (HIDDEN[repo])
      await git(clone, [
        ...["sparse-checkout", "set", "--no-cone"],
        ...["/*", `!/${HIDDEN[repo]}/`],
      ])
    return clone
  }

  /**
   * A folder with a commit checked out. For the first one that is the clone itself, and the
   * next ones are worktrees with the name that `name` gives.
   */
  async checkOut(repo, commit, name) {
    const clone = await this.of(repo)
    const first = !this.#used.has(repo)
    const place = first ? clone : join(this.#folder, name)
    await git(
      clone,
      first
        ? ["switch", "-q", "--detach", commit]
        : ["worktree", "add", "-q", "--detach", place, commit],
      SLOW
    )
    this.#used.add(repo)
    return place
  }

  /** Checks out main in the clones that have nothing else, and returns them. */
  async rest() {
    const left = []
    for (const [repo, made] of this.#made) {
      if (this.#used.has(repo)) continue
      const clone = await attempt(made, null)
      if (!clone) continue
      await git(clone, ["switch", "-q", "-C", "main", "origin/main"], SLOW)
      this.#used.add(repo)
      left.push(clone)
    }
    return left
  }
}
