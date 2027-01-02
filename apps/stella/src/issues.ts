/**
 * GitHub issues for the web app, which holds no key of GitHub: `POST /issues` of `door.ts`.
 * `@ktrader/agent/issues` has the requests and the answers.
 *
 * - Each request uses a token for one repository of `ISSUE_REPOSITORIES` and for its issues alone,
 *   not the wide one of the sessions (`github.ts`).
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

import { type App, proofOf } from "./github"
import { Refusal } from "./sessions"

const API = "https://api.github.com"
const API_VERSION = "2022-11-28"
/** Whoever asked waits for 29 seconds, and a request here takes up to five of these, nearly always quick. */
const ANSWER_MS = 8_000
const TOKEN_LEFT_MS = 5 * 60_000
/** The same issue within a day is a repeated call. After that somebody means another one. */
const SAME_ISSUE_MS = 24 * 60 * 60_000
/** "Still broken." can be true again an hour later. */
const SAME_COMMENT_MS = 60 * 60_000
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

const REFUSED = {
  sign_in:
    "Stella's server cannot sign in to GitHub. Check GITHUB_APP_ID and GITHUB_APP_KEY: apps/stella/README.md says how they are set.",
  not_installed: (repository: string) =>
    `Stella's GitHub App does not reach ${repository}. The owner opens https://github.com/settings/installations, presses Configure at the app and adds the repository.`,
  permission: (repository: string, has: string) =>
    `Stella's GitHub App may not do this in ${repository}: it has ${has}. It needs the repository permission "Issues: Read and write". The owner sets it on the app's page below https://github.com/settings/apps, under "Permissions & events", and accepts it at https://github.com/settings/installations.`,
}

type Method = "GET" | "POST" | "PATCH"
interface Token {
  token: string
  until: number
  mayWrite: boolean
}

