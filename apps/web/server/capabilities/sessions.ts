/**
 * The list of sessions in the app's chat, for agents: conversations and coding sessions.
 * `server/agent/session-list.ts` does the work, for the pages too.
 */
import type { ChangeName, ReaderName } from "@ktrader/capabilities/registry"

import type { TurnSent } from "../../lib/agent/conversation"
import { TOPIC_NAMES } from "../../lib/agent/sessions"
import { pageOf } from "../agent/session-groups"
import {
  allRows,
  archiveSession,
  branchConversation,
  deleteSession,
  findSession,
  readConversation,
  setSessionTopic,
} from "../agent/session-list"
import { detail, plan } from "./change-words"
import { type Changes, type Context, type Readers, yes } from "./handler"
import { at } from "./plain"

type SessionReader = Extract<
  ReaderName,
  `session_${string}` | `conversation_${string}`
>
type SessionChange = Extract<
  ChangeName,
  `session_${string}` | `conversation_${string}`
>

/** What the agent said in an answer, without its tools. */
const wordsOf = (events: readonly TurnSent[]): string =>
  events
    .flatMap((event) =>
      event.type === "text" || event.type === "question"
        ? [event.text]
        : event.type === "answer"
          ? ["\n\n"]
          : []
    )
    .join("")
    .trim()

export const sessionReaders: Pick<Readers, SessionReader> = {
  async session_list({ kind, topic, archived, limit, cursor }, context) {
    const { rows, coding, problem } = await allRows(context)
    const { rows: page, next } = pageOf(
      rows
        .filter(
          (row) =>
            row.isArchived === archived &&
            (kind === "all" || row.kind === kind) &&
            (topic === undefined || row.topic === topic)
        )
        .sort((a, b) => b.updatedTs - a.updatedTs || (a.id < b.id ? -1 : 1)),
      limit,
      cursor
    )
    return yes({
      sessions: page.map(({ updatedTs, ...row }) => ({
        ...row,
        updated: at(updatedTs),
      })),
      next,
      codingCost: coding,
      problem,
    })
  },

  async conversation_read({ id, last }, context) {
    const answer = await readConversation(id, last, context)
    if (!answer.ok) return answer
    const { row, before, turns, earlier } = answer.value
    return yes({
      title: row.title,
      status: row.status,
      note: row.note,
      from: row.from,
      earlier,
      saidBefore: before,
      messages: turns.map(({ id: turn, askedTs, message, events }) => ({
        id: turn,
        asked: at(askedTs),
        message,
        answer: wordsOf(events),
        tools: events.flatMap((event) =>
          event.type === "tool" && event.state !== "started"
            ? [event.title]
            : []
        ),
      })),
    })
  },
}

/** The session that a change is about. Nothing in it moves while the change is written down. */
async function meant(
  name: Parameters<typeof findSession>[0],
  context: Context
) {
  const row = await findSession(name, context)
  return row.ok
    ? yes([
        detail("Session", `${row.value.title} (${name.id})`),
        detail(
          "Kind",
          name.kind === "chat" ? "A conversation" : "A coding session"
        ),
      ])
    : row
}

export const sessionChanges: Pick<Changes, SessionChange> = {
  session_archive: {
    async prepare({ archived, ...name }, context) {
      const session = await meant(name, context)
      return session.ok
        ? plan(
            archived ? "Archive a session." : "Bring an archived session back.",
            ...session.value
          )
        : session
    },
    run: ({ archived, ...name }, context) =>
      archiveSession(name, archived, context),
  },

  session_topic_set: {
    async prepare({ topic, ...name }, context) {
      const session = await meant(name, context)
      return session.ok
        ? plan(
            "Change the topic of a session.",
            ...session.value,
            detail("Topic", TOPIC_NAMES[topic])
          )
        : session
    },
    run: ({ topic, ...name }, context) => setSessionTopic(name, topic, context),
  },

  session_delete: {
    async prepare(name, context) {
      const session = await meant(name, context)
      return session.ok
        ? plan("Delete a session for good.", ...session.value)
        : session
    },
    run: (name, context) => deleteSession(name, context),
  },

  conversation_branch: {
    async prepare({ id, turn }, context) {
      const session = await meant({ kind: "chat", id }, context)
      return session.ok
        ? plan(
            "Begin a new conversation from an answer.",
            ...session.value,
            detail("After the message", turn)
          )
        : session
    },
    async run({ id, turn }, context) {
      const to = context.tools.newId()
      const answer = await branchConversation(id, { turn }, to, context)
      return answer.ok ? yes(`Began the conversation ${to}.`) : answer
    },
  },
}
