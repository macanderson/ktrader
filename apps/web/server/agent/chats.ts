/**
 * Where conversations with the agent are kept, and the only place that decides whose they are.
 *
 * The owner of a conversation is the tenant of the signed-in session (`tenantOf`), never anything
 * that a browser sent. It is in the name of each document and in the document, and every read and
 * write here checks it.
 *
 * | Below `agent/<tenant>/` | |
 * |---|---|
 * | `chats/<chat>.json` | `Chat`: the messages, in order |
 * | `chats/<chat>/<turn>.json` | `Answer`: one answer as far as it got |
 * | `running/<chat>/<turn>.json` | There while that answer is not over, for `startSweeping` in `deployed.ts` |
 * | `latest-chat.json` | The conversation that the last message went to |
 *
 * All are changed by compare-and-swap only. The parsers let fields pass that they do not know:
 * two versions of the app run side by side during an update.
 */
import type { Effort } from "@ktrader/agent/provider"
import type { DocumentStore, Viewer } from "@ktrader/db"
import {
  type JsonDocument,
  jsonDocument,
  type Loaded,
  updateDocument,
} from "@ktrader/db/documents"
import { tenantOf } from "@ktrader/db/tenant"
import { tenantFolder } from "@ktrader/db/tenant-documents"

import {
  isChatId,
  type MessageAsked,
  type Said,
  type TurnSent,
} from "../../lib/agent/conversation"

import { wake } from "./wake"

export interface ChatTurn {
  /** Made up by the browser for each message, so that one that arrives twice is known. */
  id: string
  askedTs: number
  message: string
  model?: string
  effort?: Effort
}

export interface Chat {
  /** The tenant. */
  owner: string
  id: string
  /** What was said before conversations were kept here, as the browser had it. */
  before: Said[]
  turns: ChatTurn[]
}

export interface Call {
  id: string
  name: string
  input: unknown
  isChange: boolean
  /** The run of the answer that made it, from 1. */
  run: number
  /** `unknown`: the server died while it ran. Such a change is never made again by itself. */
  state: "started" | "done" | "failed" | "unknown"
  /** What the model was told, shortened. */
  result: string | null
}

export interface Answer {
  owner: string
  state: "running" | "done" | "failed" | "stopped"
  /** Names whoever works on it. Null: nobody, and the next one may take it. */
  run: string | null
  /** How often somebody took it up. */
  runs: number
  /** When whoever works on it last saved something. */
  aliveTs: number
  /** Somebody pressed Stop. */
  stop: boolean
  /** A change has an unknown outcome, and the agent has not begun to look at anything since. */
  mustLook: boolean
  /** Only ever added to: a reader names how many it has. */
  events: TurnSent[]
  calls: Call[]
  spentUsd: number
  costUsd: number | null
}

