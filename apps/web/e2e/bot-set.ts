/**
 * Two strategies of one paper bot, for the scene "set": the same version of
 * the catalog on Bitcoin and on Ethereum, each with half the stake. The numbers
 * are made up, and the sentences about them are worked out by the bot's own
 * arithmetic, so that a test can say what the page must read.
 */
import { defaultPlan } from "@ktrader/core"
import {
  addTrade,
  DEFAULT_EDGE,
  edgeSentence,
  NO_TALLY,
  readEdge,
  type SettledTrade,
} from "@ktrader/core/edge-track"
import type { LegStatus } from "@ktrader/core/plan-legs"
import { bodyHash } from "@ktrader/core/strategy/catalog"
import { CONTRACT } from "@ktrader/core/units"

import { type SetLeg, strategyOf } from "../app/bot/plan-set"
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
function legOf(
  { id, markets }: SetLeg,
  fees: number,
  trades: readonly SettledTrade[]
): LegStatus {
  const tally = trades.reduce(
    (sum, trade) => addTrade(sum, trade, DEFAULT_EDGE.halfLifeDays),
    NO_TALLY
  )
  const reading = readEdge(tally, BOT_SAMPLE_NOW, DEFAULT_EDGE)
  return {
    id,
    strategy: bodyHash(RULE),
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
