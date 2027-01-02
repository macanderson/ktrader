/** What the list of sessions asks of the server. None of these rejects. */

import type { Heard } from "../poll"

import { AgentProblem, ask, post } from "./client"
import type { Transcript } from "./conversation"
import type {
  CodingShown,
  SessionChange,
  SessionRow,
  SessionsShown,
} from "./sessions"

const SESSIONS = "/api/agent/sessions"

async function replyOf<T>(answer: Promise<Response>): Promise<Heard<T>> {
  try {
    return { ok: true, value: (await (await answer).json()) as T }
  } catch (error) {
    return {
      ok: false,
      refusal:
        error instanceof AgentProblem ? { error: error.message } : "offline",
    }
  }
}
const read = <T>(path: string): Promise<Heard<T>> =>
  replyOf(ask(path, { cache: "no-store" }))

export const readSessions = (
  query: URLSearchParams
): Promise<Heard<SessionsShown>> => read(`${SESSIONS}?${query}`)

/** The last `turns` messages of a conversation. */
export const readChat = (
  id: string,
  turns?: number
): Promise<Heard<Transcript & { row: SessionRow }>> =>
  read(
    `${SESSIONS}/${encodeURIComponent(id)}${turns === undefined ? "" : `?turns=${turns}`}`
  )

/** The end of a coding session, what is newer than `after` or what is older than `before`. */
export const readCodingSession = (
  id: string,
  part: { after: number } | { before: number } | null
): Promise<Heard<CodingShown>> =>
  read(
    `${SESSIONS}/${encodeURIComponent(id)}?${new URLSearchParams({
      kind: "coding",
      ...Object.fromEntries(
        Object.entries(part ?? {}).map(([name, count]) => [name, String(count)])
      ),
    })}`
  )

export const changeSession = (change: SessionChange): Promise<Heard<string>> =>
  replyOf(ask(SESSIONS, post(change)))

/** Why something did not work, for the owner. */
export const problemOf = (reply: Heard<unknown>): string | null =>
  reply.ok
    ? null
    : reply.refusal === "offline"
      ? "ktrader's server did not answer. Check your connection and try again."
      : reply.refusal.error
