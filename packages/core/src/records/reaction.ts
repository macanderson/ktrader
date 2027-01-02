/**
 * How long the bot needs from a price of Kraken or Bitstamp to an order at Kalshi that
 * such a price would cause. `bot_delays` answers with it.
 *
 * No rule starts from such a price yet, so no order shows the whole way. Its two halves
 * are measured where they happen, and they meet at the moment when a look of the bot begins:
 *
 * 1. `HeardFrame`, a sample every `FRAME_EVERY_MS` (`apps/bot/src/frame-times.ts`): how late the
 *    bot's thread was just before, and how long a look would have taken to begin, had this
 *    price called for one. No look is started or moved for it.
 * 2. `OrderLineTimes`, each order that opened something: from the look that decided it until
 *    Kalshi took it in. So deciding, saving the books and the log, signing and the way there are in it.
 *
 * A middle of sums is not the sum of the middles, so every sample is added to every order.
 * That takes the halves for independent. `atLeast` and `atMost` need no such thing: they hold
 * however slow samples and slow orders go together. They also hold whatever the clocks say,
 * because Kalshi cannot have taken an order in before it left, or after the answer came.
 *
 * Not in it: the way of the price from the exchange to the bot's server, the rule's own work
 * on the prices before it calls for a look, and looks that such prices would add.
 */
import type { OrderLineTimes } from "../bot"

import { middleAndSlow } from "./order-delay"
import type { TimeOf } from "./order-delay"

/** One price of an exchange that was timed. All but `ts` in milliseconds. */
export interface HeardFrame {
  /** When the bot heard it. */
  ts: number
  /** How late the bot's thread came to a timer just before. A price that arrives meanwhile waits as long. */
  lateMs: number
  /** From hearing it until a look would have begun. */
  waitMs: number
  /** How far Kalshi's clock was ahead of the server's, below zero when it was behind, 0 when the two may agree. */
  clockGapMs: number
}

/** With fewer samples or fewer orders than this there is no number: the slowest tenth would be one of them. */
export const FEWEST = 20

type Pair = Pick<TimeOf, "middleMs" | "slowMs">

export interface Reaction {
  /** Samples of the first half, and orders that show the second. */
  frames: number
  orders: number
  /** Null until there are `FEWEST` of both. */
  whole: (Pair & { atLeast: Pair; atMost: Pair }) | null
  parts: {
    threadLate: TimeOf | null
    waitForLook: TimeOf | null
    lookToOrder: TimeOf | null
    orderToExchange: TimeOf | null
  }
  /** Orders that Kalshi's clock puts before they left or after they were answered. They count as taken in at the nearer of the two. */
  misdated: number
  /** The middle of `HeardFrame.clockGapMs`. */
  clockGapMs: number | null
}

/** The value at a part of sorted ones: the smallest that so many of them do not exceed. */
const valueAt = (sorted: readonly number[], part: number): number => {
  const place = Math.ceil(part * sorted.length - 1e-9)
  return sorted[Math.min(sorted.length, Math.max(1, place)) - 1] ?? 0
}

/** Just above nine tenths, where the slowest tenth begins in `middleAndSlow`. */
const SLOW = 0.9 + 1e-6

/**
 * Up to where, or from where, this part of the sums of two can lie, whichever of one goes with
 * whichever of the other. If at most a part `a` of one lies above x, and a part `b` of the
 * other above y, then at most `a + b` of the sums lie above x + y. The same from below.
 */
function limitOf(
  xs: readonly number[],
  ys: readonly number[],
  part: number,
  side: "most" | "least"
): number {
  const whole = side === "most" ? 1 + part : part
  const [from, to] = side === "most" ? [part, 1] : [0, part]
  const splits = [
    from,
    to,
    ...xs.map((_, n) => (n + 1) / xs.length),
    ...ys.map((_, n) => whole - (n + 1) / ys.length),
  ].filter((split) => split >= from && split <= to)
  return splits.reduce(
    (best, split) => {
      const sum = valueAt(xs, split) + valueAt(ys, whole - split)
      return side === "most" ? Math.min(best, sum) : Math.max(best, sum)
    },
    side === "most" ? Infinity : -Infinity
  )
}

