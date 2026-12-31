/**
 * Looks at the pull request of a session: its CI, and after the merge the CI of the merge and
 * its deploys. Stella ends its turn after a push, and is woken by what this finds. So nobody
 * pays a model to wait.
 */
import type { CodingPull } from "@ktrader/agent/sessions"

import type { GitHub } from "./github"

export interface Look {
  pull: CodingPull | null
  /** Stands for all that was seen. It changes when anything did. */
  key: string
  /** What Stella has to hear of it. Null while something still runs, or when there is nothing to do. */
  news: string | null
  /** Nothing can come any more. */
  isOver: boolean
}

/** A merge can take this long to start its CI and its deploys. */
const STARTS_WITHIN_MS = 15 * 60_000
/** A push can take this long to start its CI. After that the repository has none. */
const CHECKS_WITHIN_MS = 5 * 60_000

interface CheckRun {
  name: string
  status: string
  conclusion: string | null
  html_url: string
}
interface Pull {
  number: number
  html_url: string
  state: "open" | "closed"
  merged_at: string | null
  merge_commit_sha: string | null
  mergeable_state: string
  head: { sha: string }
  base: { ref: string }
}
interface Failure {
  name: string
  url: string
}
type Result = "none" | "running" | "good" | "bad"
interface Part {
  result: Result
  failed: Failure[]
}

const BAD = new Set([
  "failure",
  "timed_out",
  "action_required",
  "startup_failure",
  // GitHub also cancels a job that took too long.
  "cancelled",
])

const NOTHING: Look = { pull: null, key: "", news: null, isOver: true }

export async function lookAt(
  { get }: Pick<GitHub, "get">,
  {
    repository,
    branch,
    updatedTs,
  }: {
    repository: string
    branch: string
    /** The end of its last turn, which made the last push. */
    updatedTs: number
  },
  now: number
): Promise<Look> {
  const at = `/repos/${repository}`
  const owner = repository.split("/")[0] ?? ""
  // The newest comes first.
  const found = await get<{ number: number }[]>(
    `${at}/pulls?state=all&per_page=1&head=${encodeURIComponent(`${owner}:${branch}`)}`
  )
  const pull = found?.[0] && (await get<Pull>(`${at}/pulls/${found[0].number}`))
  if (!pull) return NOTHING

  const isMerged = pull.merged_at !== null
  const sha = (isMerged && pull.merge_commit_sha) || pull.head.sha
  const [checks, deploy] = await Promise.all([
    checksOf(get, at, sha),
    isMerged
      ? deploysOf(get, at, sha)
      : Promise.resolve<Part>({ result: "none", failed: [] }),
  ])
  const state = isMerged ? "merged" : pull.state
  const isStuck = state === "open" && pull.mergeable_state === "dirty"
  const isYoung =
    pull.merged_at !== null &&
    now - Date.parse(pull.merged_at) < STARTS_WITHIN_MS
  const isUnchecked =
    state === "open" &&
    checks.result === "none" &&
    now - updatedTs > CHECKS_WITHIN_MS
  const failed = [...checks.failed, ...deploy.failed]
  const isRunning = checks.result === "running" || deploy.result === "running"
  const it = `Pull request #${pull.number}`
  const list = failed.map(({ name, url }) => `- ${name}: ${url}`).join("\n")

  const newsOf = (): string | null => {
    if (state === "closed") return null
    if (isStuck)
      return `${it} has a conflict with ${pull.base.ref}. Merge the newest ${pull.base.ref} into your branch, solve it and push.`
    if (isRunning) return null
    if (failed.length > 0)
      return state === "open"
        ? `CI failed on ${it}, commit ${sha.slice(0, 7)}:\n${list}\nRead the logs, find the cause, fix it and push.`
        : `${it} is merged, and this failed on commit ${sha.slice(0, 7)} of ${pull.base.ref}:\n${list}\nFind the cause. When it comes from your change, start your branch again from the newest ${pull.base.ref}, fix it and open a new pull request.`
    if (state === "open" && (checks.result === "good" || isUnchecked))
      return `${
        isUnchecked
          ? `No check runs on ${it}, commit ${sha.slice(0, 7)}. Make sure yourself that it works.`
          : `CI is green on ${it}, commit ${sha.slice(0, 7)}.`
      } Answer what is open in its reviews. Then merge it, if the rules of the repository let you merge and the task does not say otherwise.`
    return null
  }

  return {
    pull: {
      number: pull.number,
      url: pull.html_url,
      state,
      checks: { none: "none", running: "running", good: "green", bad: "red" }[
        checks.result
      ] as CodingPull["checks"],
      deploy: { none: "none", running: "running", good: "live", bad: "failed" }[
        deploy.result
      ] as CodingPull["deploy"],
    },
    key: [
      pull.number,
      state,
      sha,
      checks.result,
      deploy.result,
      isStuck ? "conflict" : "",
      isUnchecked ? "unchecked" : "",
      ...failed.map(({ name }) => name).sort(),
    ].join(" "),
    news: newsOf(),
    isOver:
      state === "closed" ||
      (state === "merged" && !isRunning && !isYoung && failed.length === 0),
  }
}

