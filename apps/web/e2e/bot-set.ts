/**
 * Two strategies of one paper bot, for the scene "set": the same version of
 * the catalog on Bitcoin and on Ethereum, each with half the stake. The numbers
 * are made up, and the sentences about them are worked out by the bot's own
 * arithmetic, so that a test can say what the page must read.
 */
import {
  type BotTurn,
  defaultPlan,
  type MarketSpec,
  type Rule,
} from "@ktrader/core"
import {
  addTrade,
  DEFAULT_EDGE,
  edgeSentence,
  NO_TALLY,
  readEdge,
  type SettledTrade,
} from "@ktrader/core/edge-track"
import { market } from "@ktrader/core/flow/testing"
import { growsFrom, type LegStatus } from "@ktrader/core/plan-legs"
import { readingNow } from "@ktrader/core/sim/turn-reading"
import { bodyHash } from "@ktrader/core/strategy/catalog"
import { CONTRACT } from "@ktrader/core/units"
import { upDownOf } from "@ktrader/kalshi/coins"
import { currentWindow } from "@ktrader/kalshi/tickers"

import { ruleNamed, type SetLeg, strategyOf } from "../app/bot/plan-set"
import { BOT_SAMPLE_NOW } from "./bot-desk-folder"

const MINUTE = 60_000

/** The rule that both trade: the one a bot trades when nothing is assigned. */
const RULE = defaultPlan().rule

/** What the owner assigned, as the page's own command names it. */
export const SET_SENT: SetLeg[] = [
  {
    id: "btc",
    strategy: strategyOf(RULE),
    markets: [{ series: "KXBTC15M", share: 0.5 }],
  },
  {
    id: "eth",
    strategy: strategyOf(RULE),
    markets: [{ series: "KXETH15M", share: 0.5 }],
  },
]

/** What one strategy's settled trades say of its edge, as the bot would write it into its status. */
export function legOf(
  { id, strategy, markets }: SetLeg,
  fees: number,
  trades: readonly SettledTrade[]
): LegStatus {
  const tally = trades.reduce(
    (sum, trade) => addTrade(sum, trade, DEFAULT_EDGE.halfLifeDays),
    NO_TALLY
  )
  // The bot reads the edge of a part that grows from the share it began with.
  const from = markets.map(growsFrom).find((share) => share < 1)
  const reading = readEdge(tally, BOT_SAMPLE_NOW, DEFAULT_EDGE, from)
  return {
    id,
    strategy: bodyHash(ruleNamed(strategy, null) ?? RULE),
    markets,
    pnl: trades.reduce((sum, { made }) => sum + made, 0),
    fees,
    // The scene's settings stake by the edge, and such stakes follow what was measured.
    edge: { ...reading, follows: true, sentence: edgeSentence(reading, true) },
  }
}

const [BTC, ETH] = SET_SENT
if (BTC === undefined || ETH === undefined)
  throw new Error("The scene has two strategies.")

/** What the bot says of each: Bitcoin made $3.20 on two markets, and Ethereum lost $1.10 on one. */
export const SET_LEGS: LegStatus[] = [
  legOf(BTC, 420_000, [
    {
      ts: BOT_SAMPLE_NOW - 62 * MINUTE,
      orders: 1,
      qty: 6 * CONTRACT,
      expected: 480_000,
      made: 2_150_000,
    },
    {
      ts: BOT_SAMPLE_NOW - 31 * MINUTE,
      orders: 1,
      qty: 5 * CONTRACT,
      expected: 400_000,
      made: 1_050_000,
    },
  ]),
  legOf(ETH, 210_000, [
    {
      ts: BOT_SAMPLE_NOW - 47 * MINUTE,
      orders: 1,
      qty: 4 * CONTRACT,
      expected: 320_000,
      made: -1_100_000,
    },
  ]),
]

/** What a strategy decided on this contract at this moment: YES cost `ask`, and we gave it these odds. */
export function turnOn(
  leg: string,
  rule: Rule,
  spec: MarketSpec,
  { turn, ask, odds }: { turn: number; ask: number; odds: number }
): BotTurn {
  const reading = readingNow(rule, {
    ts: turn + 1_000,
    spec,
    bid: ask - 100,
    ask,
    bidQty: 500 * CONTRACT,
    askQty: 500 * CONTRACT,
    quoteAgeMs: 0,
    model: odds,
    blended: odds,
    lastWindowSd: null,
    newsWindow: false,
    past: { mid: () => null, index: () => null, bigNet: () => null },
  })
  return { ...reading, turn, qty: 4 * CONTRACT, leg, refused: null }
}

/** What a strategy saw `minutes` after the contract opened: UP for `ask`, at these odds. */
function turnOf(
  { id, markets: [first] }: SetLeg,
  minutes: number,
  ask: number,
  odds: number
): BotTurn {
  const series = first && upDownOf(first.series)
  const window = series && currentWindow(BOT_SAMPLE_NOW, series)
  if (!window) throw new Error("A contract of each coin trades at this time.")
  const { ticker, openTs, closeTs } = window
  return turnOn(id, RULE, market({ ticker, openTs, closeTs }), {
    ...{ turn: openTs + minutes * MINUTE, ask, odds },
  })
}

/** The bot's newest decisions: Bitcoin is too dear for its odds, and Ethereum was bought a minute ago. */
export const SET_TURNS: BotTurn[] = [
  turnOf(BTC, 5, 8_400, 0.85),
  turnOf(ETH, 5, 7_900, 0.79),
  turnOf(BTC, 6, 8_600, 0.86),
  turnOf(ETH, 6, 8_000, 0.92),
  turnOf(BTC, 7, 8_800, 0.88),
  turnOf(ETH, 7, 8_300, 0.83),
]
