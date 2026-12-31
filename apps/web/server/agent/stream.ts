/**
 * The answer to a message to the agent, as server-sent events while the work goes on.
 * It writes something every 15 seconds: a tool or a model can take minutes without a
 * word, and Vercel ends a request that it passes on after 120 seconds of silence.
 */
import type { TurnSent } from "../../lib/agent/conversation"

import { eventLine } from "./turn"

/** As often as the live prices, `HEARTBEAT_EVERY` in packages/live/src/stream.ts. */
export const STILL_HERE_MS = 15_000
/** A comment. `readEvents` and every other reader of server-sent events skip it. */
const STILL_HERE = ":\n\n"

const BROKE: TurnSent = {
  type: "end",
  ok: false,
  text: "The storage did not answer. Look at the card before you try again.",
  costUsd: 0,
  models: [],
}

/** `signal` says that nobody reads any more. `work` resolves when `answer` is done, and never rejects. */
export function turnStream(
  answer: (
    send: (event: TurnSent) => void,
    signal: AbortSignal
  ) => Promise<void>
): { stream: ReadableStream<Uint8Array>; work: Promise<void> } {
  const gone = new AbortController()
  const encoder = new TextEncoder()
  let work: Promise<void> = Promise.resolve()
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const write = (text: string): void => {
        if (!gone.signal.aborted) controller.enqueue(encoder.encode(text))
      }
      const send = (event: TurnSent): void => write(eventLine(event))
      write(STILL_HERE)
      const beat = setInterval(() => write(STILL_HERE), STILL_HERE_MS)
      work = answer(send, gone.signal)
        .catch(() => send(BROKE))
        .finally(() => {
          clearInterval(beat)
          if (!gone.signal.aborted) controller.close()
        })
    },
    cancel() {
      gone.abort()
    },
  })
  return { stream, work }
}