type Get = GitHub["get"]

/** GitHub keeps two kinds of results for a commit: check runs, and the older statuses, which Vercel writes. */
async function checksOf(get: Get, at: string, sha: string): Promise<Part> {
  const [runs, old] = await Promise.all([
    get<{ check_runs: CheckRun[] }>(
      `${at}/commits/${sha}/check-runs?per_page=100`
    ),
    get<{
      statuses: { context: string; state: string; target_url: string | null }[]
    }>(`${at}/commits/${sha}/status?per_page=100`),
  ])
  const all = runs?.check_runs ?? []
  return together([
    ...all
      .filter((run) => !isReplaced(run, all))
      .map(({ name, status, conclusion, html_url }): [Result, Failure] => [
        status !== "completed"
          ? "running"
          : BAD.has(conclusion ?? "")
            ? "bad"
            : "good",
        {
          name: conclusion === "cancelled" ? `${name} (cancelled)` : name,
          url: html_url,
        },
      ]),
    ...(old?.statuses ?? []).map(
      ({ context, state, target_url }): [Result, Failure] => [
        state === "pending" ? "running" : state === "success" ? "good" : "bad",
        { name: context, url: target_url ?? "" },
      ]
    ),
  ])
}

/** Cancelled, because another run of the same check took its place. */
const isReplaced = (run: CheckRun, all: readonly CheckRun[]): boolean =>
  run.conclusion === "cancelled" &&
  all.some(
    ({ name, conclusion }) => name === run.name && conclusion !== "cancelled"
  )

async function deploysOf(get: Get, at: string, sha: string): Promise<Part> {
  const deploys =
    (await get<{ id: number; environment: string }[]>(
      `${at}/deployments?sha=${sha}&per_page=20`
    )) ?? []
  return together(
    await Promise.all(
      deploys.map(async ({ id, environment }): Promise<[Result, Failure]> => {
        const said = await get<{ state: string; target_url: string | null }[]>(
          `${at}/deployments/${id}/statuses?per_page=1`
        )
        const state = said?.[0]?.state ?? "pending"
        return [
          state === "failure" || state === "error"
            ? "bad"
            : state === "success" || state === "inactive"
              ? "good"
              : "running",
          {
            name: `the deploy to ${environment}`,
            url: said?.[0]?.target_url ?? "",
          },
        ]
      })
    )
  )
}

function together(all: [Result, Failure][]): Part {
  const has = (one: Result) => all.some(([result]) => result === one)
  return {
    result: has("running")
      ? "running"
      : has("bad")
        ? "bad"
        : all.length > 0
          ? "good"
          : "none",
    failed: all.flatMap(([result, failure]) =>
      result === "bad" ? [failure] : []
    ),
  }
}
