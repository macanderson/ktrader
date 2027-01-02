/**
 * Starts the paper bids of the experiment own-bid-in-front-in-wide-5-pm-books, a program of its
 * own beside the bots: `docs/paper-bid.md`. Nothing of the bot's process imports it.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

import { newYorkDay } from "@ktrader/core"
import { coinOf } from "@ktrader/kalshi/coins"
import { KalshiRest } from "@ktrader/kalshi/rest"
import { credentialsFrom } from "@ktrader/kalshi/sign"
import { KalshiSocket } from "@ktrader/kalshi/socket"
import { systemClock } from "@ktrader/live/clock"

import { PaperBids } from "./bids"
import { modelFrom } from "./forecast"
import { BitstampPrices } from "./prices"
import type { BidLine } from "./records"
import { PaperBidRunner } from "./runner"

const say = (message: string): void => {
  process.stdout.write(`${new Date().toISOString()} ${message}\n`)
}

const dir = process.env.BOT_PAPER_BID_DIR?.trim()
const modelFile = process.env.BOT_PAPER_BID_MODEL?.trim()
const credentials = credentialsFrom(
  process.env.KALSHI_API_KEY_ID,
  process.env.KALSHI_PRIVATE_KEY
)
if (!dir || !modelFile || !credentials) {
  say(
    "Set BOT_PAPER_BID_DIR to the folder for the records, BOT_PAPER_BID_MODEL to the file of the model, and KALSHI_API_KEY_ID and KALSHI_PRIVATE_KEY to a read-only key."
  )
  process.exit(78)
}
mkdirSync(dir, { recursive: true })
const fileOf = (closeTs: number): string =>
  join(dir, `${newYorkDay(closeTs)}.jsonl`)

const model: unknown = JSON.parse(readFileSync(modelFile, "utf8"))
const coins = (["ETH", "SOL"] as const).map((id) => {
  const coin = coinOf(id)
  if (!coin?.chart) throw new Error(`${id} has no series of price levels.`)
  return {
    series: coin.chart,
    model: modelFrom(model, id),
    prices: new BitstampPrices(`${id.toLowerCase()}usd`),
  }
})
// No signature: public data is all it may ask for over REST.
const rest = new KalshiRest()
const socket = new KalshiSocket({
  credentials,
  series: coins.map(({ series }) => series),
  onEvent: (event) => {
    runner.onEvent(event)
  },
  onMarketEvent: (event) => {
    runner.onMarketEvent(event)
  },
})
const runner = new PaperBidRunner({
  coins,
  clock: systemClock,
  socket,
  levelsOf: async (event) =>
    (await rest.event(event)).markets.map(({ spec }) => spec),
  bids: (write) => new PaperBids(write),
  store: {
    read: (closeTs) =>
      existsSync(fileOf(closeTs))
        ? readFileSync(fileOf(closeTs), "utf8")
            .split("\n")
            .filter(Boolean)
            .map((line) => JSON.parse(line) as BidLine)
        : [],
    write: (closeTs, line) => {
      appendFileSync(fileOf(closeTs), `${JSON.stringify(line)}\n`)
    },
  },
  say,
})

for (const signal of ["SIGTERM", "SIGINT"] as const)
  process.once(signal, () => {
    runner.stop()
    socket.stop()
    say("Stopped.")
    process.exit(0)
  })
socket.start()
runner.start()
say(`Paper bids started. Their records are in ${dir}.`)
