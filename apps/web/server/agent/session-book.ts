/**
 * What the session list keeps of its own, in one document: `agent/<owner>/sessions.json`. All of a
 * conversation that a row needs, and of a coding session what its server does not know: the topic
 * and whether it is archived. So a list reads one document, and never the conversations.
 *
 * Changed by compare-and-swap only. An entry takes some 300 bytes.
 */
import type { CodingSession } from "@ktrader/agent/sessions"
import type { DocumentStore, Viewer } from "@ktrader/db"
import { updateDocument } from "@ktrader/db/documents"

import type { Said } from "../../lib/agent/conversation"
import {
  type SessionKind,
  type SessionStatus,
  titleOf,
  type Topic,
  topicOf,
} from "../../lib/agent/sessions"

import { noteOf } from "./session-status"
import { ownDocument } from "./transcripts"

export interface ChatEntry {
  title: string
  topic: Topic
  createdTs: number
  /** When it last changed, for its place in the list. */
  updatedTs: number
  /** As it was when it was last written down. `standingOfChat` says what it is now. */
  status: Exclude<SessionStatus, "queued">
  /** What it asks, or why it failed. */
  note: string | null
  aliveTs: number
  archivedTs: number | null
  from: { id: string; title: string } | null
}
export interface CodingEntry {
  topic: Topic
  archivedTs: number | null
}
export interface SessionBook {
  owner: string
  chats: Record<string, ChatEntry>
  coding: Record<string, CodingEntry>
  /** The coding sessions that were deleted, so that the total of the costs stays true. */
  gone: { count: number; costUsd: number; isCostReported: boolean }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
const parseBook = (saved: unknown): SessionBook | null =>
  isRecord(saved) &&
  typeof saved.owner === "string" &&
  isRecord(saved.chats) &&
  isRecord(saved.coding) &&
  isRecord(saved.gone)
    ? (saved as unknown as SessionBook)
    : null

/** How an answer ended. */
export type Ending =
  | { status: "done" | "stopped" }
  | { status: "waiting" | "failed"; note: string }

export const codingTopic = ({
  title,
  repository,
}: Pick<CodingSession, "title" | "repository">): Topic =>
  topicOf(title, repository.endsWith("-data") ? "research" : "app")

export function sessionBookOf(store: DocumentStore, { userId: owner }: Viewer) {
  const document = ownDocument(owner, `agent/${owner}/sessions.json`, parseBook)
  const empty = (): SessionBook => ({
    owner,
    chats: {},
    coding: {},
    gone: { count: 0, costUsd: 0, isCostReported: true },
  })
  const change = (work: (book: SessionBook) => SessionBook | null) =>
    updateDocument(store, document, (saved) => work(saved ?? empty()))
  const changeChat = (
    id: string,
    work: (entry: ChatEntry) => Partial<ChatEntry> | null
  ) =>
    change((book) => {
      const entry = book.chats[id]
      const next = entry && work(entry)
      return entry && next
        ? { ...book, chats: { ...book.chats, [id]: { ...entry, ...next } } }
        : null
    })
  const add = (
    id: string,
    now: number,
    entry: Pick<ChatEntry, "title" | "topic" | "status"> & Partial<ChatEntry>
  ) =>
    change((book) =>
      book.chats[id]
        ? null
        : {
            ...book,
            chats: {
              ...book.chats,
              [id]: {
                ...{ createdTs: now, updatedTs: now, aliveTs: now },
                ...{ note: null, archivedTs: null, from: null },
                ...entry,
              },
            },
          }
    )

  return {
    load: async (): Promise<SessionBook> =>
      (await document.load(store)).value ?? empty(),

    /** A message of the owner: a new conversation, or the next step of one. It answers what was asked. */
    async began(id: string, message: string, now: number): Promise<void> {
      const working = { status: "working", note: null } as const
      const title = titleOf(message)
      await add(id, now, { title, topic: topicOf(message), ...working })
      await changeChat(id, () => ({
        ...working,
        ...{ updatedTs: now, aliveTs: now, archivedTs: null },
      }))
    },
    alive: (id: string, now: number) =>
      changeChat(id, ({ status }) =>
        status === "working" ? { aliveTs: now } : null
      ),
    ended: (id: string, ending: Ending, now: number) =>
      changeChat(id, () => ({
        status: ending.status,
        note: "note" in ending ? noteOf(ending.note) : null,
        ...{ updatedTs: now, aliveTs: now },
      })),

    /** A conversation that only a browser had. */
    keep: (id: string, said: readonly Said[], now: number) => {
      const first = said.find(({ role }) => role === "user")?.text ?? ""
      return add(id, now, {
        title: titleOf(first),
        topic: topicOf(first),
        status: "done",
      })
    },
    /** A branch is called like what it came from, and lies in the same topic. */
    branched: (id: string, from: string, now: number) =>
      change((book) => {
        const origin = book.chats[from]
        if (!origin || book.chats[id]) return null
        const entry: ChatEntry = {
          ...origin,
          ...{ createdTs: now, updatedTs: now, aliveTs: now },
          ...{ status: "done", note: null, archivedTs: null },
          from: { id: from, title: origin.title },
        }
        return { ...book, chats: { ...book.chats, [id]: entry } }
      }),

    /** Archives or brings back, or changes the topic. Nothing happens to a session that is not there. */
    set: (
      { kind, id }: { kind: SessionKind; id: string },
      next: Partial<CodingEntry>
    ) =>
      kind === "chat"
        ? changeChat(id, () => next)
        : change((book) => {
            const entry = book.coding[id]
            return entry
              ? {
                  ...book,
                  coding: { ...book.coding, [id]: { ...entry, ...next } },
                }
              : null
          }),

    /** Gives each coding session that is new here its topic, once. */
    learn: (sessions: readonly CodingSession[]) =>
      change((book) => {
        const unseen = sessions.filter(({ id }) => !book.coding[id])
        if (unseen.length === 0) return null
        const coding = { ...book.coding }
        for (const session of unseen)
          coding[session.id] = { topic: codingTopic(session), archivedTs: null }
        return { ...book, coding }
      }),

    removeChat: (id: string) =>
      change((book) => {
        const { [id]: removed, ...chats } = book.chats
        return removed ? { ...book, chats } : null
      }),
    removeCoding: ({
      id,
      costUsd,
      isCostReported,
    }: Pick<CodingSession, "id" | "costUsd" | "isCostReported">) =>
      change((book) => {
        const { [id]: removed, ...coding } = book.coding
        if (!removed) return null
        const { gone } = book
        return {
          ...book,
          coding,
          gone: {
            count: gone.count + 1,
            costUsd: gone.costUsd + costUsd,
            isCostReported: gone.isCostReported && isCostReported !== false,
          },
        }
      }),
  }
}
