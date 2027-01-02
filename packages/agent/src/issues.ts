/**
 * GitHub issues through Stella's server: what `apps/stella/src/issues.ts` answers with, and the
 * client that the web app uses. The server asks GitHub as its own app, so the web app holds no key
 * of GitHub. Neither the token of the server nor one of GitHub appears in an answer or an error.
 */
import { saidWithout } from "./refusal"

/** The only repositories whose issues can be reached. The first one is public. */
export const ISSUE_REPOSITORIES = [
  "macanderson/ktrader",
  "macanderson/ktrader-data",
] as const
export type IssueRepository = (typeof ISSUE_REPOSITORIES)[number]

/** One page of a list. */
export const ISSUES_A_PAGE = 30
/** GitHub's search shows the first 1,000 of what it finds. */
export const MOST_ISSUE_PAGES = 33
/** GitHub's own limits. */
export const MOST_ISSUE_TITLE = 256
export const MOST_ISSUE_BODY = 65_536

interface On {
  repository: IssueRepository
}
interface One extends On {
  number: number
}
/** One request to `POST /issues`. */
export type IssueAsked =
  | (On & {
      do: "list"
      state: "open" | "closed" | "all"
      /** An issue has to have all of them. */
      labels: string[]
      /** Words in the title, the text or a comment. An issue has to have all of them. */
      text: string | null
      page: number
    })
  | (One & { do: "read" })
  /** The issue alone, without its comments. */
  | (One & { do: "look" })
  | (On & { do: "create"; title: string; body: string; labels: string[] })
  | (One & {
      do: "update"
      title?: string | undefined
      body?: string | undefined
      /** All that it has afterwards. */
      labels?: string[] | undefined
      state?: "open" | "closed" | undefined
      closedAs?: "completed" | "not_planned" | undefined
    })
  | (One & { do: "comment"; body: string })

export interface Issue {
  repository: IssueRepository
  number: number
  url: string
  title: string
  state: "open" | "closed"
  /** Why it was closed, in GitHub's word. Null for an open one. */
  closedAs: string | null
  labels: string[]
  author: string
  /** What the author is to the repository, in GitHub's word: `OWNER`, `NONE`. Anybody can write in a public one. */
  authorIs: string
  created: string
  updated: string
  comments: number
}
export interface IssueWithText extends Issue {
  body: string
}
export interface IssueComment {
  url: string
  author: string
  authorIs: string
  created: string
  body: string
}
export interface IssueList {
  total: number
  issues: Issue[]
}
export interface IssueRead {
  issue: IssueWithText
  /** Oldest first. */
  comments: IssueComment[]
}
/** What a write made. `repeated`: it was there already, so nothing was made. */
export interface IssueMade {
  issue: Issue
  repeated: boolean
}
export interface CommentMade {
  issue: Issue
  url: string
  repeated: boolean
}

interface Answers {
  list: IssueList
  read: IssueRead
  look: IssueWithText
  create: IssueMade
  update: Issue
  comment: CommentMade
}
export type IssueAnswer<Asked extends IssueAsked> = Answers[Asked["do"]]

export type IssueAnswered<T> =
  | { ok: true; value: T }
  | {
      ok: false
      status: number
      /** A code for a program, such as `no_issue`. */
      reason: string
      /** For a person: what went wrong and what to do now. */
      error: string
    }

export interface IssueServer {
  ask<Asked extends IssueAsked>(
    asked: Asked
  ): Promise<IssueAnswered<IssueAnswer<Asked>>>
}

/** A refusal of ours can name every label of a repository. */
const MOST_SAID = 3_000
/** CloudFront in front of the server gives up after 30. */
const ANSWER_MS = 29_000

const CHANGES: readonly IssueAsked["do"][] = ["create", "update", "comment"]
/** What to do after an answer that got lost. The server looks for what is there before it makes it. */
const lost = (asked: IssueAsked): string =>
  CHANGES.includes(asked.do)
    ? "It may or may not have happened. Send the same call again: what is there already is not made twice."
    : "Nothing was read. Ask again in a moment."

export function connectIssues({
  url,
  token,
  fetch: send = fetch,
}: {
  url: string
  token: string
  fetch?: typeof fetch
}): IssueServer {
  const address = `${url.replace(/\/+$/, "")}/issues`
  return {
    async ask(asked) {
      const no = (status: number, reason: string, error: string) =>
        ({ ok: false, status, reason, error }) as const
      let answer: Response
      let said: { error?: unknown; reason?: unknown } | null
      try {
        answer = await send(address, {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify(asked),
          signal: AbortSignal.timeout(ANSWER_MS),
          redirect: "error",
        })
        said = (await answer.json()) as typeof said
      } catch {
        return no(
          502,
          "no_answer",
          `Stella's server, which asks GitHub for ktrader, did not answer. ${lost(asked)}`
        )
      }
      if (answer.ok)
        return { ok: true, value: said as IssueAnswer<typeof asked> }
      // Every refusal of `apps/stella/src/issues.ts` has a reason. Without one it did not get that far.
      if (typeof said?.reason === "string" && typeof said.error === "string")
        return no(
          answer.status,
          said.reason,
          saidWithout(token, said.error, MOST_SAID)
        )
      return answer.status === 404
        ? no(
            503,
            "no_issues",
            'Stella\'s server runs a version that cannot reach GitHub issues yet. Bring it up to date: "Change what runs" in apps/stella/README.md.'
          )
        : no(
            502,
            "no_answer",
            `Stella's server answered with ${answer.status}${typeof said?.error === "string" ? `: ${saidWithout(token, said.error)}` : "."}`
          )
    },
  }
}
