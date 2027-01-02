/**
 * The sessions of the owner: conversations with the agent and coding sessions, listed, read and
 * changed. The page (`app/api/agent/sessions`) and the capabilities (`capabilities/sessions.ts`)
 * both come here. Whose they are comes from the viewer alone.
 */
import type {
  CodingRead,
  CodingServer,
  CodingSession,
} from "@ktrader/agent/sessions"

import type { Said, Transcript } from "../../lib/agent/conversation"
import type {
  BranchPoint,
  CodingShown,
  SessionKind,
  SessionRow,
  SessionsAsked,
  SessionsShown,
  Topic,
} from "../../lib/agent/sessions"
import { askCoding } from "../capabilities/coding-server"
import { type Context, no, yes } from "../capabilities/handler"
import type { Answer } from "../http"
import { toJson } from "../secrets"

import { chatsOf } from "./chats"
import {
  type ChatEntry,
  codingTopic,
  type SessionBook,
  sessionBookOf,
} from "./session-book"
import { groupsOf } from "./session-groups"
import { wholeBook } from "./session-scan"
import { isPutAway, standingOfChat, standingOfCoding } from "./session-status"

/** The list does not wait longer for the other server. It says then that a part is missing. */
const CODING_WITHIN_MS = 8_000

export interface SessionName {
  kind: SessionKind
  id: string
}

const NOT_THERE = no(
  404,
  "no_session",
  "This session is not there any more. Load the list again."
)

const openBook = ({ tools, viewer }: Context) =>
  sessionBookOf(tools.store, viewer)
const openChats = ({ tools, viewer }: Context) => chatsOf(tools.store, viewer)

const withOrigin = (
  from: ChatEntry["from"],
  book: SessionBook
): SessionRow["from"] =>
  from && {
    id: from.id,
    title: book.chats[from.id]?.title ?? from.title,
    isThere: book.chats[from.id] !== undefined,
  }

/** Only one that works is looked at, so a list of many costs one read for each that does. */
async function chatRow(
  id: string,
  entry: ChatEntry,
  book: SessionBook,
  context: Context
): Promise<SessionRow> {
  const answer =
    entry.status === "working" && entry.turn !== null
      ? (await openChats(context).loadAnswer({ chat: id, turn: entry.turn }))
          .value
      : null
  const standing = standingOfChat(entry, answer, context.tools.now())
  return {
    kind: "chat",
    id,
    title: entry.title,
    topic: entry.topic,
    status: standing.status,
    note: standing.note,
    updatedTs: entry.updatedTs,
    isArchived: isPutAway(entry.archivedTs, standing),
    from: withOrigin(entry.from, book),
    coding: null,
  }
}

/** A server from before 2 January 2027 says nothing about guesses. */
const isReported = ({ isCostReported }: CodingSession): boolean =>
  (isCostReported as boolean | undefined) !== false

export function codingRow(
  session: CodingSession,
  { coding }: SessionBook
): SessionRow {
  const { id, title, repository, costUsd, pull, updatedTs } = session
  const entry = coding[id]
  const standing = standingOfCoding(session)
  return {
    kind: "coding",
    id,
    title,
    topic: entry?.topic ?? codingTopic(session),
    status: standing.status,
    note: standing.note,
    updatedTs,
    isArchived: isPutAway(entry?.archivedTs ?? null, standing),
    from: null,
    coding: { repository, costUsd, isCostReported: isReported(session), pull },
  }
}

/** All coding sessions of the server, or why they are missing. */
async function codingSessions(
  context: Context
): Promise<{ sessions: CodingSession[] | null; problem: string | null }> {
  // A deployment without that server has conversations only, and nothing is wrong with it.
  if (context.tools.coding === null) return { sessions: null, problem: null }
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<Answer<never>>((resolve) => {
    timer = setTimeout(() => resolve(no(504, "coding", "")), CODING_WITHIN_MS)
  })
  const answer = await Promise.race([
    askCoding(context, (server) => server.list()),
    late,
  ]).finally(() => clearTimeout(timer))
  return answer.ok
    ? { sessions: answer.value.sessions, problem: null }
    : {
        sessions: null,
        problem:
          "The server for coding sessions did not answer. They come back when it does.",
      }
}

