/**
 * GitHub issues for the web app, which holds no key of GitHub: `POST /issues` of `door.ts`.
 * `@ktrader/agent/issues` has the requests and the answers.
 *
 * - `issues-github.ts` sends the requests to GitHub, with a token for one repository and no more.
 * - What is there already is not made twice. An answer can get lost on its way, and whoever asked
 *   then asks again. Writes to one repository wait for each other, so the second one sees the first.
 * - A pull request is an issue for GitHub's API too. It is refused here.
 */
import { setTimeout as sleep } from "node:timers/promises"

import {
  type CommentMade,
  type Issue,
  ISSUE_REPOSITORIES,
  type IssueAsked,
  type IssueComment,
  type IssueList,
  type IssueMade,
  type IssueRead,
  type IssueRepository,
  ISSUES_A_PAGE,
  type IssueWithText,
  MOST_ISSUE_BODY,
  MOST_ISSUE_PAGES,
  MOST_ISSUE_TITLE,
} from "@ktrader/agent/issues"
import { z } from "zod"

import type { App } from "./github"
import { askGitHub } from "./issues-github"
import { Refusal } from "./sessions"

/** The same issue within a day is a repeated call. After that somebody means another one. */
const SAME_ISSUE_MS = 24 * 60 * 60_000
/** "Still broken." can be true again an hour later. */
const SAME_COMMENT_MS = 60 * 60_000
/** So long a list of GitHub may lag behind what was made. */
const LAG_MS = 5 * 60_000
const A_PAGE = 100
/** Of the comments of one issue, the oldest. */
const MOST_COMMENTS = 500

const repository = z.enum(ISSUE_REPOSITORIES, {
  error: `Only the issues of ${ISSUE_REPOSITORIES.join(" and ")} can be reached.`,
})
const number = z.int().min(1).max(1_000_000_000)
const title = z.string().trim().min(1).max(MOST_ISSUE_TITLE)
const body = z.string().max(MOST_ISSUE_BODY)
const labels = z.array(z.string().trim().min(1).max(50)).max(20)
export const issueAsked = z.discriminatedUnion("do", [
  z.strictObject({
    do: z.literal("list"),
    repository,
    state: z.enum(["open", "closed", "all"]),
    labels,
    text: z.string().trim().min(1).max(200).nullable(),
    page: z.int().min(1).max(MOST_ISSUE_PAGES),
  }),
  z.strictObject({ do: z.literal("read"), repository, number }),
  z.strictObject({ do: z.literal("look"), repository, number }),
  z.strictObject({ do: z.literal("create"), repository, title, body, labels }),
  z.strictObject({
    do: z.literal("update"),
    repository,
    number,
    title: title.optional(),
    body: body.optional(),
    labels: labels.optional(),
    state: z.enum(["open", "closed"]).optional(),
    closedAs: z.enum(["completed", "not_planned"]).optional(),
  }),
  z.strictObject({
    do: z.literal("comment"),
    repository,
    number,
    body: body.trim().min(1),
  }),
]) satisfies z.ZodType<IssueAsked>

export interface Issues {
  /** An `IssueAnswer` of the request. Fails with a `Refusal` that has a reason. */
  answer(asked: IssueAsked): Promise<object>
}

/** The parts of GitHub's answers that are read. */
interface GitHubIssue {
  number: number
  html_url: string
  title: string
  body?: string | null
  state: string
  state_reason?: string | null
  labels: (string | { name?: string })[]
  user: { login: string } | null
  author_association?: string
  created_at: string
  updated_at: string
  comments: number
  pull_request?: unknown
}
interface GitHubComment {
  html_url: string
  body?: string | null
  user: { login: string } | null
  author_association?: string
  created_at: string
}

const issueOf = (repository: IssueRepository, one: GitHubIssue): Issue => ({
  repository,
  number: one.number,
  url: one.html_url,
  title: one.title,
  state: one.state === "closed" ? "closed" : "open",
  closedAs: one.state === "closed" ? (one.state_reason ?? null) : null,
  labels: one.labels.flatMap((label) =>
    typeof label === "string" ? label : (label.name ?? [])
  ),
  author: one.user?.login ?? "somebody who is gone",
  authorIs: one.author_association ?? "NONE",
  created: one.created_at,
  updated: one.updated_at,
  comments: one.comments,
})
const withText = (
  repository: IssueRepository,
  one: GitHubIssue
): IssueWithText => ({ ...issueOf(repository, one), body: one.body ?? "" })
const commentOf = (one: GitHubComment): IssueComment => ({
  url: one.html_url,
  author: one.user?.login ?? "somebody who is gone",
  authorIs: one.author_association ?? "NONE",
  created: one.created_at,
  body: one.body ?? "",
})

