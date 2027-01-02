/**
 * Coding sessions on Stella's server: what `apps/stella` answers with, and the client that
 * the web app uses. A session is one checkout of one repository, with a conversation that
 * goes on until its work is merged. The token never appears in an error.
 */
import { saidWithout } from "./refusal"
import type { Effort } from "./provider"
import { StellaError } from "./stella"

/**
 * - `queued`: a turn waits for a place, because the machine runs its number of sessions.
 * - `working`: a turn runs.
 * - `done`: the last turn is over. A message starts the next one.
 * - `stopped`: somebody stopped it. A message lets it go on.
 * - `failed`: the last turn could not finish. `problem` says why. A message tries again.
 */
export type CodingState = "queued" | "working" | "done" | "stopped" | "failed"

export interface CodingPull {
  number: number
  url: string
  state: "open" | "merged" | "closed"
  /** CI on its last commit. After the merge: on the commit that the merge made. */
  checks: "none" | "running" | "green" | "red"
  /** What came of the deploys of the merge. `none` before it, and when nothing is deployed. */
  deploy: "none" | "running" | "live" | "failed"
}

export interface CodingSession {
  id: string
  title: string
  /** `owner/name` on GitHub. */
  repository: string
  branch: string
  state: CodingState
  problem: string | null
  /** As Stella names it: `provider/model`. */
  model: string
  effort: Effort | null
  /** The session that started this one. */
  parent: string | null
  createdTs: number
  updatedTs: number
  turns: number
  costUsd: number
  /** False once an answer came without its cost: `costUsd` then holds a cautious price for it. */
  isCostReported: boolean
  pull: CodingPull | null
  /**
   * What only the owner can decide. The session sets it with `coding-session ask`, and the next message to it
   * clears it. It rests then, so its state says `done`. Missing from a server before 2 January 2027.
   */
  question?: string | null
}

export interface CodingEntry {
  /** `asked` is a message to it, `said` its own words, `did` a tool it used. */
  kind: "asked" | "said" | "did" | "problem"
  text: string
}

export interface CodingRead {
  session: CodingSession
  /** Oldest first. */
  entries: CodingEntry[]
  /** Give this as `after` to get only what is newer. */
  next: number
  /** How many entries come before these. Give it as `before` to get them. Missing from a server before 2 January 2027. */
  from?: number
}

/** The end of a log that has no end: the last entries, or those before some that are known. */
export interface CodingTail {
  last: number
  /** `from` of the answer before. Left out: from the newest entry on. */
  before?: number | undefined
}

export interface CodingAsked {
  repository: string
  prompt: string
  title: string
  model: string
  effort: Effort | null
  /** The branch it starts from. Null for the default branch. */
  base: string | null
}

export interface CodingList {
  sessions: CodingSession[]
  /** What the server still needs before a session can work, in words for its owner. */
  lacks: string[]
}

export interface CodingServer {
  list(): Promise<CodingList>
  /** With `tail`, `after` does not count. An older server does not know it and answers what comes after `after`. */
  read(id: string, after: number, tail?: CodingTail): Promise<CodingRead>
  start(asked: CodingAsked): Promise<CodingSession>
  send(id: string, text: string): Promise<CodingSession>
  stop(id: string): Promise<CodingSession>
  /** Stops it and forgets it, with its checkout. Its branch and its pull request stay. An older server answers 404. */
  remove(id: string): Promise<unknown>
}

const ANSWER_MS = 20_000

export function connectCoding({
  url,
  token,
  fetch: send = fetch,
}: {
  url: string
  token: string
  fetch?: typeof fetch
}): CodingServer {
  const base = `${url.replace(/\/+$/, "")}/sessions`

  async function call<T>(path: string, body?: unknown): Promise<T> {
    let answer: Response
    try {
      answer = await send(`${base}${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          authorization: `Bearer ${token}`,
          ...(body !== undefined && { "content-type": "application/json" }),
        },
        ...(body !== undefined && { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(ANSWER_MS),
        redirect: "error",
      })
    } catch {
      throw new StellaError("Stella's server could not be reached.", null)
    }
    if (answer.ok) return (await answer.json()) as T
    const said = await answer.text().catch(() => "")
    throw new StellaError(saidWithout(token, problemIn(said)), answer.status)
  }

  const at = (id: string): string => `/${encodeURIComponent(id)}`
  return {
    list: () => call(""),
    read: (id, after, tail) =>
      call(
        `${at(id)}?after=${after}${tail ? `&last=${tail.last}` : ""}${
          tail?.before === undefined ? "" : `&before=${tail.before}`
        }`
      ),
    start: (asked) => call("", asked),
    send: (id, text) => call(`${at(id)}/messages`, { text }),
    stop: (id) => call(`${at(id)}/stop`, {}),
    remove: (id) => call(`${at(id)}/remove`, {}),
  }
}

/** The server's own sentence. Anything else, such as a page of a proxy, is not passed on. */
function problemIn(said: string): string {
  try {
    const { error } = JSON.parse(said) as { error?: unknown }
    if (typeof error === "string") return error
  } catch {
    // Not from `apps/stella`.
  }
  return "Stella's server did not answer as it should."
}
