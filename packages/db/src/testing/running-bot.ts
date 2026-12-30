/**
 * A bot that runs keeps its version until its owner moves it. So after every merge
 * the new web app works beside an older bot on the same documents, and the new bot
 * later goes on from what that one left. This file holds what the bot of 29 December
 * 2026 (commit ad6a4f0) left in the middle of a run, and what it accepts as commands.
 *
 * Nothing here ever changes. When a test fails with it, the code would stop or change
 * a bot that runs. Add a newer bot next to it and keep the old one, until no bot runs
 * that version any more.
 *
 * The code of that version wrote the documents itself, with made-up prices on paper
 * and against the stand-in exchange with "real" money.
 */
import { readFileSync } from "node:fs"

import type { DocumentStore } from "../blob"
import {
  type Check,
  exactly,
  isAmount,
  isBoolean,
  isCount,
  isId,
  isInteger,
  isMoment,
  isNumber,
  listOf,
  oneOf,
  orMissing,
  orNull,
} from "../check"

export interface RunningBot {
  /** When the older bot left. */
  leftAt: number
  /** Every document in the store by its name. A log is the list of its lines. */
  documents: Record<string, unknown>
}

/** What the older bot did next on paper, after a restart of its own: `apps/bot/src/running-bot.compat.test.ts`. */
export interface RunningPaperBot extends RunningBot {
  /** The odds of YES that its engine gave on both markets. */
  odds: number
  markets: unknown[]
  /** From when after `leftAt` on, best bid and best offer in cents, and contracts on each. */
  prices: [afterMs: number, bid: number, ask: number, contracts: number][]
  orders: {
    afterMs: number
    ticker: string
    side: string
    price?: number
    qty?: number
    refused?: string
  }[]
  end: { runId: string; state: string; cash: number; pnlRun: number }
}

/** The same with real money. Its stand-in exchange already had the orders in the `ledger` of its state. */
export interface RunningRealBot extends RunningBot {
  odds: number
  /** Minute by minute after `leftAt`: the market that ended, what was on offer in cents, and what the bot sent to the exchange. */
  minutes: {
    settles?: [ticker: string, result: "yes" | "no"]
    prices: [ticker: string, bid: number, ask: number, contracts: number][]
    orders: { ticker: string; book: string; price: number; qty: number }[]
  }[]
  end: {
    runId: string
    state: string
    cash: number
    pnlRun: number
    /** What the exchange says the account holds. */
    held: Record<string, number>
  }
}

const saved = (side: "paper" | "real"): unknown =>
  JSON.parse(
    readFileSync(new URL(`running-bot/${side}.json`, import.meta.url), "utf8")
  )

export const runningPaperBot = (): RunningPaperBot =>
  saved("paper") as RunningPaperBot
export const runningRealBot = (): RunningRealBot =>
  saved("real") as RunningRealBot

/** Puts the documents into a store as the older bot left them. */
export async function leaveDocuments(
  store: DocumentStore,
  { documents }: RunningBot
): Promise<void> {
  for (const [name, content] of Object.entries(documents))
    await store.write(
      name,
      Array.isArray(content)
        ? content.map((line) => `${line}\n`).join("")
        : JSON.stringify(content)
    )
}

/* What that version accepts as commands, copied from its code */

const numbers = <K extends string>(...names: K[]) =>
  Object.fromEntries(names.map((name) => [name, isNumber])) as Record<
    K,
    Check<number>
  >
const either =
  (...checks: Check<object>[]): Check<object> =>
  (value): value is object =>
    checks.some((check) => check(value))
const kind = <K extends string>(name: K) => ({
  kind: oneOf({ [name]: true } as Record<K, true>),
})

