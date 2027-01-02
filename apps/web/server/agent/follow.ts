/**
 * A conversation as server-sent events: all that is saved after the place up to which the page has
 * read, and then whatever is added. It only reads, so a page can leave and come back as it likes,
 * and every page sees the same. Each event carries the place behind it as its id.
 *
 * It says something every 15 seconds: a tool or a model can take minutes without a word, and
 * Vercel ends a request that it passes on after 120 seconds of silence.
 */
import type { ChatSent, Place } from "../../lib/agent/conversation"
import { isDue } from "../../lib/agent/queue"
import { logError } from "../log"

import type { AnswerKey, Chat, Chats } from "./chats"
import { queueOf, queueShown } from "./queue"
import { isFree } from "./run"
import { eventLine } from "./turn"
import { listen } from "./wake"

export const STILL_HERE_MS = 15_000
/** How often it reads, for an answer that another server works on. */
const LOOK_MS = 1_000
const LOOK_IDLE_MS = 4_000

export interface Following {
  chats: Chats
  chat: Chat
  /** Null for a page that has nothing of it yet. */
  from: Place | null
  signal: AbortSignal
  /** Then the page connects again, and it is checked again who asks. */
  lifetimeMs: number
  now(): number
  /** Called for an answer that nobody works on. */
  revive(key: AnswerKey): void
}

export function followChat({
  chats,
  chat: opened,
  from,
  signal: read,
  lifetimeMs,
  now,
  revive,
}: Following): ReadableStream<Uint8Array> {
  const gone = new AbortController()
  const signal = AbortSignal.any([read, gone.signal])
  const encoder = new TextEncoder()

  return new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (event: ChatSent, place?: Place): void => {
        if (!signal.aborted)
          controller.enqueue(encoder.encode(eventLine(event, place)))
      }
      const beat = setInterval(() => send({ type: "here" }), STILL_HERE_MS)
      const end = setTimeout(() => gone.abort(), lifetimeMs)
      const ear = listen(chats.wakeName(opened.id))
      // Each part of an answer wakes the first one. Only this one is worth reading the queue again.
      const queueEar = listen(chats.queueName(opened.id))

      const follow = async (): Promise<void> => {
        let chat = opened
        // A place behind the end is from a conversation that was deleted and began anew.
        const isKnown =
          from !== null && from.turn < Math.max(chat.turns.length, 1)
        let { turn, parts } = isKnown ? from : { turn: 0, parts: 0 }
        let isCaughtUp = false
        const rest = async (ms: number): Promise<void> => {
          if (!isCaughtUp) send({ type: "here" })
          isCaughtUp = true
          await ear.wait(ms, signal)
        }
        let readTs = now()
        /** False when it was deleted. */
        const readChat = async (): Promise<boolean> => {
          queueEar.takeWoken()
          readTs = now()
          const found = await chats.loadChat(chat.id)
          chat = found ?? chat
          return found !== null
        }
        let rev: number | null = null
        /** Before the message that left it, so that no page shows that one twice. */
        const sendQueue = (): void => {
          const queue = queueShown(chat)
          if (!queue || queue.rev === rev) return
          rev = queue.rev
          send({ type: "queue", ...queue })
        }
        if (!isKnown)
          send({
            ...{ type: "chat", id: chat.id, before: chat.before },
            ...(chat.from && { from: chat.from }),
          })
        while (!signal.aborted) {
          sendQueue()
          const asked = chat.turns[turn]
          if (!asked) {
            await rest(LOOK_IDLE_MS)
            if (signal.aborted) return
            // It was deleted. The page connects again and hears that.
            if (!(await readChat())) return
            const last = chat.turns.at(-1)
            // Whoever worked on the last answer died before the next message began.
            if (last && !chat.turns[turn] && isDue(queueOf(chat)))
              revive({ chat: chat.id, turn: last.id })
            continue
          }
          if (parts === 0) {
            parts = 1
            send(
              { type: "asked", id: asked.id, text: asked.message },
              { turn, parts }
            )
          }
          const key = { chat: chat.id, turn: asked.id }
          const { value } = await chats.loadAnswer(key)
          for (const event of value?.events.slice(parts - 1) ?? []) {
            parts++
            send(event, { turn, parts })
          }
          if (value && value.state !== "running") {
            turn++
            parts = 0
            // The next message may have begun.
            if (!chat.turns[turn]) await readChat()
            continue
          }
          if (isFree(value, now())) revive(key)
          await rest(LOOK_MS)
          if (queueEar.takeWoken() || now() - readTs > LOOK_IDLE_MS)
            await readChat()
        }
      }
      void follow()
        // The page connects again and goes on from its place.
        .catch((error: unknown) => logError("following a conversation", error))
        .finally(() => {
          clearInterval(beat)
          clearTimeout(end)
          ear.close()
          queueEar.close()
          try {
            controller.close()
          } catch {
            // The reader has closed it.
          }
        })
    },
    cancel() {
      gone.abort()
    },
  })
}