const countsOf = (values: readonly number[]): Map<number, number> => {
  const counts = new Map<number, number>()
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1)
  return counts
}

/** The middle and the slowest tenth of every one of `xs` with every one of `ys`. */
function ofAllSums(xs: readonly number[], ys: readonly number[]): Pair {
  const sums = new Map<number, number>()
  const others = [...countsOf(ys)]
  for (const [x, n] of countsOf(xs))
    for (const [y, m] of others) sums.set(x + y, (sums.get(x + y) ?? 0) + n * m)
  const sorted = [...sums].sort(([a], [b]) => a - b)
  const all = xs.length * ys.length
  const at = (place: number): number => {
    let passed = 0
    return sorted.find(([, n]) => (passed += n) >= place)?.[0] ?? 0
  }
  return {
    middleMs: at(Math.ceil(all / 2)),
    slowMs: at(all - Math.ceil(all / 10) + 1),
  }
}

const byValue = (values: readonly number[]): number[] =>
  [...values].sort((a, b) => a - b)

/** From the look that decided an order, by what is known of it. Null when a clock was set back meanwhile. */
function stepsOf({ lookTs, sentTs, exchangeTs, answeredTs }: OrderLineTimes) {
  if (lookTs === undefined || sentTs < lookTs) return null
  const lookToOrder = sentTs - lookTs
  const isKnown =
    exchangeTs !== undefined && answeredTs !== undefined && answeredTs >= sentTs
  if (!isKnown) return { lookToOrder, there: null }
  const takenTs = Math.min(answeredTs, Math.max(sentTs, exchangeTs))
  return {
    lookToOrder,
    there: {
      orderToExchange: takenTs - sentTs,
      lookToExchange: takenTs - lookTs,
      lookToAnswer: answeredTs - lookTs,
      isMisdated: takenTs !== exchangeTs,
    },
  }
}

export function reactionOf(
  frames: readonly HeardFrame[],
  orders: readonly OrderLineTimes[]
): Reaction {
  const steps = orders.flatMap((times) => stepsOf(times) ?? [])
  const there = steps.flatMap((step) => step.there ?? [])
  const heard = byValue(frames.map(({ lateMs, waitMs }) => lateMs + waitMs))
  const sent = byValue(
    steps.flatMap(({ lookToOrder, there }) => (there ? [lookToOrder] : []))
  )
  const answered = byValue(there.map(({ lookToAnswer }) => lookToAnswer))
  const limits = (ys: readonly number[], side: "most" | "least"): Pair => ({
    middleMs: limitOf(heard, ys, 0.5, side),
    slowMs: limitOf(heard, ys, SLOW, side),
  })
  return {
    frames: heard.length,
    orders: there.length,
    whole:
      heard.length < FEWEST || there.length < FEWEST
        ? null
        : {
            ...ofAllSums(
              heard,
              there.map(({ lookToExchange }) => lookToExchange)
            ),
            atLeast: limits(sent, "least"),
            atMost: limits(answered, "most"),
          },
    parts: {
      threadLate: middleAndSlow(frames.map(({ lateMs }) => lateMs)),
      waitForLook: middleAndSlow(frames.map(({ waitMs }) => waitMs)),
      lookToOrder: middleAndSlow(steps.map(({ lookToOrder }) => lookToOrder)),
      orderToExchange: middleAndSlow(
        there.map(({ orderToExchange }) => orderToExchange)
      ),
    },
    misdated: there.filter(({ isMisdated }) => isMisdated).length,
    clockGapMs:
      middleAndSlow(frames.map(({ clockGapMs }) => clockGapMs))?.middleMs ??
      null,
  }
}
