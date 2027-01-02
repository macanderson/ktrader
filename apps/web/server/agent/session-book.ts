/**
 * What the session list keeps of its own, in one document: `agent/<tenant>/sessions.json`. All of a
 * conversation that a row needs, and of a coding session what its server does not know: the topic
 * and whether it is archived. So a list reads one document, and never the conversations.
 *
 * Changed by compare-and-swap only. An entry takes some 300 bytes.
 */
import type { CodingSession } from "@ktrader/agent/sessions"
import type { DocumentStore, Viewer } from "@ktrader/db"
import { updateDocument } from "@ktrader/db/documents"
import { tenantOf } from "@ktrader/db/tenant"
import { tenantFolder } from "@ktrader/db/tenant-documents"

import {
  type SessionKind,
  type SessionStatus,
  titleOf,
  type Topic,
  topicOf,
} from "../../lib/agent/sessions"

import { ownDocument } from "./own-document"
import type { Ending } from "./session-status"

export interface ChatEntry {
  title: string
  topic: Topic
  createdTs: number
  /** When it last changed, for its place in the list. */
  updatedTs: number
  /**
   * As it was when it was last written down. While it says `working`, the saved answer to `turn`
   * says how it stands (`standingOfChat`).
   */
  status: Exclude<SessionStatus, "queued">
  /** What it asks, or why it failed. */
  note: string | null
  /** The last message. Null for a conversation that only has what a browser handed over. */
  turn: string | null
  archivedTs: number | null
  from: { id: string; title: string } | null
}
export interface CodingEntry {
  topic: Topic
  archivedTs: number | null
}
export interface SessionBook {
  /** The tenant. */
  owner: string
  chats: Record<string, ChatEntry>
  coding: Record<string, CodingEntry>
  /** The coding sessions that were deleted, so that the total of the costs stays true. */
  gone: { count: number; costUsd: number; isCostReported: boolean }
  /** When the stored conversations were last compared with this list (`session-scan.ts`). */
  scannedTs?: number
}
/** A message, as far as the list needs it. */
type Asked = Pick<{ id: string; message: string }, "id" | "message">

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

export const codingTopic = ({
  title,
  repository,
}: Pick<CodingSession, "title" | "repository">): Topic =>
  topicOf(title, repository.endsWith("-data") ? "research" : "app")

export function sessionBookOf(store: DocumentStore, viewer: Viewer) {
  const owner = tenantOf(viewer)
  const document = ownDocument(
    owner,
    `${tenantFolder("agent", viewer)}sessions.json`,
    parseBook
  )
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
    entry: Pick<ChatEntry, "status"> & Partial<ChatEntry>,
    /** What it is called after. */
    message: string
  ) =>
    change((book) =>
      book.chats[id]
        ? null
        : {
            ...book,
            chats: {
              ...book.chats,
              [id]: {
                ...{ title: titleOf(message), topic: topicOf(message) },
                ...{ createdTs: now, updatedTs: now, turn: null },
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
    async began(
      id: string,
      { id: turn, message }: Asked,
      now: number
    ): Promise<void> {
      const working = { status: "working", note: null, turn } as const
      await add(id, now, working, message)
      await changeChat(id, () => ({
        ...working,
        ...{ updatedTs: now, archivedTs: null },
      }))
    },
    /** How the answer to `turn` ended. Nothing happens when the next message was sent meanwhile. */
    ended: (id: string, turn: string, ending: Ending, now: number) =>
      changeChat(id, (entry) =>
        entry.turn === turn && entry.status === "working"
          ? { ...ending, updatedTs: now }
          : null
      ),

    /** One that is stored and not in the list: only a browser had it, or the list missed it. */
    add,
    scanned: (now: number) => change((book) => ({ ...book, scannedTs: now })),
    /** A branch is called like what it came from, and lies in the same topic. */
    branched: (id: string, from: string, now: number) =>
      change((book) => {
        const origin = book.chats[from]
        if (!origin || book.chats[id]) return null
        const entry: ChatEntry = {
          ...origin,
          ...{ createdTs: now, updatedTs: now, turn: null },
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
