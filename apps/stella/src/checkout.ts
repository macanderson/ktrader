/**
 * The checkout of a session, `<dir>/trees/<id>`. It can be made again at any time: what counts
 * is pushed, and the conversation is kept elsewhere. So old ones are deleted.
 */
import { existsSync } from "node:fs"
import path from "node:path"

import type { Command } from "./command"

export interface Checkouts {
  folder(id: string): string
  /** Makes it, unless it is there. */
  prepare(session: {
    id: string
    repository: string
    branch: string
    base: string | null
  }): Promise<void>
  remove(id: string): Promise<void>
}

const CLONE_MS = 10 * 60_000

export function openCheckouts({
  dir,
  run,
  env,
  origin = (repository) => `https://github.com/${repository}.git`,
}: {
  dir: string
  /** Runs as the user who owns the checkouts. */
  run: Command
  env: () => NodeJS.ProcessEnv
  origin?: (repository: string) => string
}): Checkouts {
  const folder = (id: string): string => path.join(dir, "trees", id)
  /** No whole checkout: one that is being made or deleted. */
  const halfOf = (id: string): string => `${folder(id)}.half`
  return {
    folder,
    async prepare({ id, repository, branch, base }) {
      const tree = folder(id)
      if (existsSync(tree)) return
      const half = halfOf(id)
      const git = (...args: string[]) =>
        run("git", args, { env: env(), timeoutMs: CLONE_MS })
      await run("rm", ["-rf", half])
      await git("clone", "--quiet", origin(repository), half)
      const inHalf = (...args: string[]) => git("-C", half, ...args)
      const isPushed = await inHalf(
        "rev-parse",
        "--verify",
        "--quiet",
        `refs/remotes/origin/${branch}`
      ).then(
        () => true,
        () => false
      )
      const from = isPushed
        ? `origin/${branch}`
        : base === null
          ? "origin/HEAD"
          : `origin/${base}`
      await inHalf("checkout", "--quiet", "--no-track", "-B", branch, from)
      await inHalf("config", "push.autoSetupRemote", "true")
      // Moved into place, so that a clone that was cut off is not taken for a whole one.
      await run("mv", [half, tree])
    },
    async remove(id) {
      const half = halfOf(id)
      if (existsSync(half)) await run("rm", ["-rf", half])
      if (!existsSync(folder(id))) return
      // Out of its place first, so that one that was cut off here is not taken for a whole one.
      await run("mv", [folder(id), half])
      await run("rm", ["-rf", half])
    },
  }
}