/** GitHub keeps line ends and spaces at the end its own way. */
const plain = (text: string | null | undefined): string =>
  (text ?? "").replaceAll("\r\n", "\n").trimEnd()

/** In quotes, so that no word is read as a command of the search, such as `repo:`. */
const quoted = (text: string): string =>
  text
    .replace(/["\\]/g, " ")
    .split(/\s+/)
    .filter((word) => word !== "")
    .map((word) => `"${word}"`)
    .join(" ")

export function openIssues({
  app,
  now,
  fetch: send,
  wait = (ms) => sleep(ms),
}: {
  /** The newest key of the app. Null while there is none. */
  app: () => App | null
  now: () => number
  fetch?: typeof fetch
  wait?: (ms: number) => Promise<unknown>
}): Issues {
  const ask = askGitHub({ app, now, fetch: send })
  /** What was made a moment ago, because a list of GitHub can lag behind. */
  const made = new Map<string, { value: object; ts: number }>()
  const queues = new Map<IssueRepository, Promise<unknown>>()

  const on = (repository: IssueRepository, rest: string): string =>
    `/repos/${repository}/issues${rest}`

  async function theIssue(
    repository: IssueRepository,
    number: number
  ): Promise<GitHubIssue> {
    const one = await ask<GitHubIssue>(
      repository,
      "GET",
      on(repository, `/${number}`)
    )
    if (one.pull_request)
      throw new Refusal(
        409,
        `#${number} in ${repository} is a pull request and not an issue. Only issues can be reached here.`,
        "no_issue"
      )
    return one
  }

  /** GitHub makes a new label of a name that it does not know, so a slip would leave one behind. */
  async function checkLabels(
    repository: IssueRepository,
    wanted: readonly string[] | undefined
  ): Promise<void> {
    if (!wanted || wanted.length === 0) return
    const there = await ask<{ name: string }[]>(
      repository,
      "GET",
      `/repos/${repository}/labels?per_page=${A_PAGE}`
    )
    // There may be more than these, so nobody can tell.
    if (there.length === A_PAGE) return
    const names = new Set(there.map(({ name }) => name.toLowerCase()))
    const unknown = wanted.filter((name) => !names.has(name.toLowerCase()))
    if (unknown.length > 0)
      throw new Refusal(
        400,
        `${repository} has no label ${unknown.map((name) => `"${name}"`).join(", ")}. It has: ${there.map(({ name }) => name).join("; ")}.`,
        "no_label"
      )
  }

  /** One after the other, so that a repeated write finds what the first one made. */
  function inTurn<T>(
    repository: IssueRepository,
    work: () => Promise<T>
  ): Promise<T> {
    const before = queues.get(repository) ?? Promise.resolve()
    const mine = before.then(work, work)
    queues.set(
      repository,
      mine.catch(() => undefined)
    )
    return mine
  }

  /**
   * Makes something unless it is there. After a request that GitHub may have carried out
   * without an answer it looks once more before it gives up.
   */
  async function once<T extends object>(
    key: string,
    find: () => Promise<T | null>,
    make: () => Promise<T>
  ): Promise<T & { repeated: boolean }> {
    for (const [name, { ts }] of made)
      if (now() - ts > LAG_MS) made.delete(name)
    // GitHub first: what it says of the state is newer.
    const before = (await find()) ?? (made.get(key)?.value as T | undefined)
    if (before) return { ...before, repeated: true }
    const keep = (value: T) => {
      made.set(key, { value, ts: now() })
      return { ...value, repeated: false }
    }
    try {
      return keep(await make())
    } catch (error) {
      if (!(error instanceof Refusal) || error.reason !== "no_answer")
        throw error
      await wait(1_000)
      const after = await find().catch(() => null)
      if (after) return keep(after)
      throw error
    }
  }

  async function list({
    repository,
    state,
    labels,
    text,
    page,
  }: Extract<IssueAsked, { do: "list" }>): Promise<IssueList> {
    const search = [
      `repo:${repository}`,
      "is:issue",
      ...(state === "all" ? [] : [`state:${state}`]),
      ...labels.map((label) => `label:"${label.replace(/["\\]/g, " ")}"`),
      ...(text === null ? [] : [quoted(text)]),
    ].join(" ")
    const query = new URLSearchParams({
      q: search,
      sort: "updated",
      order: "desc",
      per_page: ISSUES_A_PAGE.toString(),
      page: page.toString(),
    })
    const found = await ask<{ total_count: number; items: GitHubIssue[] }>(
      repository,
      "GET",
      `/search/issues?${query}`
    )
    return {
      total: found.total_count,
      issues: found.items.map((one) => issueOf(repository, one)),
    }
  }

  async function read(
    repository: IssueRepository,
    number: number
  ): Promise<IssueRead> {
    const one = await theIssue(repository, number)
    const pages = Math.ceil(Math.min(one.comments, MOST_COMMENTS) / A_PAGE)
    const comments = await Promise.all(
      Array.from({ length: pages }, (_, index) =>
        ask<GitHubComment[]>(
          repository,
          "GET",
          on(
            repository,
            `/${number}/comments?per_page=${A_PAGE}&page=${index + 1}`
          )
        )
      )
    )
    return {
      issue: withText(repository, one),
      comments: comments.flat().map(commentOf),
    }
  }

  async function create({
    repository,
    title,
    body,
    labels,
  }: Extract<IssueAsked, { do: "create" }>): Promise<IssueMade> {
    await checkLabels(repository, labels)
    const isSame = (one: GitHubIssue): boolean =>
      !one.pull_request &&
      one.title.trim() === title &&
      plain(one.body) === plain(body) &&
      now() - Date.parse(one.created_at) <= SAME_ISSUE_MS
    return once(
      JSON.stringify(["issue", repository, title, plain(body)]),
      async () => {
        const newest = await ask<GitHubIssue[]>(
          repository,
          "GET",
          on(
            repository,
            `?state=all&sort=created&direction=desc&per_page=${A_PAGE}`
          )
        )
        const same = newest.find(isSame)
        return same ? { issue: issueOf(repository, same) } : null
      },
      async () => ({
        issue: issueOf(
          repository,
          await ask<GitHubIssue>(repository, "POST", on(repository, ""), {
            title,
            body,
            labels,
          })
        ),
      })
    )
  }

  async function comment({
    repository,
    number,
    body,
  }: Extract<IssueAsked, { do: "comment" }>): Promise<CommentMade> {
    const issue = issueOf(repository, await theIssue(repository, number))
    const isSame = (one: GitHubComment): boolean =>
      plain(one.body) === plain(body) &&
      now() - Date.parse(one.created_at) <= SAME_COMMENT_MS
    return once(
      JSON.stringify(["comment", repository, number, plain(body)]),
      async () => {
        const since = new Date(now() - SAME_COMMENT_MS).toISOString()
        const newest = await ask<GitHubComment[]>(
          repository,
          "GET",
          on(
            repository,
            `/${number}/comments?since=${since}&per_page=${A_PAGE}`
          )
        )
        const same = newest.find(isSame)
        return same ? { issue, url: same.html_url } : null
      },
      async () => {
        const one = await ask<GitHubComment>(
          repository,
          "POST",
          on(repository, `/${number}/comments`),
          { body }
        )
        return { issue, url: one.html_url }
      }
    )
  }

  async function update({
    repository,
    number,
    title,
    body,
    labels,
    state,
    closedAs,
  }: Extract<IssueAsked, { do: "update" }>): Promise<Issue> {
    await theIssue(repository, number)
    await checkLabels(repository, labels)
    return issueOf(
      repository,
      await ask<GitHubIssue>(
        repository,
        "PATCH",
        on(repository, `/${number}`),
        {
          ...{ title, body, labels, state },
          ...(state === "closed" && { state_reason: closedAs ?? "completed" }),
        }
      )
    )
  }

  return {
    answer(asked) {
      const { repository } = asked
      switch (asked.do) {
        case "list":
          return list(asked)
        case "read":
          return read(repository, asked.number)
        case "look":
          return theIssue(repository, asked.number).then((one) =>
            withText(repository, one)
          )
        case "create":
          return inTurn(repository, () => create(asked))
        case "comment":
          return inTurn(repository, () => comment(asked))
        case "update":
          return inTurn(repository, () => update(asked))
      }
    },
  }
}
