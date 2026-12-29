/**
 * Refuses a migration that is dated earlier than the newest one on the main branch.
 * Two branches each make a migration; the one that was made first is merged last.
 * Its date is then in the past, and the deploy step refuses to apply it. This says
 * so while it is still easy to change.
 *
 *   node packages/db/scripts/check-order.ts [the branch it will be merged into]
 *
 * The branch is origin/main unless another one is given. Ends with 0 when the order
 * is fine, with 1 and the name of the migration when it is not, and with 2 when it
 * could not look. Runs on plain Node 22: no build, no packages.
 */
import { execFileSync } from "node:child_process"
import { readFileSync, realpathSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const FOLDER = "packages/db/migrations"

export interface Entry {
  tag: string
  /** Epoch milliseconds. */
  when: number
}

/** What is wrong with the order, or null. `base` is the list on the branch it will be merged into. */
export function orderProblem(
  base: readonly Entry[],
  here: readonly Entry[]
): string | null {
  const newest = base.reduce<Entry | null>(
    (best, entry) => (best && best.when >= entry.when ? best : entry),
    null
  )
  const onBase = new Map(base.map(({ tag, when }) => [tag, when]))
  let before: Entry | null = null
  for (const entry of here) {
    const there = onBase.get(entry.tag)
    if (there !== undefined && there !== entry.when)
      return `Migration ${entry.tag} has another date than on the main branch. One that is merged may not change: make a new one.`
    if (there === undefined && newest && entry.when <= newest.when)
      return `Migration ${entry.tag} is dated ${day(entry)}, which is not later than ${newest.tag} of ${day(newest)} on the main branch. It would never be applied. Take in the main branch, delete this migration and generate it again.`
    if (before && entry.when <= before.when)
      return `Migration ${entry.tag} comes after ${before.tag} in the list, but is not dated later. Generate it again.`
    before = entry
  }
  return null
}

const day = ({ when }: Entry): string => new Date(when).toISOString()

/** Looks at the repository that contains `folder`. */
export function checkOrder(ref: string, folder: string): string | null {
  const git = (...args: string[]): string =>
    execFileSync("git", args, {
      cwd: folder,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 64 * 1024 * 1024,
    })
  const root = git("rev-parse", "--show-toplevel").trim()
  const there = (path: string): string =>
    git("show", `${ref}:${FOLDER}/${path}`)
  const here = (path: string): string =>
    readFileSync(join(root, FOLDER, path), "utf8")
  const entries = (journal: string): Entry[] =>
    (JSON.parse(journal) as { entries: Entry[] }).entries

  const base = entries(there("meta/_journal.json"))
  const ours = entries(here("meta/_journal.json"))
  const problem = orderProblem(base, ours)
  if (problem) return problem
  const kept = new Set(ours.map(({ tag }) => tag))
  for (const { tag } of base)
    if (kept.has(tag) && there(`${tag}.sql`) !== here(`${tag}.sql`))
      return `The text of migration ${tag} is not the one on the main branch. One that is merged may not change: make a new one.`
  return null
}

function main(ref = "origin/main"): number {
  try {
    const problem = checkOrder(ref, process.cwd())
    if (problem) {
      process.stderr.write(`${problem}\n`)
      return 1
    }
    process.stdout.write(`Every new migration is later than those on ${ref}.\n`)
    return 0
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    process.stderr.write(
      `Could not compare the migrations with ${ref}. In CI, fetch that branch first.\n${reason}\n`
    )
    return 2
  }
}

const started = process.argv[1]
if (started && realpathSync(started) === fileURLToPath(import.meta.url))
  process.exitCode = main(process.argv[2])
