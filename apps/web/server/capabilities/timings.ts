/**
 * How old the bot's numbers were when it decided, for whoever measures it. The bot
 * writes all of it down already (`docs/bot.md`, "How fast it is"): these only read it.
 */
import type { BotTurn, SignalCost, SignalEntry } from "@ktrader/core"
import type { EngineSpeed } from "@ktrader/core/records/engine-speed"
import type {
  DelayDay,
  DelayOf,
  DelaySums,
  OrderDelay,
  TimeOf,
} from "@ktrader/core/records/order-delay"
import { delayOf } from "@ktrader/core/records/order-delay"
import { FEWEST } from "@ktrader/core/records/reaction"
import type { Reaction } from "@ktrader/core/records/reaction"
import { SPEED_KEYS } from "@ktrader/core/records/speed"
import type { SpeedReport } from "@ktrader/core/records/speed"

import { speedName } from "../../app/bot/speed-words"

import { at, inCents } from "./plain"

/** Every step of the last 24 hours that was measured. */
export const plainSpeed = ({ sinceTs, day }: SpeedReport) => ({
  countedSince: at(sinceTs),
  last24Hours: SPEED_KEYS.flatMap((key) => {
    const step = day[key]
    return step
      ? [
          {
            step: speedName(key).name,
            times: step.count,
            middleMs: step.middleMs,
            slowestTenthMs: step.slowMs,
          },
        ]
      : []
  }),
})

/** The timings of one decision, without what it saw or decided. Null for what nobody can tell. */
export function plainTiming(decision: BotTurn) {
  const { leg, ticker, turn, ts, ageMs, indexDelayMs, minuteAgeMs } = decision
  return {
    strategy: leg ?? null,
    ticker,
    turn: at(turn),
    decidedAfterMs: ts - turn,
    priceAgeMs: ageMs,
    indexBehindPriceMs: indexDelayMs ?? null,
    // The age of the price plus what the index is behind it.
    indexAgeMs:
      ageMs === null || indexDelayMs === undefined
        ? null
        : ageMs + indexDelayMs,
    newestMinuteBehindIndexMs: minuteAgeMs ?? null,
  }
}

export const namedDelay = ({
  tickToOrderMs,
  heardToOrderMs,
  orderToAnswerMs,
}: OrderDelay) => ({
  indexToOrderMs: tickToOrderMs,
  ofThatTheBotMs: heardToOrderMs,
  orderToAnswerMs,
})

const plainDelay = (delay: DelayOf | null) =>
  delay && {
    orders: delay.orders,
    middleMs: delay.middleMs,
    slowestTenthMs: delay.slowMs,
  }

const plainPair = ({
  middleMs,
  slowMs,
}: Pick<TimeOf, "middleMs" | "slowMs">) => ({
  middleMs,
  slowestTenthMs: slowMs,
})
const plainTimes = (times: TimeOf | null) =>
  times && { times: times.count, ...plainPair(times) }

/** `reaction` of `bot_delays`. What is in it and what is not: `packages/core/src/records/reaction.ts`. */
export function plainReaction(
  reaction: Reaction & { sinceTs: number }
): Record<string, unknown> {
  const { frames, orders, whole, parts } = reaction
  return {
    state: whole ? "measured" : "not enough yet",
    since: at(reaction.sinceTs),
    pricesTimed: frames,
    ordersTimed: orders,
    fewestOfEach: FEWEST,
    ...(whole && {
      ...plainPair(whole),
      atLeast: plainPair(whole.atLeast),
      atMost: plainPair(whole.atMost),
    }),
    parts: {
      threadBusy: plainTimes(parts.threadLate),
      waitForLook: plainTimes(parts.waitForLook),
      lookToOrder: plainTimes(parts.lookToOrder),
      orderToKalshi: plainTimes(parts.orderToExchange),
    },
    ordersWithATimeThatCannotBe: reaction.misdated,
    kalshiClockAheadOfServerMs: reaction.clockGapMs,
  }
}

/** `engine` of `bot_delays` and of `bot_status`: how fast a bot follows the market, and what that costs. */
export const plainEngine = (speed: EngineSpeed | undefined) =>
  speed === undefined
    ? null
    : {
        since: at(speed.sinceTs),
        seconds: Math.round(speed.forMs / 1_000),
        eventsASecond: perSecond(speed.events, speed.forMs),
        looksASecond: perSecond(speed.looks, speed.forMs),
        eventsJoinedIntoALaterLook: speed.joined,
        buysHeldBackByTheCap: speed.capped,
        eventToDecision: plainParts(speed.eventToDecision),
        decisionToOrder: plainParts(speed.decisionToOrder),
        threadBusyPercent: Math.round(speed.threadBusy * 1_000) / 10,
        processorsOfTheProcess: Math.round(speed.cpu * 100) / 100,
        memoryOfTheProcessMb: Math.round(speed.memory / 1_048_576),
      }

const perSecond = (count: number, ms: number): number =>
  ms > 0 ? Math.round((count * 10_000) / ms) / 10 : 0

/** To a hundredth of a millisecond: most of these times are shorter than a whole one. */
const plainParts = (times: TimeOf | null) => {
  const round = (ms: number): number => Math.round(ms * 100) / 100
  return (
    times &&
    plainTimes({
      ...times,
      middleMs: round(times.middleMs),
      slowMs: round(times.slowMs),
    })
  )
}

export const plainDelaySums = (one: DelaySums) => ({
  ordersTimed: one.timed,
  indexToOrder: plainDelay(one.tickToOrder),
  ofThatTheBot: plainDelay(one.heardToOrder),
  orderToAnswer: plainDelay(one.orderToAnswer),
})

/** One day of `bot_delays`. */
export const plainDelayDay = (one: DelayDay) => ({
  day: one.day,
  ...plainDelaySums(one),
})

/** What belongs beside the words of a signal's line and of the end of its order. Nothing for any other line. `cost` is what `signalCosts` made of it. */
export const signalTiming = ({ line }: SignalEntry, cost?: SignalCost) =>
  line.kind === "signal"
    ? {
        clientId: line.order?.clientId ?? null,
        // The words name it only once something was bought.
        sawCents: inCents(cost?.quoted ?? null),
        // By the time that the price carries. The turns of the status have the bot's own proof of it.
        priceAgeMs: line.ts - line.quote.ts,
        indexBehindPriceMs: line.indexDelayMs ?? null,
        newestMinuteBehindIndexMs: line.minuteAgeMs ?? null,
      }
    : line.kind === "order" && line.times
      ? { clientId: line.clientId, ...namedDelay(delayOf(line.times)) }
      : {}
