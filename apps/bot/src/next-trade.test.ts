/**
 * The bot, a backtest and the Bot page make the same order of the same settings. The
 * numbers are the page's example (`SAMPLE_TRADE`): YES is on offer at 80 cents, and the
 * strategy puts it at 85%. With its fee a contract costs 81.12 cents.
 *
 * The sizes were recorded from the bot of 30 December 2026 (a119b02), before one function
 * decided them for the bot and the page (`fitTrade`). They never change: a bot that runs
 * would buy something else after an update.
 */
import type { BotMoney, RiskLimits, Rule } from "@ktrader/core"
import {
  BOT_REACTION,
  CONTRACT,
  DEFAULT_MONEY,
  DOLLAR,
  exampleOf,
  exampleTrade,
  PAPER_LIMITS,
  stakeOf,
} from "@ktrader/core"
import { runBacktest } from "@ktrader/core/sim/backtest"
import { barsFrom } from "@ktrader/core/sim/testing"
import type { Row } from "@ktrader/core/sim/testing"
import { STANDARD_FEES } from "@ktrader/core/risk/account"
import { describe, expect, it } from "vitest"

import { bench, market, ruleWith, TICK_MS } from "./testing/bench"

const TICKER = "TEST-1"
const [BID, ASK] = [78, 80]
const ODDS = 0.85

/** Pays the price on offer and no more. */
const RULE = ruleWith({ entry: { kind: "edge", minEdge: 1, odds: "model" } })
/** May pay up to 90 cents, where a contract costs 90.63 cents with its fee. */
const PAYS_MORE = ruleWith({
  ...RULE,
  order: { kind: "take", maxSlippage: 10 },
  filters: { price: { min: 10, max: 95 } },
})

const ALL: BotMoney["sizing"] = { kind: "percent", percent: 100 }
const SEVEN: BotMoney["sizing"] = { kind: "contracts", contracts: 7 }
const sum = (dollars: number): BotMoney["sizing"] => ({
  kind: "dollars",
  dollars: dollars * DOLLAR,
})

interface Case {
  /** What the account is worth, in dollars. It holds nothing yet. */
  worth: number
  /** What differs from the settings of a new account: half of the Kelly stake and no bound. */
  money?: Partial<BotMoney>
  limits?: Partial<RiskLimits>
  rule?: Rule
}

/** What is sent, in hundredths of a contract. 0 when nothing is. */
const RECORDED: [name: string, qty: number, settings: Case][] = [
  ["half of the Kelly stake", 1_266, { worth: 100 }],
  ["the same of one dollar", 12, { worth: 1 }],
  ["the same of five cents", 1, { worth: 0.05 }],
  ["the same of a million dollars", 12_666_942, { worth: 1_000_000 }],
  ["all of the account", 123_272, { worth: 1_000, money: { sizing: ALL } }],
  [
    "all of it, where the order may pay more",
    110_337,
    { worth: 1_000, money: { sizing: ALL }, rule: PAYS_MORE },
  ],
  ["$25", 3_081, { worth: 1_000, money: { sizing: sum(25) } }],
  ["10 cents", 12, { worth: 1_000, money: { sizing: sum(0.1) } }],
  [
    "less than a hundredth of a contract costs",
    0,
    { worth: 1_000, money: { sizing: sum(0.008) } },
  ],
  ["7 contracts", 700, { worth: 1_000, money: { sizing: SEVEN } }],
  [
    "7 contracts, and cash for a part of them",
    615,
    { worth: 5, money: { sizing: SEVEN } },
  ],
  [
    "a largest trade",
    6_163,
    { worth: 1_000, money: { maxTrade: 50 * DOLLAR } },
  ],
  [
    "a largest trade, where the order may pay more",
    5_516,
    { worth: 1_000, money: { maxTrade: 50 * DOLLAR }, rule: PAYS_MORE },
  ],
  [
    "a largest trade that is a share",
    6_163,
    { worth: 1_000, money: { shares: { maxTrade: 0.05 } } },
  ],
  [
    "a smallest trade above the stake",
    2_466,
    { worth: 100, money: { minTrade: 20 * DOLLAR } },
  ],
  [
    "a limit for one market",
    3_080,
    { worth: 1_000, limits: { maxMarketLoss: 25 * DOLLAR } },
  ],
  [
    "a limit for one market that is a share",
    3_080,
    { worth: 1_000, money: { shares: { maxMarketLoss: 0.025 } } },
  ],
  [
    "a largest order",
    1_000,
    { worth: 1_000, limits: { maxOrderContracts: 10 } },
  ],
  [
    "a limit for one market that leaves less than the smallest trade",
    0,
    {
      worth: 1_000,
      money: { minTrade: 50 * DOLLAR },
      limits: { maxMarketLoss: 25 * DOLLAR },
    },
  ],
  [
    "the same as shares",
    0,
    {
      worth: 1_000,
      money: { shares: { minTrade: 0.05, maxMarketLoss: 0.025 } },
    },
  ],
  [
    "a largest order that is less than the smallest trade",
    0,
    {
      worth: 1_000,
      money: { minTrade: 50 * DOLLAR },
      limits: { maxOrderContracts: 10 },
    },
  ],
  [
    "cash for less than the smallest trade",
    0,
    { worth: 10, money: { minTrade: 12 * DOLLAR } },
  ],
  [
    "a smallest trade that only the room for rounding falls short of",
    1_231,
    { worth: 10, money: { sizing: ALL, minTrade: 10 * DOLLAR } },
  ],
  [
    "a limit that lets no order through",
    0,
    { worth: 1_000, limits: { maxOpenOrders: 0 } },
  ],
]

