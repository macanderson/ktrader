/**
 * Asks Kalshi which official indexes a key gets on the socket. Kalshi documents
 * the question as the action `indexlist` of its index channel:
 * https://docs.kalshi.com/websockets/cfbenchmarks-value
 *
 * It is asked on a line of its own, which is closed after the answer. The answer is
 * news for people: no price, no subscription and no rule rests on it. So everything
 * that is not a clear answer is null, "not known", and nothing is tried again.
 * Server only.
 */
import type { Agent } from "node:http"

import { dialKalshi, REAL_TIMERS } from "./connection"
import type { Dial, Line, Timers } from "./connection"
import { LIVE_HOSTS } from "./hosts"
import type { KalshiCredentials } from "./sign"
import { asRow, readFrame, readNumber, readText } from "./wire"
import type { Frame } from "./wire"

const CHANNEL = "cfbenchmarks_value"
const LIST = "cfbenchmarks_value_indexlist"
/** The numbers of the two commands, the first and the only ones on this line. */
const SUBSCRIBE = 1
const ASK = 2
/** The longest wait for the whole conversation. */
const WAIT_MS = 10_000

export interface IndexListOptions {
  credentials: KalshiCredentials
  /** The real exchange unless told otherwise. */
  url?: string
  /** For networks that need a proxy. */
  agent?: Agent
  now?: () => number
  /** Kalshi's socket at `url` unless told otherwise. */
  dial?: Dial
  timers?: Timers
}

/** The ids as Kalshi writes them: "BRTI", "ETHUSD_RTI". Null when it did not say. Never throws. */
export function askIndexList({
  credentials,
  url = LIVE_HOSTS.socket,
  agent,
  now = Date.now,
  dial = (events) => dialKalshi({ url, credentials, agent, now }, events),
  timers = REAL_TIMERS,
}: IndexListOptions): Promise<readonly string[] | null> {
  return new Promise((resolve) => {
    /** Kalshi's number for the subscription that the question is about. */
    let sid: number | null = null
    let isOver = false
    let line: Line | null = null
    let stopWaiting: (() => void) | null = null

    const end = (ids: readonly string[] | null): void => {
      if (isOver) return
      isOver = true
      stopWaiting?.()
      line?.cut()
      resolve(ids)
    }
    const send = (command: object): void => {
      line?.send(JSON.stringify(command))
    }

    const hear = (text: string): void => {
      let frame: Frame
      try {
        frame = readFrame(text)
      } catch {
        // No answer to anything. The wait has an end.
        return
      }
      if (sid === null) {
        if (frame.id !== SUBSCRIBE) return
        sid = subscriptionOf(frame)
        if (sid === null) end(null)
        else
          send({
            id: ASK,
            cmd: "update_subscription",
            params: { sid, action: "indexlist" },
          })
      } else if (frame.type === LIST && frame.sid === sid) end(idsOf(frame))
      // An error, or an answer that the documentation does not know.
      else if (frame.id === ASK) end(null)
    }

    try {
      line = dial({
        // Without index ids no readings come, so the answer is all that this line brings.
        onOpen: () => {
          send({
            id: SUBSCRIBE,
            cmd: "subscribe",
            params: { channels: [CHANNEL] },
          })
        },
        onPing: () => undefined,
        onPong: () => undefined,
        onMessage: (text) => {
          if (!isOver) hear(text)
        },
        onClose: () => {
          end(null)
        },
      })
    } catch {
      end(null)
      return
    }
    stopWaiting = timers.after(WAIT_MS, () => {
      end(null)
    })
  })
}

/** Kalshi's number for the subscription. Null when it did not open one. */
function subscriptionOf({ type, msg }: Frame): number | null {
  if (type !== "subscribed") return null
  try {
    const row = asRow(msg, type)
    return readText(row, "channel") === CHANNEL ? readNumber(row, "sid") : null
  } catch {
    return null
  }
}

function idsOf({ type, msg }: Frame): readonly string[] | null {
  try {
    const ids: unknown = asRow(msg, type).index_ids
    return Array.isArray(ids) &&
      ids.every((id): id is string => typeof id === "string")
      ? ids
      : null
  } catch {
    return null
  }
}