export function openIssues({
  app,
  now,
  fetch: send = fetch,
  wait = (ms) => sleep(ms),
}: {
  /** The newest key of the app. Null while there is none. */
  app: () => App | null
  now: () => number
  fetch?: typeof fetch
  wait?: (ms: number) => Promise<unknown>
}): Issues {
  const tokens = new Map<IssueRepository, Token>()
  /** What was made a moment ago, because a list of GitHub can lag behind. */
  const made = new Map<string, { value: object; ts: number }>()
  const queues = new Map<IssueRepository, Promise<unknown>>()

  async function request(
    method: Method,
    address: string,
    key: string,
    sent?: object
  ): Promise<{ answer: Response; said: unknown } | null> {
    try {
      const answer = await send(`${API}${address}`, {
        method,
        headers: {
          accept: "application/vnd.github+json",
          authorization: `Bearer ${key}`,
          "user-agent": "stella-server",
          "x-github-api-version": API_VERSION,
          ...(sent && { "content-type": "application/json" }),
        },
        ...(sent && { body: JSON.stringify(sent) }),
        signal: AbortSignal.timeout(ANSWER_MS),
        // An issue that moved leads into another repository.
        redirect: "manual",
      })
      const said: unknown = await answer.json().catch(() => null)
      // Half an answer of GitHub's is none.
      return answer.ok && said === null ? null : { answer, said }
    } catch {
      return null
    }
  }

  const noAnswer = (isWrite: boolean): Refusal =>
    new Refusal(
      502,
      isWrite
        ? "GitHub did not answer, so this may or may not have happened. Send the same call again: what is there already is not made twice."
        : "GitHub did not answer. Ask again in a moment.",
      "no_answer"
    )

  /** Why GitHub refused, in words. The text of GitHub goes along only where it says what was wrong with the request. */
  function refusalOf(
    { answer, said }: { answer: Response; said: unknown },
    repository: IssueRepository,
    isWrite: boolean,
    key: string
  ): Refusal {
    const { status, headers } = answer
    const { message, errors } = (said ?? {}) as {
      message?: unknown
      errors?: unknown
    }
    const words = typeof message === "string" ? message : ""
    if (status >= 500) return noAnswer(isWrite)
    if (
      status === 429 ||
      (status === 403 &&
        (headers.has("retry-after") ||
          headers.get("x-ratelimit-remaining") === "0" ||
          /rate limit/i.test(words)))
    ) {
      const reset = Number(headers.get("x-ratelimit-reset")) * 1_000 - now()
      const seconds = Math.ceil(
        Number(headers.get("retry-after")) ||
          Math.min(Math.max(reset / 1_000, 60), 3_600) ||
          60
      )
      return new Refusal(
        429,
        `GitHub takes no more requests for now. Nothing was ${isWrite ? "changed" : "read"}. Try again in ${seconds} seconds.`,
        "too_many"
      )
    }
    if (status === 401) return new Refusal(502, REFUSED.sign_in, "sign_in")
    if (status === 403)
      return new Refusal(
        403,
        REFUSED.permission(repository, "too few rights"),
        "missing_permission"
      )
    if (status === 404)
      return new Refusal(
        404,
        `There is no such issue in ${repository}.`,
        "no_issue"
      )
    if (status === 410)
      return new Refusal(
        404,
        `This issue of ${repository} was deleted, or its issues are switched off.`,
        "no_issue"
      )
    if (status >= 300 && status < 400)
      return new Refusal(
        404,
        `This issue was moved from ${repository} to another repository.`,
        "no_issue"
      )
    const more = Array.isArray(errors)
      ? errors
          .map((one: { message?: unknown; field?: unknown; code?: unknown }) =>
            [one.field, one.message ?? one.code]
              .filter((part) => typeof part === "string")
              .join(": ")
          )
          .filter((part) => part !== "")
      : []
    const why = [words, ...more].join(" ").split(key).join("[hidden]")
    return new Refusal(
      400,
      `GitHub refused this: ${(why.slice(0, 400) || `status ${status}`).replace(/\.$/, "")}.`,
      "refused_by_github"
    )
  }

  /** A token for the issues of this repository alone. */
  async function tokenFor(
    repository: IssueRepository,
    isWrite: boolean
  ): Promise<string> {
    const held = tokens.get(repository)
    if (
      held &&
      held.until - now() > TOKEN_LEFT_MS &&
      (held.mayWrite || !isWrite)
    )
      return held.token
    const key = app()
    if (key === null) throw new Refusal(503, REFUSED.sign_in, "sign_in")
    let proof: string
    try {
      proof = proofOf(key, now())
    } catch {
      throw new Refusal(503, REFUSED.sign_in, "sign_in")
    }
    const place = await request(
      "GET",
      `/repos/${repository}/installation`,
      proof
    )
    // Nothing was written yet, whatever was asked for.
    if (place === null) throw noAnswer(false)
    if (place.answer.status === 404)
      throw new Refusal(
        403,
        REFUSED.not_installed(repository),
        "missing_permission"
      )
    if (!place.answer.ok) throw refusalOf(place, repository, false, proof)
    const { id, permissions } = place.said as {
      id: number
      permissions?: { issues?: string }
    }
    const has = permissions?.issues
    const mayWrite = has === "write"
    if (!mayWrite && (isWrite || has !== "read"))
      throw new Refusal(
        403,
        REFUSED.permission(
          repository,
          has === "read" ? '"Issues: Read-only"' : '"Issues: No access"'
        ),
        "missing_permission"
      )
    const given = await request(
      "POST",
      `/app/installations/${id}/access_tokens`,
      proof,
      {
        repositories: [repository.split("/")[1]],
        permissions: { issues: has },
      }
    )
    if (given === null) throw noAnswer(false)
    if (!given.answer.ok) throw refusalOf(given, repository, false, proof)
    const { token, expires_at } = given.said as {
      token: string
      expires_at: string
    }
    tokens.set(repository, { token, until: Date.parse(expires_at), mayWrite })
    return token
  }

  /** One answer of GitHub's about a repository. */
  async function ask<T>(
    repository: IssueRepository,
    method: Method,
    address: string,
    sent?: object,
    isWrite = method !== "GET"
  ): Promise<T> {
    const token = await tokenFor(repository, isWrite)
    const got = await request(method, address, token, sent)
    if (got === null) throw noAnswer(isWrite)
    if (got.answer.ok) return got.said as T
    // The owner may have changed what the app may do, so the next request looks anew.
    if (got.answer.status === 401 || got.answer.status === 403)
      tokens.delete(repository)
    throw refusalOf(got, repository, isWrite, token)
  }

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
    keepMs: number,
    find: () => Promise<T | null>,
    make: () => Promise<T>
  ): Promise<T & { repeated: boolean }> {
    for (const [name, { ts }] of made)
      if (now() - ts > SAME_ISSUE_MS) made.delete(name)
    const known = made.get(key)
    const before =
      known && now() - known.ts <= keepMs ? (known.value as T) : await find()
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
      SAME_ISSUE_MS,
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
      SAME_COMMENT_MS,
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