const moneyOf = ({ money }: Case): BotMoney => ({ ...DEFAULT_MONEY, ...money })
const limitsOf = ({ limits }: Case): RiskLimits => ({
  ...PAPER_LIMITS,
  ...limits,
})

/** The size of the first order that the bot sends, and why it sent none. */
async function orderOfBot(
  settings: Case
): Promise<{ qty: number; refused: string | null }> {
  const desk = bench()
  desk.trader("a", { paperCash: settings.worth * DOLLAR })
  desk.list(market())
  desk.setOdds(TICKER, ODDS)
  await desk.arm(settings.rule ?? RULE, {
    money: moneyOf(settings),
    limits: limitsOf(settings),
  })
  for (let looks = 0; looks < 4; looks++) {
    // More on offer than any of them asks for: the page's example knows no book.
    desk.quote(TICKER, BID, ASK, 5_000_000)
    await desk.run(TICK_MS)
  }
  const signals = (await desk.signals()).flatMap(({ line }) =>
    line.kind === "signal" ? [line] : []
  )
  return {
    qty: signals[0]?.order?.qty ?? 0,
    refused: signals[0]?.refused ?? null,
  }
}

/** What the one trade of a backtest of the same settings took out of the account. The market pays nothing. */
function paidInBacktest(settings: Case): number {
  const { maxOrderContracts } = limitsOf(settings)
  const start = settings.worth * DOLLAR
  const { account } = runBacktest({
    rule: settings.rule ?? RULE,
    markets: [
      barsFrom(
        Array.from({ length: 15 }, (): Row => [BID, ASK]),
        { odds: new Uint16Array(15).fill(ODDS * 10_000), result: "no" }
      ),
    ],
    reaction: BOT_REACTION,
    dataset: { id: "test", version: "1", lockedFrom: Number.MAX_SAFE_INTEGER },
    locked: false,
    tried: 1,
    account: {
      start,
      money: moneyOf(settings),
      mostContracts: maxOrderContracts,
    },
  })
  if (!account) throw new Error("The backtest has no account.")
  return start - account.end
}
/** The balance is rounded down to a hundredth of a cent, so that much is paid for `qty`. */
const paidFor = (qty: number): number =>
  Math.ceil(
    stakeOf({ book: "bid", price: ASK * 100, qty }, STANDARD_FEES) / 100
  ) * 100

/** A backtest knows the cash, the largest order and sums for the bounds of a trade, and none of the other limits. */
const isForBacktest = ({ money, limits }: Case): boolean =>
  money?.shares === undefined &&
  Object.keys(limits ?? {}).every((name) => name === "maxOrderContracts")

describe("an order", () => {
  it.each(RECORDED)(
    "of the bot is as large as it was, and the page shows it: %s",
    async (_, qty, settings) => {
      const sent = await orderOfBot(settings)
      expect(sent.qty).toBe(qty)
      const { rule = RULE, worth } = settings
      const shown = exampleTrade(
        moneyOf(settings),
        limitsOf(settings),
        worth * DOLLAR,
        exampleOf(rule)
      )
      expect(Math.round(shown.contracts * CONTRACT)).toBe(qty)
      // Where the bot wrote down why it sent nothing, the page says the same.
      if (sent.refused !== null) expect(shown.cut).toBe(sent.refused)
    }
  )

  it.each(RECORDED.filter(([, , settings]) => isForBacktest(settings)))(
    "of a backtest is as large as the bot's: %s",
    (_, qty, settings) => {
      expect(paidInBacktest(settings)).toBe(paidFor(qty))
    }
  )
})
