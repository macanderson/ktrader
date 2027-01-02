/** What the bot of a sample made, made up like the rest of the gallery. The sums are the real ones. */
import { OLD_BOTS } from "@ktrader/core/bots/list"
import { defaultPlan } from "@ktrader/core"
import { strikeGap } from "@ktrader/core/records/position-marks"
import {
  type LedgerSide,
  ledgerTotals,
  type LedgerTrade,
} from "@ktrader/core/records/run-ledger"
import type { DayTally } from "@ktrader/core/sim/stats"
import {
  againstTest,
  type TestedPart,
} from "@ktrader/core/strategy/against-test"
import { bodyHash } from "@ktrader/core/strategy/catalog"
import { projectedMonths } from "@ktrader/core/strategy/projected-months"
import { seriesOf } from "@ktrader/kalshi/coins"
import { formatMarket } from "@ktrader/kalshi/tickers"

import type { BotReading } from "@/app/bot/api"
import { strategyName } from "@/app/bot/words"
import type { RunLedger, RunLine } from "@/app/bots/api"
import { marketName } from "@/app/strategies/markets"

const QUARTER = 15 * 60_000
const DAY = 86_400_000
const SERIES = "KXBTC15M"
/** Contracts of every trade, in hundredths. */
const QTY = 1_000

const side = (price: number, ts: number): LedgerSide => ({
  ...{ qty: QTY, price, value: price * QTY, fees: 170 * QTY },
  ...{ fromTs: ts, toTs: ts + 2_000 },
})

/** The trade in the window that closed `at` windows ago. Every fifth one lost, and every fourth one was sold. */
function tradeAt(at: number, now: number): LedgerTrade {
  const closeTs = Math.floor(now / QUARTER) * QUARTER - at * QUARTER
  const isWon = at % 5 !== 2
  const isSold = at % 4 === 1
  const price = 5_200 + (at % 6) * 200
  const bought = side(price, closeTs - QUARTER + 180_000)
  const sold = isSold ? side(price + 900, closeTs - 120_000) : null
  const fees = bought.fees + (sold?.fees ?? 0)
  const payout = sold ? 0 : isWon ? 10_000 * QTY : 0
  const isNo = at % 3 === 0
  // The coin stood on the side that was bought, a little further with a higher price.
  const strike = { floor: 94_000 + (at % 7) * 125, cap: null }
  const spot = strike.floor + (isNo ? -1 : 1) * (price - 4_900) * 0.09
  return {
    ticker: formatMarket({
      ...{ series: SERIES, closeTs },
      strike: { kind: "updown" },
    }),
    leg: null,
    side: isNo ? "no" : "yes",
    bought,
    sold,
    held: sold ? 0 : QTY,
    end: sold ? "sold" : "held",
    closeTs,
    result: isNo === isWon ? "no" : "yes",
    payout,
    fees,
    pnl: (sold?.value ?? 0) + payout - bought.value - fees,
    odds: (price + 420) / 10_000,
    edge: 250 + (at % 4) * 40,
    gain3m: 90,
    ...{ spot, strike, gap: strikeGap(spot, strike) },
  }
}

/** Four weeks of a test with `markets` markets a day. */
const testDays = (now: number, markets: number): DayTally[] =>
  Array.from({ length: 28 }, (_, at) => ({
    day: new Date(now - (40 - at) * DAY).toISOString().slice(0, 10),
    ...{ trades: markets, markets, wins: 20, losses: markets - 20 },
    qty: markets * 100,
    // A day is never like the one before, or the average would look certain.
    pnl: markets * 100 * (350 + (at % 2 === 0 ? 300 : -300)),
    ...{ squares: markets * 10_000, worstLoss: 5_370 },
    ...{ paid: markets * 520_000, fees: markets * 17_000 },
  }))

export function sampleLedger({
  now,
  side: money,
}: Pick<BotReading, "now" | "side">): RunLedger {
  const [bot] = OLD_BOTS.filter((one) => one.id === money)
  if (!bot) throw new Error("The two old bots are always on the list.")
  const { rule } = defaultPlan()
  const part: TestedPart = {
    ...{ leg: null, series: SERIES, market: rule.market },
    test: {
      from: now - 41 * DAY,
      through: now - 12 * DAY,
      days: testDays(now, 40),
    },
  }
  const line = (
    id: string,
    trades: LedgerTrade[],
    startedTs: number,
    endedTs: number | null
  ): RunLine => {
    const { curve: _curve, ...totals } = ledgerTotals(trades)
    return {
      ...{ id, bot: bot.id, startedTs, endedTs, totals },
      mode: money === "real" ? "live" : "paper",
      stopReason: endedTs === null ? null : "stopped_by_owner",
      against: againstTest([part], trades, seriesOf, {
        startedTs,
        untilTs: endedTs ?? now,
      }),
    }
  }
  const trades = Array.from({ length: 40 }, (_, at) => tradeAt(at + 1, now))
  const run = line("sample-run", trades, now - DAY, null)
  const before = trades.slice(20).map((one) => ({
    ...one,
    ...(one.closeTs && { closeTs: one.closeTs - 3 * DAY }),
  }))
  return {
    ...{ now, bot },
    runs: [
      run,
      line("sample-run-before", before, now - 4 * DAY, now - 3 * DAY),
    ],
    run: {
      ...run,
      trades,
      curve: ledgerTotals(trades).curve,
      parts: [
        {
          ...{ leg: null, hash: bodyHash(rule), series: SERIES },
          strategy: strategyName(bodyHash(rule)),
          contracts: marketName(SERIES, rule),
          totals: run.totals,
          // A sample is never narrowed, so its run has a strategy.
          against: run.against === "no_strategy" ? null : run.against,
        },
      ],
      months: projectedMonths([part], trades, seriesOf, {
        startedTs: run.startedTs,
        ...{ untilTs: now, isOn: true, now },
      }),
      knowsEdges: true,
    },
  }
}
