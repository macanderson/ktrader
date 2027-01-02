/** What the page sends about sessions, read and checked. Nothing of it says whose a session is. */
import { isChatId, isSaid } from "../../lib/agent/conversation"
import type { Said } from "../../lib/agent/conversation"
import {
  GROUPINGS,
  isOneOf,
  MOST_ROWS,
  ROWS_A_PAGE,
  SESSION_KINDS,
  type SessionChange,
  type SessionsAsked,
  TOPICS,
} from "../../lib/agent/sessions"

import type { CodingPart } from "./session-list"

/** The most that a browser hands over of a conversation from before the server kept them. */
const MOST_KEPT = 400
const LONGEST_CODING_MESSAGE = 50_000
/** How much of a coding session a page shows at first, and with each look further back. */
const CODING_ENTRIES = 40

const countOf = (text: string | null, otherwise: number, most: number) => {
  const count = text === null || text === "" ? Number.NaN : Number(text)
  return Number.isInteger(count) && count >= 0
    ? Math.min(count, most)
    : otherwise
}

/** `rows=today:10,week:0`. What cannot be read counts as not asked. */
export function sessionsAsked(query: URLSearchParams): SessionsAsked {
  const kind = query.get("kind")
  const by = query.get("by")
  const rows = (query.get("rows") ?? "")
    .split(",")
    .map((one) => one.split(":"))
    .filter(([id]) => id !== undefined && /^[a-z][a-z0-9-]{0,40}$/.test(id))
    .slice(0, 100)
    .map(([id = "", count = null]) => [
      id,
      countOf(count, ROWS_A_PAGE, MOST_ROWS),
    ])
  return {
    kind: isOneOf(SESSION_KINDS, kind) ? kind : "all",
    by: isOneOf(GROUPINGS, by) ? by : "time",
    archived: query.get("archived") === "1",
    rows: Object.fromEntries(rows) as Record<string, number>,
    group: query.get("group") ?? undefined,
    cursor: query.get("cursor") ?? undefined,
    limit: countOf(query.get("limit"), ROWS_A_PAGE, MOST_ROWS),
  }
}

/** `after=12` for what is newer, `before=12` for what is older, or the end of the log. */
export function codingPart(query: URLSearchParams): CodingPart {
  const after = query.get("after")
  if (after !== null)
    return { after: countOf(after, 0, Number.MAX_SAFE_INTEGER) }
  const before = query.get("before")
  return {
    last: CODING_ENTRIES,
    ...(before !== null && {
      before: countOf(before, 0, Number.MAX_SAFE_INTEGER),
    }),
  }
}

const isText = (value: unknown, most: number): value is string =>
  typeof value === "string" && value.trim() !== "" && value.length <= most

/** `SessionChange`, with what a browser had of a conversation checked as well. */
export type CheckedChange =
  | Exclude<SessionChange, { do: "keep" }>
  | (Extract<SessionChange, { do: "keep" }> & { said: Said[] })

export function isSessionChange(value: unknown): value is CheckedChange {
  if (typeof value !== "object" || value === null) return false
  const sent = value as Record<string, unknown>
  if (!isChatId(sent.id)) return false
  const isNamed = isOneOf(SESSION_KINDS, sent.kind)
  switch (sent.do) {
    case "archive":
      return isNamed && typeof sent.archived === "boolean"
    case "topic":
      return isNamed && isOneOf(TOPICS, sent.topic)
    case "delete":
      return isNamed
    case "branch": {
      const { turn, said } = (sent.after ?? {}) as Record<string, unknown>
      return (
        isChatId(sent.to) &&
        sent.to !== sent.id &&
        (turn === undefined
          ? Number.isInteger(said) && Number(said) > 0
          : isChatId(turn) && said === undefined)
      )
    }
    case "keep":
      return (
        Array.isArray(sent.said) &&
        sent.said.length > 0 &&
        sent.said.length <= MOST_KEPT &&
        sent.said.every(isSaid)
      )
    case "send":
      return isText(sent.text, LONGEST_CODING_MESSAGE)
    case "stop":
      return true
    default:
      return false
  }
}