/** The rows of coding sessions. One that is new here gets its topic, which is then stored. */
export async function codingRows(
  sessions: readonly CodingSession[],
  context: Context
): Promise<{ rows: SessionRow[]; gone: SessionBook["gone"] }> {
  const open = openBook(context)
  let book = await open.load()
  if (sessions.some(({ id }) => !book.coding[id])) {
    await open.learn(sessions)
    book = await open.load()
  }
  return {
    rows: sessions.map((session) => codingRow(session, book)),
    gone: book.gone,
  }
}

/** What all coding sessions cost so far, the deleted ones too. */
export const totalCost = (
  sessions: readonly CodingSession[],
  gone: SessionBook["gone"]
): NonNullable<SessionsShown["coding"]> => ({
  count: gone.count + sessions.length,
  costUsd: sessions.reduce((sum, one) => sum + one.costUsd, gone.costUsd),
  isCostReported: gone.isCostReported && sessions.every(isReported),
})

/** Every row there is, for whoever shows a part of them. */
export async function allRows(context: Context): Promise<{
  rows: SessionRow[]
  coding: SessionsShown["coding"]
  problem: string | null
}> {
  const { sessions, problem } = await codingSessions(context)
  const coding = await codingRows(sessions ?? [], context)
  const book = await wholeBook(context)
  const chats = await Promise.all(
    Object.entries(book.chats).map(([id, entry]) =>
      chatRow(id, entry, book, context)
    )
  )
  return {
    rows: [...chats, ...coding.rows],
    coding: sessions && totalCost(sessions, coding.gone),
    problem,
  }
}

export async function listSessions(
  asked: SessionsAsked,
  context: Context
): Promise<SessionsShown> {
  const { rows, coding, problem } = await allRows(context)
  return { ...groupsOf(rows, asked, context.tools.now()), coding, problem }
}

/**
 * The last `most` messages of a conversation with their answers. An answer can hold the words of a
 * provider's error, so nothing secret of this deployment leaves with it, for a page or an agent.
 */
export async function readConversation(
  id: string,
  most: number,
  context: Context
): Promise<Answer<Transcript & { row: SessionRow }>> {
  const [book, read] = await Promise.all([
    openBook(context).load(),
    openChats(context).read(id, most),
  ])
  const entry = book.chats[id]
  if (!entry || read === null) return NOT_THERE
  const row = await chatRow(id, entry, book, context)
  const shown = { ...read, from: row.from, row }
  return yes(JSON.parse(toJson(shown)) as typeof shown)
}

/** What is newer than `after`, or the newest `last`, or the last of those before `before`. */
export type CodingPart =
  { after: number } | { last: number; before?: number | undefined }

/** A part of what a coding session was asked, said and did. */
export const readCoding = (
  id: string,
  part: CodingPart,
  context: Context
): Promise<Answer<CodingRead>> =>
  askCoding(context, (server) =>
    "after" in part ? server.read(id, part.after) : readTail(server, id, part)
  )

/** The same for the page, with the row of the list. */
export async function readCodingShown(
  id: string,
  part: CodingPart,
  context: Context
): Promise<Answer<CodingShown>> {
  const answer = await readCoding(id, part, context)
  if (!answer.ok) return answer
  const { session, entries, next, from = 0 } = answer.value
  const { rows } = await codingRows([session], context)
  const [row] = rows
  return row
    ? yes({ entries, next, from, row, branch: session.branch })
    : NOT_THERE
}

/** An older server knows only `after`. It is read to its end then, which a log of a few pages allows. */
async function readTail(
  server: Pick<CodingServer, "read">,
  id: string,
  { last, before }: { last: number; before?: number | undefined }
): Promise<CodingRead & { from: number }> {
  let read = await server.read(id, 0, { last, before })
  if (read.from !== undefined) return { ...read, from: read.from }
  const entries = [...read.entries]
  while (read.entries.length > 0) {
    read = await server.read(id, read.next)
    entries.push(...read.entries)
  }
  const end = Math.min(before ?? entries.length, entries.length)
  const from = Math.max(0, end - last)
  return { ...read, entries: entries.slice(from, end), from, next: end }
}

/* ---- Changes ---- */

/** The row of one session. A coding session is known here from then on. */
export async function findSession(
  { kind, id }: SessionName,
  context: Context
): Promise<Answer<SessionRow>> {
  if (kind === "coding") {
    const answer = await readCodingShown(
      id,
      { after: Number.MAX_SAFE_INTEGER },
      context
    )
    return answer.ok ? yes(answer.value.row) : answer
  }
  const book = await openBook(context).load()
  const entry = book.chats[id]
  return entry ? yes(await chatRow(id, entry, book, context)) : NOT_THERE
}

