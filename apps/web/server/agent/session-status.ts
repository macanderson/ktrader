/**
 * How a session stands, for the dot and the words in the list. The only place that decides it. It
 * comes from stored states alone, never from what somebody wrote in an answer.
 *
 * `waiting` has one source each: the agent in the app calls its tool `ask_owner` (`turn.ts`), and a
 * coding session runs `coding-session ask` (`apps/stella`). The next message of the owner ends it.
 */
import type { CodingSession } from "@ktrader/agent/sessions"

import type { SessionStatus } from "../../lib/agent/sessions"
import { withoutSecrets } from "../secrets"

import type { Answer } from "./chats"
import type { ChatEntry } from "./session-book"

/**
 * Whoever works on an answer saves it at least every 10 seconds, and another server goes on with it
 * within about a minute when that stops (`run.ts`). After this long nobody does.
 */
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

/** What an answer that is over leaves behind: a question that nobody has answered, a failure, or nothing. */
export type Ending =
  | { status: "done" | "stopped"; note: null }
  | { status: "waiting" | "failed"; note: string | null }

/** A provider's error can name what is secret, so a note is clean before it is stored. */
const cleanNote = (text: string): string | null => noteOf(withoutSecrets(text))

export function endingOf({
  state,
  events,
}: Pick<Answer, "state" | "events">): Ending {
  if (state === "stopped") return { status: "stopped", note: null }
  const end = events.findLast((event) => event.type === "end")
  if (state === "failed")
    return { status: "failed", note: cleanNote(end?.text ?? "") }
  const question = events.findLast((event) => event.type === "question")
  return question
    ? { status: "waiting", note: cleanNote(question.text) }
    : { status: "done", note: null }
}

/** `answer` is the saved answer to the last message. It counts only while the list says `working`. */
export function standingOfChat(
  { status, note, updatedTs }: Pick<ChatEntry, "status" | "note" | "updatedTs">,
  answer: Pick<Answer, "state" | "events" | "aliveTs"> | null,
  now: number
): Standing {
  if (status !== "working") return { status, note, sinceTs: updatedTs }
  if (answer && answer.state !== "running")
    return { ...endingOf(answer), sinceTs: answer.aliveTs }
  const goneTs = Math.max(answer?.aliveTs ?? 0, updatedTs) + GONE_AFTER_MS
  return now >= goneTs
    ? { status: "failed", note: SERVER_GONE, sinceTs: goneTs }
    : { status, note: null, sinceTs: updatedTs }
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
