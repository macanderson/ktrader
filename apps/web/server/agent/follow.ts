/**
 * A conversation as server-sent events: all that is saved after the place up to which the page has
 * read, and then whatever is added. It only reads, so a page can leave and come back as it likes,
 * and every page sees the same. Each event carries the place behind it as its id.
 *
 * It says something every 15 seconds: a tool or a model can take minutes without a word, and
 * Vercel ends a request that it passes on after 120 seconds of silence.
 */
import type { ChatSent, Place } from "../../lib/agent/conversation"
import { logError } from "../log"

import type { AnswerKey, Chat, Chats } from "./chats"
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
        if (!isKnown)
          send({
            ...{ type: "chat", id: chat.id, before: chat.before },
            ...(chat.from && { from: chat.from }),
          })
        while (!signal.aborted) {
          const asked = chat.turns[turn]
          if (!asked) {
            await rest(LOOK_IDLE_MS)
            if (signal.aborted) return
            const found = await chats.loadChat(chat.id)
            // It was deleted. The page connects again and hears that.
            if (found === null) return
            chat = found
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
            continue
          }
          if (isFree(value, now())) revive(key)
          await rest(LOOK_MS)
        }
      }
      void follow()
        // The page connects again and goes on from its place.
        .catch((error: unknown) => logError("following a conversation", error))
        .finally(() => {
          clearInterval(beat)
          clearTimeout(end)
          ear.close()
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
