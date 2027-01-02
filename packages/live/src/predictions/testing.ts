/** Made-up weeks of a bot that writes its predictions down. Nothing in here was learned from a real one. */
import type { SignalLine } from "@ktrader/core"
import type { ListedBot } from "@ktrader/core/bots/list"
import { createRandom } from "@ktrader/core/testing/random"
import { impliedOdds } from "@ktrader/core/market"
import {
  hashOf,
  type OddsInputs,
  type PredictionRow,
  rebuiltOdds,
} from "@ktrader/core/records/prediction-row"
import { ENGINE_VERSION } from "@ktrader/core/pricing/engine-version"
import type { DocumentStore, RunTurn } from "@ktrader/db"
import {
  ownerOfBot,
  predictionFileOf,
  turnHourOf,
  updateDocument,
} from "@ktrader/db"
import { mergeTurns } from "@ktrader/db/bot-turns"
import { formatEvent, formatMarket } from "@ktrader/kalshi/tickers"

import { OWNER } from "../testing/bot-log"

export const DAY = 86_400_000
const HOUR = DAY / 24
const MINUTE = 60_000
/** A Monday, and a day on which Bitcoin's 15-minute contracts are sealed. */
export const FIRST = Date.UTC(2026, 11, 14)

const inputs = (average: number, bid: number, ask: number): OddsInputs => ({
  ...{ is_updown: 0, floor_strike: 3_000, cap_strike: null },
  ...{ tie_pays_yes: 0, settled_decimals: 2, has_window_tails: 0 },
  ...{ average_mean: average, average_sd: 8, own_odds_share: 0.6 },
  ...{ kalshi_bid: bid, kalshi_ask: ask },
  ...{ package_odds: null, package_blended: null },
})

/** One row about the level of 3,000 dollars that closes at `closeTs`, made `leftMs` before. */
export function madeRow(
  closeTs: number,
  over: Partial<PredictionRow> & {
    leftMs?: number
    average?: number
    bid?: number
  } = {}
): PredictionRow {
  const {
    series = "KXETHD",
    leftMs = 3 * MINUTE,
    average = 3_004,
    bid = 5_500,
    ...rest
  } = over
  const ticker = formatMarket({
    ...{ series, closeTs, strike: { kind: "above", floor: 3_000 } },
  })
  const madeAt = closeTs - leftMs
  const made = inputs(average, bid, bid + 100)
  const model = { modelId: "engine", modelVersion: ENGINE_VERSION }
  const odds = rebuiltOdds({ inputs: made, ...model, raw: 0.5 })
  return {
    ...{ kind: "prediction", runId: "run-1", leg: null, ticker, series },
    id: `run-1//${ticker}/${madeAt}/turn`,
    event: formatEvent(series, closeTs),
    ...{ openTs: closeTs - HOUR, closeTs, madeAt },
    ...{ use: "turn", outcome: "bought", decisionOf: [], goesBy: "blended" },
    turn: Math.floor(madeAt / MINUTE) * MINUTE,
    ...{ ...model, role: "champion", inputs: made, inputsHash: hashOf(made) },
    ages: {
      ...{ average_mean: 700, average_sd: 20_000, own_odds_share: HOUR },
      ...{ kalshi_bid: 300, kalshi_ask: 300 },
    },
    kalshi: {
      ...{ bid, ask: bid + 100 },
      implied: impliedOdds({ bid, ask: bid + 100 }),
    },
    ...{ raw: odds?.raw ?? null, blended: odds?.blended ?? null },
    ...{ low: null, high: null, shareError: 0.1, liveliness: 1 },
    ...{ state: "ok", why: null },
    ...rest,
  }
}

const turnOf = ({
  runId,
  leg,
  ticker,
  turn,
  outcome,
}: PredictionRow): RunTurn => ({
  ...{ runId, leg, ticker, outcome: outcome ?? "fair" },
  turn: turn ?? 0,
})

export type Paper = Pick<ListedBot, "id" | "side">

/** Saves rows as the bot does, each hour in a file, `savedMs` after the last of it was made, and a turn for each of them. */
export async function saveRows(
  store: DocumentStore,
  bot: Paper,
  rows: readonly PredictionRow[],
  savedMs = 1_000
): Promise<void> {
  const owner = ownerOfBot(OWNER, bot)
  const byHour = new Map<number, PredictionRow[]>()
  for (const row of rows) {
    const hour = Math.floor(row.madeAt / HOUR)
    byHour.set(hour, [...(byHour.get(hour) ?? []), row])
  }
  for (const [hour, some] of byHour) {
    const last = Math.max(...some.map(({ madeAt }) => madeAt))
    const text = some.map((row) => `${JSON.stringify(row)}\n`).join("")
    await store.write(predictionFileOf(owner, last + savedMs), text)
    await updateDocument(store, turnHourOf(owner, hour * HOUR), (saved) =>
      mergeTurns(saved ?? { runs: {} }, some.map(turnOf))
    )
  }
}

/** `count` orders on each of these days, each sent about `middleMs` after the bot heard the index. */
export function timedOrders(
  days: readonly number[],
  middleMs: number,
  { count = 40, seed = 3 } = {}
): SignalLine[] {
  const random = createRandom(seed)
  return days.flatMap((day) =>
    Array.from({ length: count }, (_, n): SignalLine => {
      const heard = day + HOUR + n * 10 * MINUTE
      const sentTs =
        heard + Math.round(middleMs * (0.9 + 0.2 * random.uniform()))
      return {
        ...{
          kind: "order",
          ts: sentTs + 50,
          signal: 1,
          clientId: `run-1-${n}`,
        },
        ...{ status: "filled", filledQty: 100, error: null },
        times: {
          ...{ indexTs: heard - 500, indexHeardTs: heard },
          ...{ sentTs, answeredTs: sentTs + 40 },
        },
      }
    })
  )
}
