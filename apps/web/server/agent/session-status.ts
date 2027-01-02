/**
 * How a session stands, for the dot and the words in the list. The only place that decides it. It
 * comes from stored states alone, never from what somebody wrote in an answer.
 *
 * `waiting` has one source each: the agent in the app calls its tool `ask_owner` (`turn.ts`), and a
 * coding session runs `coding-session ask` (`apps/stella`). The next message of the owner ends it.
 */
import type { CodingSession } from "@ktrader/agent/sessions"

import type { SessionStatus } from "../../lib/agent/sessions"

/** How often whoever writes an answer says that it is still there. */
export const ALIVE_EVERY_MS = 45_000
/** After that long without a sign of life, the server that wrote the answer is gone. */
export const GONE_AFTER_MS = 3 * 60_000
const SERVER_GONE = "The server stopped in the middle of this answer."

const LONGEST_NOTE = 160
/** One line, short enough for a row. */
export function noteOf(text: string | null | undefined): string | null {
  const line = (text ?? "").replace(/\s+/g, " ").trim()
  if (line === "") return null
  return line.length <= LONGEST_NOTE
    ? line
    : `${line.slice(0, LONGEST_NOTE).trimEnd()}…`
}

export interface Standing {
  status: SessionStatus
  note: string | null
  /** When that began, as far as it is known. */
  sinceTs: number
}

export function standingOfChat(
  {
    status,
    note,
    updatedTs,
    aliveTs,
  }: {
    status: Exclude<SessionStatus, "queued">
    note: string | null
    updatedTs: number
    aliveTs: number
  },
  now: number
): Standing {
  const goneTs = aliveTs + GONE_AFTER_MS
  return status === "working" && now >= goneTs
    ? { status: "failed", note: SERVER_GONE, sinceTs: goneTs }
    : { status, note, sinceTs: updatedTs }
}

export function standingOfCoding({
  state,
  problem,
  question,
  updatedTs,
}: Pick<
  CodingSession,
  "state" | "problem" | "question" | "updatedTs"
>): Standing {
  const since = { sinceTs: updatedTs }
  if (state === "failed")
    return { status: "failed", note: noteOf(problem), ...since }
  // While its turn goes on it may still find the answer by itself.
  if (question && (state === "done" || state === "stopped"))
    return { status: "waiting", note: noteOf(question), ...since }
  return { status: state, note: null, ...since }
}

/**
 * Whether a session stays out of the list. One that was archived and then fails or asks something
 * comes back by itself, so that nobody misses it.
 */
export const isPutAway = (
  archivedTs: number | null,
  { status, sinceTs }: Standing
): boolean =>
  archivedTs !== null &&
  !((status === "waiting" || status === "failed") && sinceTs > archivedTs)