export interface AnswerKey {
  chat: string
  turn: string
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

const parseAnswer = (saved: unknown): Answer | null =>
  isRecord(saved) &&
  typeof saved.owner === "string" &&
  typeof saved.state === "string" &&
  typeof saved.runs === "number" &&
  typeof saved.aliveTs === "number" &&
  Array.isArray(saved.events) &&
  Array.isArray(saved.calls)
    ? (saved as unknown as Answer)
    : null

interface Latest {
  owner: string
  chat: string
}
const parseLatest = (saved: unknown): Latest | null =>
  isRecord(saved) &&
  typeof saved.owner === "string" &&
  typeof saved.chat === "string"
    ? (saved as unknown as Latest)
    : null

export type Begun =
  /** `isNew` is false for a message that had arrived before. */
  { ok: true; isNew: boolean } | { ok: false; why: "busy" }

export type Chats = ReturnType<typeof chatsOf>

/** The conversations of one tenant. Nobody else's can be reached through it. */
export function chatsOf(store: DocumentStore, viewer: Viewer) {
  const owner = tenantOf(viewer)
  const folder = tenantFolder("agent", viewer)
  const named = (id: string): string => {
    if (!isChatId(id)) throw new Error("That is not the id of a conversation.")
    return id
  }

  /** The same document, which refuses whatever is not this owner's or cannot be read. */
  function own<T extends { owner: string }>(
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
  const chatAt = (id: string) =>
    own(`${folder}chats/${named(id)}.json`, parseChat)
  const answerAt = ({ chat, turn }: AnswerKey) =>
    own(`${folder}chats/${named(chat)}/${named(turn)}.json`, parseAnswer)
  const latest = own(`${folder}latest-chat.json`, parseLatest)
  const running = `${folder}running/`
  const markerOf = ({ chat, turn }: AnswerKey): string =>
    `${running}${named(chat)}/${named(turn)}.json`

  const loadChat = async (id: string): Promise<Chat | null> =>
    (await chatAt(id).load(store)).value
  const loadAnswer = (key: AnswerKey): Promise<Loaded<Answer>> =>
    answerAt(key).load(store)

  return {
    owner,
    loadChat,
    loadAnswer,
    latestChat: async (): Promise<string | null> =>
      (await latest.load(store)).value?.chat ?? null,

    /** What `wake.ts` calls this conversation. */
    wakeName: (chat: string): string => `chat:${owner}/${chat}`,
    stopName: ({ chat, turn }: AnswerKey): string =>
      `stop:${owner}/${chat}/${turn}`,

    /** Saves while the saved version is `etag`. Null when somebody else was first. */
    replaceAnswer: (
      key: AnswerKey,
      answer: Answer,
      etag: string | null
    ): Promise<string | null> => answerAt(key).replace(store, answer, etag),

    /**
     * Writes a message down, once. Two messages at the same time cannot both begin an answer:
     * each adds itself to the version of the chat in which the answer before was over.
     */
    async begin(asked: MessageAsked, now: number): Promise<Begun> {
      const { conversation, id, message, history, model, effort } = asked
      const document = chatAt(conversation)
      const key = { chat: conversation, turn: id }
      for (;;) {
        const { value, etag } = await document.load(store)
        const isNew = !value?.turns.some((turn) => turn.id === id)
        if (isNew) {
          const last = value?.turns.at(-1)
          if (last) {
            const before = await loadAnswer({
              chat: conversation,
              turn: last.id,
            })
            if ((before.value?.state ?? "running") === "running")
              return { ok: false, why: "busy" }
          }
          const turn: ChatTurn = {
            id,
            askedTs: now,
            message,
            ...(model !== undefined && { model }),
            ...(effort !== undefined && { effort }),
          }
          const next: Chat = value
            ? { ...value, turns: [...value.turns, turn] }
            : { owner, id: conversation, before: history, turns: [turn] }
          if ((await document.replace(store, next, etag)) === null) continue
          // Without it the answer is still found by whoever follows or sends again.
          await store.write(markerOf(key), "{}")
          await latest.save(store, { owner, chat: conversation })
          wake(this.wakeName(conversation))
        }
        return { ok: true, isNew }
      }
    },

    /** Writes down that an answer has to stop. False when there is no such answer. */
    async askToStop(key: AnswerKey, now: number): Promise<boolean> {
      const chat = await loadChat(key.chat)
      if (!chat?.turns.some(({ id }) => id === key.turn)) return false
      await updateDocument(store, answerAt(key), (answer) => {
        if (answer && (answer.state !== "running" || answer.stop)) return null
        return { ...(answer ?? this.emptyAnswer(now)), stop: true }
      })
      wake(this.stopName(key))
      return true
    },

    emptyAnswer: (now: number): Answer => ({
      owner,
      state: "running",
      run: null,
      runs: 0,
      aliveTs: now,
      stop: false,
      mustLook: false,
      events: [],
      calls: [],
      spentUsd: 0,
      costUsd: 0,
    }),

    /** Every answer that is not over, as far as the markers know. */
    async listRunning(): Promise<AnswerKey[]> {
      const keys: AnswerKey[] = []
      let next: string | null = null
      do {
        const page = await store.list(running, next)
        for (const { name } of page.documents) {
          const [chat = "", turn = ""] = name
            .slice(running.length)
            .replace(/\.json$/, "")
            .split("/")
          if (isChatId(chat) && isChatId(turn)) keys.push({ chat, turn })
        }
        next = page.next
      } while (next !== null)
      return keys
    },
    notRunning: (key: AnswerKey): Promise<void> =>
      store.remove([markerOf(key)]),
  }
}
