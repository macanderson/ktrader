/**
 * One request to GitHub about the issues of one repository, and its refusals in plain words. Each uses a
 * token of Stella's GitHub App for that repository and its issues alone, not the wide one of the
 * sessions (`github.ts`). No token is ever in a `Refusal`.
 */
import type { IssueRepository } from "@ktrader/agent/issues"

import { type App, proofOf } from "./github"
import { Refusal } from "./sessions"

const API = "https://api.github.com"
const API_VERSION = "2022-11-28"
/** Whoever asked waits for 29 seconds, and a request here takes up to five of these, nearly always quick. */
const ANSWER_MS = 8_000
const TOKEN_LEFT_MS = 5 * 60_000

const REFUSED = {
  sign_in:
    "Stella's server cannot sign in to GitHub. Check GITHUB_APP_ID and GITHUB_APP_KEY: apps/stella/README.md says how they are set.",
  not_installed: (repository: string) =>
    `Stella's GitHub App does not reach ${repository}. The owner opens https://github.com/settings/installations, presses Configure at the app and adds the repository.`,
  permission: (repository: string, has: string) =>
    `Stella's GitHub App may not do this in ${repository}: it has ${has}. It needs the repository permission "Issues: Read and write". The owner sets it on the app's page below https://github.com/settings/apps, under "Permissions & events", and accepts it at https://github.com/settings/installations.`,
}

export type Method = "GET" | "POST" | "PATCH"
interface Token {
  token: string
  until: number
  mayWrite: boolean
}

/** Answers with what GitHub said. Fails with a `Refusal` that has a reason. */
export type AskGitHub = <T>(
  repository: IssueRepository,
  method: Method,
  address: string,
  sent?: object
) => Promise<T>

export function askGitHub({
  app,
  now,
  fetch: send = fetch,
}: {
  /** The newest key of the app. Null while there is none. */
  app: () => App | null
  now: () => number
  fetch?: typeof fetch | undefined
}): AskGitHub {
  const tokens = new Map<IssueRepository, Token>()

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
  return async function ask<T>(
    repository: IssueRepository,
    method: Method,
    address: string,
    sent?: object
  ): Promise<T> {
    const isWrite = method !== "GET"
    const token = await tokenFor(repository, isWrite)
    const got = await request(method, address, token, sent)
    if (got === null) throw noAnswer(isWrite)
    if (got.answer.ok) return got.said as T
    // The owner may have changed what the app may do, so the next request looks anew.
    if (got.answer.status === 401 || got.answer.status === 403)
      tokens.delete(repository)
    throw refusalOf(got, repository, isWrite, token)
  }
}