const isRule = exactly({
  version: isInteger,
  market: isId,
  entry: either(
    exactly({ ...kind("edge"), minEdge: isNumber, odds: isId }),
    exactly({
      ...kind("price_move"),
      ...numbers("move", "seconds"),
      stance: isId,
    }),
    exactly({
      ...kind("bitcoin_move"),
      ...numbers("bps", "seconds"),
      stance: isId,
    }),
    exactly({ ...kind("leader"), pick: isId }),
    exactly({ ...kind("last_window"), sd: isNumber, stance: isId }),
    exactly({
      ...kind("big_orders"),
      ...numbers("dollars", "seconds"),
      stance: isId,
    }),
    exactly({ ...kind("always"), side: isId })
  ),
  filters: exactly({
    secondsLeft: exactly(numbers("min", "max")),
    price: exactly(numbers("min", "max")),
    maxSpread: isNumber,
    hours: orNull(exactly(numbers("from", "to"))),
    skipNews: isBoolean,
  }),
  order: either(
    exactly({ ...kind("take"), maxSlippage: isNumber }),
    exactly({
      ...kind("wait"),
      ...numbers("offset", "cancelAfter"),
      cancelOnMove: orNull(isNumber),
    })
  ),
  exit: exactly({
    target: orNull(isNumber),
    stop: orNull(isNumber),
    after: orNull(isNumber),
    beforeClose: orNull(isNumber),
    onReversal: isBoolean,
    targetStyle: isId,
  }),
  size: either(
    exactly({ ...kind("contracts"), contracts: isNumber }),
    exactly({ ...kind("dollars"), dollars: isNumber }),
    exactly({
      ...kind("kelly"),
      ...numbers("fraction", "bankroll"),
      cap: orNull(isNumber),
    }),
    exactly({ ...kind("kelly"), ...numbers("fraction", "maxDollars") })
  ),
  maxEntries: isInteger,
  cooldown: isInteger,
  every: orMissing(isInteger),
})

const isCash: Check<number> = (value): value is number =>
  isInteger(value) && value >= 0

/**
 * Whether the bot of 29 December 2026 can read these commands. It takes a document
 * with one field more, or one less, for damaged, and then it ends its run at once. So
 * a field that a newer bot knows is only written for a bot whose status says that it
 * knows it.
 */
export const isReadByOlderBot: Check<object> = (value): value is object =>
  exactly({
    revision: isInteger,
    updatedTs: isMoment,
    enabled: isBoolean,
    mode: oneOf({ paper: true, demo: true, live: true }),
    plan: orNull(
      exactly({
        ...kind("rule"),
        rule: isRule,
        counted: isBoolean,
        checksum: orNull(
          (one): one is string =>
            typeof one === "string" && /^r\d{1,3}-[0-9a-f]{28}$/.test(one)
        ),
      })
    ),
    limits: exactly({
      maxOrderContracts: orNull(isAmount),
      maxMarketLoss: orNull(isAmount),
      maxOpenLoss: orNull(isAmount),
      maxDailyLoss: orNull(isAmount),
      maxTotalLoss: orNull(isAmount),
      maxDrawdown: orNull(isAmount),
      maxOrdersPerMinute: orNull(isAmount),
      maxOpenOrders: orNull(isAmount),
      maxQuoteAgeMs: orNull(isAmount),
      minSecondsToClose: orNull(isAmount),
    }),
    money: orMissing(
      orNull(
        exactly({
          bankroll: isCash,
          openedTs: isMoment,
          sizing: either(
            exactly({ ...kind("kelly"), fraction: isAmount }),
            exactly({ ...kind("percent"), percent: isAmount }),
            exactly({ ...kind("dollars"), dollars: isCash }),
            exactly({ ...kind("contracts"), contracts: isCount })
          ),
          minTrade: isCash,
          maxTrade: orNull(isCash),
        })
      )
    ),
    armedTs: isMoment,
    armedUntil: orNull(isMoment),
    flattenOnStop: isBoolean,
    clearedOrders: orMissing(listOf(isId)),
    lost: orMissing(listOf(isId)),
  })(value)
