/** What GitHub and the notes on the branch `handoff` say about open work, for lanes.mjs. */
import { git, run } from "./git.mjs"

export const REPOS = ["ktrader", "ktrader-data", "ktrader-contracts"]
/**
 * Branches that hold no work of their own. One called like a repository is a folder without a
 * branch that `take` once put back under the folder's name: every note names a repository.
 */
export const NO_WORK = new RegExp(
  `^(?:main|handoff.*|(?:progress|claims)/.*|${REPOS.join("|")})$`
)

const api = async (path) => JSON.parse(await run(".", "gh", ["api", path]))

/** All pages. `gh api --paginate` can stop after the first one without a word. */
async function pages(path, most = 10) {
  const all = []
  for (let page = 1; page <= most; page++) {
    const some = await api(
      `${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`
    )
    all.push(...some)
    if (some.length < 100) break
  }
  return all
}

/** What the checks of a commit say, in a few words. */
export function checksOf(runs) {
  const failed = runs
    .filter((r) =>
      /failure|timed_out|cancelled|action_required/.test(r.conclusion)
    )
    .map((r) => r.name)
  const left = runs.filter((r) => r.status !== "completed").length
  if (runs.length === 0) return "no checks"
  if (failed.length) return `failed: ${failed.join(", ")}`
  return left ? `${left} of ${runs.length} still run` : "all green"
}

/** What GitHub knows of one repository. Swapped for made-up answers in tests. */
export async function readRepository(repo) {
  const at = `repos/macanderson/${repo}`
  const [all, closed, branches, issues] = await Promise.all([
    pages(`${at}/pulls?state=open`),
    pages(`${at}/pulls?state=closed&sort=updated&direction=desc`, 4),
    pages(`${at}/branches`),
    pages(`${at}/issues?state=open`),
  ])
  // From a copy of the repository that belongs to somebody else: no work of ours.
  const isOurs = (pull) => pull.head.repo?.full_name === `macanderson/${repo}`
  const open = all.filter(isOurs)
  const pulls = await Promise.all(
    open.map(async (pull) => {
      const [head, checks] = await Promise.all([
        api(`${at}/commits/${pull.head.sha}`),
        api(`${at}/commits/${pull.head.sha}/check-runs?per_page=100`),
      ])
      return {
        number: pull.number,
        title: pull.title,
        draft: pull.draft,
        branch: pull.head.ref,
        base: pull.base.ref,
        url: pull.html_url,
        head: pull.head.sha,
        checks: checksOf(checks.check_runs),
        changedAt: Date.parse(head.commit.committer.date),
      }
    })
  )
  const ended = new Set(
    closed.map((pull) => `${pull.head.ref} ${pull.head.sha}`)
  )
  const withPull = new Set(pulls.map((pull) => pull.branch))
  const loose = []
  for (const { name, commit } of branches) {
    if (NO_WORK.test(name) || withPull.has(name)) continue
    if (ended.has(`${name} ${commit.sha}`)) continue
    const [compared, last] = await Promise.all([
      api(`${at}/compare/main...${encodeURIComponent(name)}?per_page=1`),
      api(`${at}/commits/${commit.sha}`),
    ])
    if (compared.ahead_by === 0) continue
    loose.push({
      name,
      sha: commit.sha,
      ahead: compared.ahead_by,
      title: last.commit.message.split("\n")[0],
      changedAt: Date.parse(last.commit.committer.date),
    })
  }
  return {
    repo,
    pulls,
    merged: closed
      .filter((pull) => pull.merged_at && isOurs(pull))
      .map((pull) => pull.head.ref),
    outside: all
      .filter((pull) => !isOurs(pull))
      .map((pull) => ({ title: pull.title, url: pull.html_url })),
    branches: loose,
    issues: issues
      .filter((issue) => !issue.pull_request)
      .map((issue) => ({
        number: issue.number,
        title: issue.title,
        url: issue.html_url,
        labels: issue.labels.map((label) => label.name),
        changedAt: Date.parse(issue.updated_at),
      })),
  }
}

/** The notes on the branch `handoff`, and the copies that the owner's computer made. */
export async function readNotes(store) {
  const [handoff] = await store.names("notes-of")
  if (!handoff) return { notes: [], copies: [] }
  const history = await git(store.path, [
    ...["log", "--format=@%ct", "--name-only", handoff.commit, "--", "notes"],
  ])
  const changed = new Map()
  let time = 0
  for (const line of history.split("\n")) {
    if (line.startsWith("@")) time = Number(line.slice(1)) * 1000
    else if (line && !changed.has(line)) changed.set(line, time)
  }
  const files = (
    await git(store.path, [
      "ls-tree",
      "-z",
      "--name-only",
      handoff.commit,
      "notes/",
    ])
  )
    .split("\0")
    .filter((file) => file.endsWith(".md") && !file.includes("_TEMPLATE"))
  const notes = await Promise.all(
    files.map(async (file) => {
      const text = String(await store.file(handoff.commit, file))
      const field = (name) =>
        new RegExp(`^${name}:\\s*(.+)$`, "m").exec(text)?.[1] ?? ""
      return {
        name: file.slice("notes/".length, -".md".length),
        status: field("Status"),
        where: field("Branch(?:es)?"),
        text,
        changedAt: changed.get(file) ?? 0,
      }
    })
  )
  const page = String(await store.file(handoff.commit, "RESUME.md"))
  const shas = await store.copies()
  const copies = [
    ...page.matchAll(
      /^\| ([^|]+) \| ([^|]+) \|.*\| (refs\/wip\/\S+) \| ([^|]*) \|$/gm
    ),
  ].map(([, folder, where, ref, last]) => {
    const [, repo = "ktrader", branch] = /^(?:(ktrader[\w-]*): )?(.+)$/.exec(
      where
    )
    return { folder, repo, branch, ref, last, sha: shas.get(ref) }
  })
  return { notes, copies }
}
