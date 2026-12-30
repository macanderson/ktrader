/**
 * The saves and claims of all sessions, on GitHub in the private macanderson/ktrader-data.
 *
 *   progress/<session>   one commit without a parent: status.json, progress.md and one
 *                        bundle per folder. Each save replaces the one before.
 *   claims/<lane>        one commit without a parent: claim.json, who works on the lane.
 *
 * Branches and no other refs, because a cloud session may push nothing else. A cloud
 * session cannot delete one either: .github/workflows/progress.yml of ktrader-data does.
 */
import { existsSync, mkdirSync, rmSync } from "node:fs"
import { join } from "node:path"

import { bytes, git } from "./git.mjs"

/** KTRADER_PROGRESS_REMOTE is for tests. */
export const PRIVATE =
  process.env.KTRADER_PROGRESS_REMOTE ??
  "https://github.com/macanderson/ktrader-data.git"

export class Store {
  /** The saver has a folder of its own, "saves.git", which nobody else touches. */
  constructor(home, name = "read.git") {
    this.path = join(home, name)
  }

  /** `fresh` empties it: every save writes new objects, and nothing in it is the only copy. */
  async open({ fresh = false } = {}) {
    if (fresh) rmSync(this.path, { recursive: true, force: true })
    if (existsSync(join(this.path, "HEAD"))) return this
    mkdirSync(this.path, { recursive: true })
    await git(this.path, ["init", "-q", "--bare"])
    return this
  }

  /** One commit that holds `files`: { name: text or bytes }. */
  async commit(files, message) {
    const rows = []
    for (const [name, content] of Object.entries(files)) {
      const id = await git(this.path, ["hash-object", "-w", "--stdin"], {
        input: content,
      })
      rows.push(`100644 blob ${id}\t${name}\n`)
    }
    const tree = await git(this.path, ["mktree"], { input: rows.join("") })
    return git(this.path, ["commit-tree", tree, "-m", message])
  }

  push(...args) {
    return git(
      this.path,
      ["-c", "push.negotiate=false", "push", "-q", ...args],
      { wait: 90_000 }
    )
  }

  /** Replaces the save of a session. Throws when GitHub does not have it afterwards. */
  async save(session, files, message) {
    const commit = await this.commit(files, message)
    await this.push(
      "--force",
      PRIVATE,
      `${commit}:refs/heads/progress/${session}`
    )
    return commit
  }

  /** Fetches every save and claim, and the notes on the branch `handoff`. */
  async fetch() {
    await git(
      this.path,
      [
        ...["fetch", "-q", "--prune", "--no-tags", PRIVATE],
        "+refs/heads/progress/*:refs/saves/*",
        "+refs/heads/claims/*:refs/claims/*",
        "+refs/heads/handoff:refs/notes-of/handoff",
      ],
      { wait: 180_000 }
    )
  }

  async names(prefix) {
    const text = await git(this.path, [
      "for-each-ref",
      "--format=%(objectname) %(refname)",
      `refs/${prefix}/`,
    ])
    return text
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [commit, ref] = line.split(" ")
        return { commit, name: ref.slice(`refs/${prefix}/`.length) }
      })
  }

  /** The bytes of one file of a commit, or null. */
  file(commit, name) {
    return bytes(this.path, "git", ["show", `${commit}:${name}`]).catch(
      () => null
    )
  }

  async json(commit, name) {
    try {
      return JSON.parse(String(await this.file(commit, name)))
    } catch {
      return null
    }
  }

  /**
   * Writes the claim of a lane if nobody wrote one since `seen` was read ("" for none).
   * GitHub compares and writes in one step, so of two sessions only one gets true.
   */
  async claim(lane, claim, seen) {
    const ref = `refs/heads/claims/${lane}`
    const commit = await this.commit(
      { "claim.json": `${JSON.stringify(claim, null, 2)}\n` },
      `${claim.state}: ${lane} by ${claim.session}`
    )
    try {
      await this.push(
        `--force-with-lease=${ref}:${seen}`,
        PRIVATE,
        `${commit}:${ref}`
      )
    } catch (error) {
      if (/stale info|rejected|fetch first|already exists/.test(error.message))
        return false
      throw error
    }
    await git(this.path, ["update-ref", `refs/claims/${lane}`, commit])
    return true
  }
}
