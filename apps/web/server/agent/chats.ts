/**
 * Where conversations with the agent are kept, and the only place that decides whose they are.
 *
 * The owner of a conversation is the tenant of the signed-in session (`tenantOf`), never anything
 * that a browser sent. It is in the name of each document and in the document, and every read and
 * write here checks it (`own-document.ts`).
 *
 * | Below `agent/<tenant>/` | |
 * |---|---|
 * | `chats/<chat>.json` | `Chat`: the messages, in order, and those that wait (`queue.ts`) |
 * | `chats/<chat>/<turn>.json` | `Answer`: one answer as far as it got |
 * | `running/<chat>/<turn>.json` | There while that answer is not over, for `startSweeping` in `deployed.ts` |
 * | `latest-chat.json` | The conversation that the last message went to |
 * | `sessions.json` | The list with titles, states and topics: `session-book.ts` |
 *
 * All are changed by compare-and-swap only. The parsers let fields pass that they do not know:
 * two versions of the app run side by side during an update.
 */
import type { Effort } from "@ktrader/agent/provider"
import type { DocumentStore, Viewer } from "@ktrader/db"
import { type Loaded, updateDocument } from "@ktrader/db/documents"
import { tenantOf } from "@ktrader/db/tenant"
import { tenantFolder } from "@ktrader/db/tenant-documents"

import {
  isChatId,
  type MessageAsked,
  type Said,
  type Transcript,
  type TurnSent,
} from "../../lib/agent/conversation"
import {
  type MessageTaken,
  type QueueShown,
  type QueueStep,
  stepped,
} from "../../lib/agent/queue"
import type { BranchPoint } from "../../lib/agent/sessions"
import { START } from "../../lib/agent/thread"
import { logError } from "../log"

import { ownDocument } from "./own-document"
import {
  heldAfter,
  heldWith,
  interrupting,
  MOST_QUEUED,
  type Queue,
  queueOf,
  queueShown,
  withFirstBegun,
  withMessage,
  withQueue,
} from "./queue"
import { sessionBookOf } from "./session-book"
import { endingOf } from "./session-status"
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
  /** Missing until a message had to wait. */
  queue?: Queue
  /** The conversation that it was branched from, with the title that it had then. */
  from?: { id: string; title: string }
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
  | (Omit<MessageTaken, "conversation" | "turn"> & {
      ok: true
      /** False for a message that had arrived before. */
      isNew: boolean
      /** The answer to work on now, which somebody may already do. */
      work: AnswerKey | null
    })
  | { ok: false; why: "full" }

export type Arranged =
  | { ok: true; queue: QueueShown | null; work: AnswerKey | null }
  /** `sent`: its answer has begun. `gone`: it was removed on another page. */
  | { ok: false; why: "sent" | "gone" }

interface Updated {
  chat: Chat | null
  /** The answer that runs, or the one of the message that has just begun. */
  work: AnswerKey | null
  /** That one ran before. */
  isBusy: boolean
}

export type Branched =
  | { ok: true }
  | { ok: false; why: "no_conversation" | "no_answer" | "not_over" }

export type Chats = ReturnType<typeof chatsOf>

