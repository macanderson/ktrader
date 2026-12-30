/**
 * The saves and claims of all sessions, on GitHub in the private macanderson/ktrader-data.
 *
 *   progress/<session>   one commit: status.json, progress.md and the bundles. Each save
 *                        replaces the one before. "<session>.<machine>" is what a cloud
 *                        session had on a machine that is gone.
 *   claims/<lane>        one commit without a parent: claim.json, who works on the lane.
 *
 * Branches and no other refs, because a cloud session may push nothing else. A cloud
 * session cannot delete one either: .github/workflows/progress.yml of ktrader-data does.
 */
import { existsSync, mkdirSync, rmSync } from "node:fs"
import { join } from "node:path"

import { attempt, bytes, git, lines, parts } from "./git.mjs"

/** KTRADER_PROGRESS_REMOTE is for tests. */
export const PRIVATE =
  process.env.KTRADER_PROGRESS_REMOTE ??
  "https://github.com/macanderson/ktrader-data.git"
const FETCH = ["fetch", "-q", "--no-tags", "--no-write-fetch-head"]

const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

export class Store {
  /** The saver has one of its own per session, "saves/<session>.git". */
  constructor(home, name = "read.git") {
    this.path = join(home, name)
  }

  /** `fresh` empties it: nothing in it is the only copy. */
  async open({ fresh = false } = {}) {
    if (fresh) rmSync(this.path, { recursive: true, force: true })
    if (existsSync(join(this.path, "HEAD"))) return this
    mkdirSync(this.path, { recursive: true })
    await git(this.path, ["init", "-q", "--bare"])
    return this
  }

  /** One commit that holds `files`: { name: text or bytes }. */
  async commit(files, message, { parents = [], env } = {}) {
    const rows = []
    for (const [name, content] of Object.entries(files)) {
      const id = await git(this.path, ["hash-object", "-w", "--stdin"], {
        input: content,
      })
      rows.push(`100644 blob ${id}\t${name}\n`)
    }
    const tree = await git(this.path, ["mktree"], { input: rows.join("") })
    return git(
      this.path,
      [
        ...["commit-tree", tree, "-m", message],
        ...parents.flatMap((parent) => ["-p", parent]),
      ],
      { env }
    )
  }

  push(...args) {
    return git(
      this.path,
      ["-c", "push.negotiate=false", "push", "-q", ...args],
      { wait: 90_000 }
    )
  }

  /**
   * Replaces the save of a session. Throws when GitHub does not have it afterwards.
   *
   * Each bundle is also a commit of its own without a date, and those are the parents of the
   * save. So git sees which bundles GitHub has from the last save, and sends only new ones.
   */
  async save(session, files, message, { last = true } = {}) {
    const date = "1000000000 +0000"
    const env = { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date }
    const parents = []
    for (const [name, content] of Object.entries(files))
      if (name.endsWith(".bundle"))
        parents.push(await this.commit({ [name]: content }, name, { env }))
    const commit = await this.commit(files, message, { parents })
    await this.push(
      "--force",
      PRIVATE,
      `${commit}:refs/heads/progress/${session}`
    )
    if (last) await git(this.path, ["update-ref", "refs/last", commit])
    await git(this.path, ["prune", "--expire=now"])
    return commit
  }

  /** The save that GitHub has of a session: { commit, status, file(name) }, or null. */
  async last(session) {
    const ref = `refs/heads/progress/${session}`
    if (
      !(await attempt(
        git(this.path, ["rev-parse", "-q", "--verify", "refs/last"])
      ))
    ) {
      const there = await git(this.path, ["ls-remote", PRIVATE, ref], {
        wait: 30_000,
      })
      if (!there) return null
      await git(this.path, [...FETCH, PRIVATE, `+${ref}:refs/last`], {
        wait: 180_000,
      })
    }
    const commit = await git(this.path, ["rev-parse", "refs/last"])
    const status = await this.json(commit, "status.json")
    if (!status) return null
    status.rest ??= []
    return { commit, status, file: (name) => this.file(commit, name) }
  }

  /**
   * Puts what a cloud session had on a machine that is gone apart, before its first save from
   * the new machine replaces it. Returns the name, which is also that of its lane.
   */
  async setAside({ commit, status, file }) {
    const { session, machineId } = status
    const name = `${session}.${machineId}`
    const names = parts(
      await git(this.path, ["ls-tree", "-z", "--name-only", commit])
    )
    const files = {}
    for (const one of names) files[one] = await file(one)
    files["status.json"] = JSON.stringify(
      { ...status, session: name, of: session },
      null,
      2
    )
    await this.save(name, files, `the machine is gone: ${status.title}`, {
      last: false,
    })
    await git(this.path, ["update-ref", "-d", "refs/last"])
    return name
  }

  /** The copies that the owner's computer made: Map of ref to commit. */
  async copies() {
    const found = await git(this.path, ["ls-remote", PRIVATE, "refs/wip/*"], {
      wait: 30_000,
    })
    return new Map(lines(found).map((line) => line.split("\t").reverse()))
  }

  /**
   * Fetches every save and claim, and the notes on the branch `handoff`. Several agents of
   * a machine can do this at once, and git then refuses all but one.
   */
  async fetch() {
    for (let n = 1; ; n++)
      try {
        return await git(
          this.path,
          [
            ...[...FETCH, "--prune", PRIVATE],
            "+refs/heads/progress/*:refs/saves/*",
            "+refs/heads/claims/*:refs/claims/*",
            "+refs/heads/handoff:refs/notes-of/handoff",
          ],
          { wait: 180_000 }
        )
      } catch (error) {
        if (
          !/cannot lock ref|\.lock'?: File exists|unable to lock/i.test(
            error.message
          )
        )
          throw error
        if (n === 30)
          throw new Error(
            `${error.message} When no other list or take runs, delete the folder ${this.path} and try again.`
          )
        await sleep(200 + 40 * (process.pid % 10) + 50 * n)
      }
  }

  async names(prefix) {
    const text = await git(this.path, [
      "for-each-ref",
      "--format=%(objectname) %(refname)",
      `refs/${prefix}/`,
    ])
    return lines(text).map((line) => {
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

  /** The claims of some lanes as GitHub has them now: [{ lane, commit, ...claim }]. */
  async claimsOf(lanes) {
    const found = await git(
      this.path,
      ["ls-remote", PRIVATE, ...lanes.map((id) => `refs/heads/claims/${id}`)],
      { wait: 30_000 }
    )
    const claims = []
    for (const line of lines(found)) {
      const [commit, ref] = line.split("\t")
      if (!(await attempt(git(this.path, ["cat-file", "-t", commit]))))
        await git(this.path, [...FETCH, PRIVATE, ref], { wait: 30_000 })
      const claim = await this.json(commit, "claim.json")
      if (claim)
        claims.push({
          ...claim,
          commit,
          lane: ref.slice("refs/heads/claims/".length),
        })
    }
    return claims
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
    return true
  }
}