export async function archiveSession(
  session: SessionName,
  archived: boolean,
  context: Context
): Promise<Answer<string>> {
  const there = await findSession(session, context)
  if (!there.ok) return there
  await openBook(context).set(session, {
    archivedTs: archived ? context.tools.now() : null,
  })
  return yes(archived ? "Archived the session." : "Brought the session back.")
}

export async function setSessionTopic(
  session: SessionName,
  topic: Topic,
  context: Context
): Promise<Answer<string>> {
  const there = await findSession(session, context)
  if (!there.ok) return there
  await openBook(context).set(session, { topic })
  return yes("Changed the topic.")
}

/**
 * Deletes a session for good. A coding session that works is stopped first, by its own server and as
 * part of the same request. Its branch and its pull request stay. A conversation that is being
 * answered is refused, because its answer would be saved again. What the agent changed stays in the
 * log of changes, which keeps its own words and only names the conversation.
 */
export async function deleteSession(
  { kind, id }: SessionName,
  context: Context
): Promise<Answer<string>> {
  const book = openBook(context)
  if (kind === "chat") {
    const row = await findSession({ kind, id }, context)
    if (!row.ok) return row
    if (row.value.status === "working")
      return no(
        409,
        "working",
        "The agent is still answering in this conversation. Stop the answer first, then delete it."
      )
    await openChats(context).remove(id)
    await book.removeChat(id)
    return yes("Deleted the conversation.")
  }
  const read = await askCoding(context, (server) =>
    server.read(id, Number.MAX_SAFE_INTEGER)
  )
  if (!read.ok) return read
  const { session } = read.value
  await book.learn([session])
  const removed = await askCoding(context, (server) => server.remove(id))
  if (!removed.ok)
    // The session was there a moment ago, so it is the address that this server does not have.
    return removed.status === 404
      ? no(
          409,
          "old_server",
          "The server for coding sessions has to be updated before it can delete one. Nothing was stopped or deleted. You can archive the session."
        )
      : removed
  await book.removeCoding(session)
  return yes("Deleted the session. Its branch and its pull request stay.")
}

const WHY_NO_BRANCH = {
  no_conversation: NOT_THERE,
  no_answer: no(
    409,
    "no_answer",
    "This answer is not saved, so nothing can begin from it. Load the conversation again."
  ),
  not_over: no(
    409,
    "not_over",
    "This answer is not finished. Branch from it when it is."
  ),
}

/** A new conversation `to` with all that was said up to an answer. The old one stays as it is. */
export async function branchConversation(
  id: string,
  after: BranchPoint,
  to: string,
  context: Context
): Promise<Answer<string>> {
  const book = openBook(context)
  const origin = (await book.load()).chats[id]
  if (!origin) return NOT_THERE
  const branched = await openChats(context).branch(id, after, to, origin.title)
  if (!branched.ok) return WHY_NO_BRANCH[branched.why]
  await book.branched(to, id, context.tools.now())
  return yes(to)
}

/** Takes in a conversation that only a browser had. One that is here already stays as it is. */
export async function keepConversation(
  id: string,
  said: Said[],
  context: Context
): Promise<Answer<string>> {
  const first = said.find(({ role }) => role === "user")?.text ?? ""
  if (!(await openBook(context).load()).chats[id]) {
    await openChats(context).keep(id, said)
    await openBook(context).add(
      id,
      context.tools.now(),
      { status: "done" },
      first
    )
  }
  return yes("Kept the conversation.")
}

/** A message to a coding session, or its stop. An archived one comes back with a message. */
export async function sendToCoding(
  id: string,
  text: string,
  context: Context
): Promise<Answer<string>> {
  const answer = await askCoding(context, (server) => server.send(id, text))
  if (!answer.ok) return answer
  await openBook(context).set({ kind: "coding", id }, { archivedTs: null })
  return yes("Sent the message.")
}
export async function stopCoding(
  id: string,
  context: Context
): Promise<Answer<string>> {
  const answer = await askCoding(context, (server) => server.stop(id))
  return answer.ok
    ? yes("Stopped the session. A message lets it go on.")
    : answer
}
