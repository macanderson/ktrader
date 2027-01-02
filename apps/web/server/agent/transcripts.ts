/**
 * Where conversations with the agent are kept, message by message, and the only place that decides
 * whose they are: the viewer of the signed-in session, never anything that a browser sent. The
 * owner is in the name of each document and in the document, and each read and write checks it.
 *
 * | Below `agent/<owner>/` | |
 * |---|---|
 * | `chats/<chat>.json` | `Chat`: the messages, in order |
 * | `chats/<chat>/<turn>.json` | `SavedAnswer`: the answer to one message as far as it got |
 * | `sessions.json` | The list with titles, states and topics: `session-book.ts` |
 *
 * The parsers let fields pass that they do not know: two versions of the app run side by side
 * during an update.
 */
import type { Effort } from "@ktrader/agent/provider"
import type { DocumentStore, Viewer } from "@ktrader/db"
import {
  type JsonDocument,
  jsonDocument,
  type Loaded,
  updateDocument,
} from "@ktrader/db/documents"

import {
  isChatId,
  type Said,
  type Transcript,
  type TurnSent,
} from "../../lib/agent/conversation"
import type { BranchPoint } from "../../lib/agent/sessions"

import { GONE_AFTER_MS } from "./session-status"

export interface ChatTurn {
  id: string
  askedTs: number
  message: string
  model?: string
  effort?: Effort
}
export interface Chat {
  owner: string
  id: string
  /** What was said before conversations were kept here, as the browser had it. */
  before: Said[]
  turns: ChatTurn[]
}
export interface SavedAnswer {
  owner: string
  state: "running" | "done" | "failed" | "stopped"
  aliveTs: number
  events: TurnSent[]
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const parseChat = (saved: unknown): Chat | null =>
  isRecord(saved) &&
  typeof saved.owner === "string" &&
  typeof saved.id === "string" &&
  Array.isArray(saved.before) &&
  Array.isArray(saved.turns)
    ? (saved as unknown as Chat)
    : null

const parseAnswer = (saved: unknown): SavedAnswer | null =>
  isRecord(saved) &&
  typeof saved.owner === "string" &&
  typeof saved.state === "string" &&
  Array.isArray(saved.events)
    ? (saved as unknown as SavedAnswer)
    : null

/** One string for the words that came letter by letter. A reader sees the same. */
export const packed = (events: readonly TurnSent[]): TurnSent[] =>
  events.reduce<TurnSent[]>((all, event) => {
    const last = all.at(-1)
    if (event.type === "text" && last?.type === "text")
      all[all.length - 1] = { type: "text", text: last.text + event.text }
    else all.push(event)
    return all
  }, [])

/** The same document, which refuses whatever is not this owner's or cannot be read. */
export function ownDocument<T extends { owner: string }>(
  owner: string,
  name: string,
  parse: (saved: unknown) => T | null
): JsonDocument<T> {
  const document = jsonDocument(name, parse)
  return {
    ...document,
    async load(from): Promise<Loaded<T>> {
      const found = await document.load(from)
      if (found.etag !== null && found.value?.owner !== owner)
        throw new Error(
          "A saved conversation is damaged or belongs to somebody else."
        )
      return found
    },
  }
}

export type Branched =
  | { ok: true; said: number }
  | { ok: false; why: "no_conversation" | "no_answer" | "not_over" }

/** The conversations of one viewer. Nobody else's can be reached through it. */
export function transcriptsOf(store: DocumentStore, { userId: owner }: Viewer) {
  const folder = `agent/${owner}/chats/`
  const named = (id: string): string => {
    if (!isChatId(id)) throw new Error("That is not the id of a conversation.")
    return id
  }
  const chatAt = (id: string) =>
    ownDocument(owner, `${folder}${named(id)}.json`, parseChat)
  const answerAt = (chat: string, turn: string) =>
    ownDocument(
      owner,
      `${folder}${named(chat)}/${named(turn)}.json`,
      parseAnswer
    )
  const load = async (id: string): Promise<Chat | null> =>
    (await chatAt(id).load(store)).value

  return {
    load,

    /** Keeps what only a browser had. Nothing happens when the conversation is there. */
    async keep(id: string, before: Said[]): Promise<void> {
      await chatAt(id).replace(store, { owner, id, before, turns: [] }, null)
    },

    /** Writes a message down. `before` counts only for a conversation that is not here yet. */
    async addMessage(
      id: string,
      before: Said[],
      turn: ChatTurn
    ): Promise<void> {
      await updateDocument(store, chatAt(id), (chat) =>
        chat?.turns.some((one) => one.id === turn.id)
          ? null
          : chat
            ? { ...chat, turns: [...chat.turns, turn] }
            : { owner, id, before, turns: [turn] }
      )
    },

    /** Whoever writes the answer is the only one who saves it. */
    saveAnswer: (
      chat: string,
      turn: string,
      answer: Omit<SavedAnswer, "owner">
    ): Promise<void> => answerAt(chat, turn).save(store, { owner, ...answer }),

    /** The last `most` messages with their answers. */
    async read(
      id: string,
      most: number
    ): Promise<Omit<Transcript, "from" | "isWorking"> | null> {
      const chat = await load(id)
      if (chat === null) return null
      const turns = chat.turns.slice(-most)
      const earlier = chat.turns.length - turns.length
      return {
        id,
        before: earlier > 0 ? [] : chat.before,
        earlier,
        turns: await Promise.all(
          turns.map(async ({ id: turn, askedTs, message }) => ({
            id: turn,
            askedTs,
            message,
            events: (await answerAt(id, turn).load(store)).value?.events ?? [],
          }))
        ),
      }
    },

    /**
     * Copies what was said up to an answer into the new conversation `to`. Only what is saved is
     * copied, so no tool runs again. The same copy twice is one.
     */
    async branch(
      id: string,
      after: BranchPoint,
      to: string,
      now: number
    ): Promise<Branched> {
      const chat = await load(id)
      if (chat === null) return { ok: false, why: "no_conversation" }
      let copy: Pick<Chat, "before" | "turns">
      if ("said" in after) {
        if (chat.before[after.said - 1]?.role !== "agent")
          return { ok: false, why: "no_answer" }
        copy = { before: chat.before.slice(0, after.said), turns: [] }
      } else {
        const at = chat.turns.findIndex((turn) => turn.id === after.turn)
        if (at === -1) return { ok: false, why: "no_answer" }
        copy = { before: chat.before, turns: chat.turns.slice(0, at + 1) }
      }
      const answers = await Promise.all(
        copy.turns.map(async (turn) => ({
          turn: turn.id,
          answer: (await answerAt(id, turn.id).load(store)).value,
        }))
      )
      const newest = answers.at(-1)
      if (
        newest &&
        (newest.answer === null ||
          (newest.answer.state === "running" &&
            now < newest.answer.aliveTs + GONE_AFTER_MS))
      )
        return { ok: false, why: "not_over" }
      // The answers first: a conversation that is there is whole.
      await Promise.all(
        answers.flatMap(({ turn, answer }) =>
          answer === null
            ? []
            : [answerAt(to, turn).save(store, { ...answer, owner })]
        )
      )
      await chatAt(to).replace(store, { owner, id: to, ...copy }, null)
      return { ok: true, said: copy.before.length + copy.turns.length }
    },

    /** Deletes every message and answer. */
    async remove(id: string): Promise<void> {
      const prefix = `${folder}${named(id)}/`
      // What is deleted cannot be listed again, so this always asks for the first page.
      for (;;) {
        const { documents } = await store.list(prefix)
        if (documents.length === 0) break
        await store.remove(documents.map(({ name }) => name))
      }
      await store.remove([`${folder}${named(id)}.json`])
    },
  }
}