/** The conversations of one tenant. Nobody else's can be reached through it. */
export function chatsOf(store: DocumentStore, viewer: Viewer) {
  const owner = tenantOf(viewer)
  const folder = tenantFolder("agent", viewer)
  const named = (id: string): string => {
    if (!isChatId(id)) throw new Error("That is not the id of a conversation.")
    return id
  }

  const chatAt = (id: string) =>
    ownDocument(owner, `${folder}chats/${named(id)}.json`, parseChat)
  const answerAt = ({ chat, turn }: AnswerKey) =>
    ownDocument(
      owner,
      `${folder}chats/${named(chat)}/${named(turn)}.json`,
      parseAnswer
    )
  const latest = ownDocument(owner, `${folder}latest-chat.json`, parseLatest)
  const running = `${folder}running/`
  const markerOf = ({ chat, turn }: AnswerKey): string =>
    `${running}${named(chat)}/${named(turn)}.json`

  const book = sessionBookOf(store, viewer)
  /** The list heals by itself (`session-list.ts`), so an answer never waits for it or fails with it. */
  const list = (work: () => Promise<void>): Promise<void> =>
    work().catch((error: unknown) =>
      logError("writing a conversation into the list", error)
    )
  /** What is deleted cannot be listed again, so this always asks for the first page. */
  async function removeBelow(prefix: string): Promise<void> {
    for (;;) {
      const { documents } = await store.list(prefix)
      if (documents.length === 0) return
      await store.remove(documents.map(({ name }) => name))
    }
  }

  const loadChat = async (id: string): Promise<Chat | null> =>
    (await chatAt(id).load(store)).value
  const loadAnswer = (key: AnswerKey): Promise<Loaded<Answer>> =>
    answerAt(key).load(store)

  /** Stops the answer that message `id` interrupts, while that one runs. */
  async function stopFor(
    id: string,
    chat: Chat | null,
    work: AnswerKey | null,
    now: number
  ): Promise<void> {
    const item = chat && queueOf(chat).items.find((one) => one.id === id)
    if (work && item?.isNow && item.interrupts === work.turn)
      await stopAnswer(work, now)
  }

  /** Writes down that an answer has to stop. */
  async function stopAnswer(key: AnswerKey, now: number): Promise<void> {
    await updateDocument(store, answerAt(key), (answer) => {
      if (answer && (answer.state !== "running" || answer.stop)) return null
      return { ...(answer ?? emptyAnswer(now)), stop: true }
    })
    wake(stopName(key))
  }

  const emptyAnswer = (now: number): Answer => ({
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
  })
  const wakeName = (chat: string): string => `chat:${owner}/${chat}`
  const queueName = (chat: string): string => `queue:${owner}/${chat}`
  const stopName = ({ chat, turn }: AnswerKey): string =>
    `stop:${owner}/${chat}/${turn}`

  /**
   * The one way in which a conversation changes. `step` answers what it is then, or the same one to
   * leave it. When no answer runs, the first message of the queue that may go out begins in the
   * same write. So of two at the same time only one begins it, and the other one sees that.
   */
  async function update(
    id: string,
    now: number,
    step: (chat: Chat | null, isBusy: boolean) => Chat | null
  ): Promise<Updated> {
    const document = chatAt(id)
    for (;;) {
      const { value, etag } = await document.load(store)
      const turn = value?.turns.at(-1)?.id
      const last =
        turn === undefined ? null : (await loadAnswer({ chat: id, turn })).value
      const isBusy =
        turn !== undefined && (last?.state ?? "running") === "running"
      const found =
        value && last && !isBusy ? heldAfter(value, last, now) : value
      let next = step(found, isBusy)
      // One that was written while that answer ran and arrives after its end is held like the others.
      if (next && last && !isBusy && found && queueOf(found).items.length === 0)
        next = heldAfter(next, last, now)
      if (next && !isBusy && next.turns.length === (value?.turns.length ?? 0))
        next = withFirstBegun(next, now)
      if (next === null || next === value)
        return {
          chat: value,
          work: isBusy && turn !== undefined ? { chat: id, turn } : null,
          isBusy,
        }
      if ((await document.replace(store, next, etag)) === null) continue
      const newest = next.turns.at(-1)?.id
      const work = newest === undefined ? null : { chat: id, turn: newest }
      const isBegun = newest !== turn
      if (work && isBegun) {
        // Without it the answer is still found by whoever follows or sends again.
        await store.write(markerOf(work), "{}")
        await latest.save(store, { owner, chat: id })
        const begun = next.turns.at(-1) as ChatTurn
        await list(() => book.began(id, begun, now))
      }
      wake(queueName(id))
      wake(wakeName(id))
      return { chat: next, work: isBusy || isBegun ? work : null, isBusy }
    }
  }

  return {
    owner,
    loadChat,
    loadAnswer,
    latestChat: async (): Promise<string | null> =>
      (await latest.load(store)).value?.chat ?? null,

    /** What `wake.ts` calls this conversation, the messages that wait in it, and Stop. */
    ...{ wakeName, queueName, stopName },

    /** Saves while the saved version is `etag`. Null when somebody else was first. */
    replaceAnswer: (
      key: AnswerKey,
      answer: Answer,
      etag: string | null
    ): Promise<string | null> => answerAt(key).replace(store, answer, etag),

    /**
     * Writes a message down, once. It begins at once, or it waits while an answer runs. One that
     * interrupts stops that answer.
     */
    async begin(asked: MessageAsked, now: number): Promise<Begun> {
      const { conversation, id, history } = asked
      const came = { isNew: false, isFull: false }
      const { chat, work } = await update(
        conversation,
        now,
        (found, isRunning) => {
          const before: Chat = found ?? {
            ...{ owner, id: conversation, before: history, turns: [] },
          }
          const { items, removed } = queueOf(before)
          came.isNew =
            !before.turns.some((turn) => turn.id === id) &&
            !items.some((item) => item.id === id) &&
            !removed.includes(id)
          came.isFull = came.isNew && items.length >= MOST_QUEUED
          if (came.isFull) return found
          if (came.isNew) return withMessage(before, asked, isRunning, now)
          return found
        }
      )
      if (came.isFull || !chat) return { ok: false, why: "full" }
      const isQueued = queueOf(chat).items.some((item) => item.id === id)
      await stopFor(id, chat, work, now)
      return {
        ok: true,
        isNew: came.isNew,
        work,
        state: isQueued
          ? "queued"
          : chat.turns.some((turn) => turn.id === id)
            ? "begun"
            : "removed",
        queue: queueShown(chat),
      }
    },

    /** Changes the messages that wait. The same step twice is one. */
    async arrange(
      conversation: string,
      step: QueueStep,
      now: number
    ): Promise<Arranged> {
      const came = { why: null as "sent" | "gone" | null }
      const { chat, work } = await update(
        conversation,
        now,
        (found, isBusy) => {
          came.why = found ? null : "gone"
          if (!found) return null
          const { items, held, removed } = queueOf(found)
          if (step.kind !== "resume") {
            const { id } = step
            if (!items.some((item) => item.id === id)) {
              const isSent = found.turns.some((turn) => turn.id === id)
              // What was wanted is so already.
              const isDone =
                step.kind === "now" ? isSent : step.kind === "remove" && !isSent
              came.why = isDone ? null : isSent ? "sent" : "gone"
              // It can still arrive, when the page gave up on it.
              return step.kind === "remove" && !isSent && !removed.includes(id)
                ? withQueue(found, { removed: [...removed, id] })
                : found
            }
          }
          const next = stepped({ held, items }, step)
          const running = isBusy ? found.turns.at(-1)?.id : undefined
          const touched = next.items.map((item) => {
            const isIt = "id" in step && item.id === step.id
            if (!isIt || (step.kind !== "now" && step.kind !== "save"))
              return item
            // Pressed a second time it still means the same answer.
            const wasNow = items.some(
              ({ id, isNow }) => id === item.id && isNow
            )
            // A message that the owner has just touched is not late.
            return {
              ...(step.kind === "now" && !wasNow
                ? interrupting(item, running)
                : item),
              askedTs: now,
            }
          })
          return withQueue(found, {
            held: next.held,
            items: touched,
            ...(step.kind === "remove" && { removed: [...removed, step.id] }),
          })
        }
      )
      if (came.why !== null) return { ok: false, why: came.why }
      if (step.kind === "now") await stopFor(step.id, chat, work, now)
      return { ok: true, queue: chat && queueShown(chat), work }
    },

    /**
     * Writes down that an answer has to stop. What waits is held first, so nothing goes out when it
     * ends. False when there is no such answer.
     */
    async askToStop(key: AnswerKey, now: number): Promise<boolean> {
      const chat = await loadChat(key.chat)
      if (!chat?.turns.some(({ id }) => id === key.turn)) return false
      await update(key.chat, now, (found) => found && heldWith(found, "stop"))
      await stopAnswer(key, now)
      return true
    },

    /** An answer is over: begins the next message, if one may go out. Answers what there is to work on. */
    async settle(chat: string, now: number): Promise<AnswerKey | null> {
      const { work, isBusy } = await update(chat, now, (found) => found)
      // Whoever began that one may have died before it left the marker.
      if (work && isBusy) await store.write(markerOf(work), "{}")
      return work
    },

    emptyAnswer,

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
    /**
     * An answer came to its end. Its marker goes, and the list says how it ended, unless the next
     * message has begun.
     */
    async over(
      { chat, turn }: AnswerKey,
      answer: Pick<Answer, "state" | "events" | "aliveTs">
    ): Promise<void> {
      await store.remove([markerOf({ chat, turn })])
      await list(() => book.ended(chat, turn, endingOf(answer), answer.aliveTs))
    },

    /** Keeps what only a browser had. Nothing happens when the conversation is there. */
    async keep(id: string, before: Said[]): Promise<void> {
      await chatAt(id).replace(store, { owner, id, before, turns: [] }, null)
    },

    /** The last `most` messages with their answers, and the place from which a page follows on. */
    async read(id: string, most: number): Promise<Transcript | null> {
      const chat = await loadChat(id)
      if (chat === null) return null
      const turns = chat.turns.slice(-most)
      const earlier = chat.turns.length - turns.length
      const answers = await Promise.all(
        turns.map(({ id: turn }) => loadAnswer({ chat: id, turn }))
      )
      const newest = answers.at(-1)?.value?.events.length ?? 0
      return {
        id,
        before: earlier > 0 ? [] : chat.before,
        earlier,
        from: chat.from ?? null,
        turns: turns.map(({ id: turn, askedTs, message }, index) => ({
          ...{ id: turn, askedTs, message },
          events: answers[index]?.value?.events ?? [],
        })),
        // The message itself is the first part.
        place:
          turns.length === 0
            ? START
            : { turn: chat.turns.length - 1, parts: newest + 1 },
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
      title: string
    ): Promise<Branched> {
      const chat = await loadChat(id)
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
        copy.turns.map(({ id: turn }) => loadAnswer({ chat: id, turn }))
      )
      const whole = answers.flatMap(({ value }) => value ?? [])
      // A copy of one that runs would be worked on a second time.
      if (
        whole.length < answers.length ||
        whole.some(({ state }) => state === "running")
      )
        return { ok: false, why: "not_over" }
      // The answers first: a conversation that is there is whole.
      await Promise.all(
        copy.turns.map(({ id: turn }, index) =>
          answerAt({ chat: to, turn }).save(store, whole[index] as Answer)
        )
      )
      await chatAt(to).replace(
        store,
        { owner, id: to, ...copy, from: { id, title } },
        null
      )
      return { ok: true }
    },

    /** Deletes every message and answer. */
    async remove(id: string): Promise<void> {
      await removeBelow(`${running}${named(id)}/`)
      await removeBelow(`${folder}chats/${named(id)}/`)
      await store.remove([`${folder}chats/${named(id)}.json`])
    },

    /** The id of every conversation. */
    async listChats(): Promise<string[]> {
      const prefix = `${folder}chats/`
      const ids: string[] = []
      let next: string | null = null
      do {
        const page = await store.list(prefix, next)
        for (const { name } of page.documents) {
          const id = name.slice(prefix.length).replace(/\.json$/, "")
          // An answer lies one step deeper.
          if (isChatId(id)) ids.push(id)
        }
        next = page.next
      } while (next !== null)
      return ids
    },
  }
}
