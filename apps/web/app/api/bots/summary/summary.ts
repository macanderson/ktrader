/**
 * All bots in a few numbers: how each one is, what it made today, in 7 days and in all, and
 * what its open trades stand at. For the widgets of `apps/widget`, and for agents as
 * `bots_summary`. Only reads.
 *
 * Counted from the fills in the database, as on every page. A side also has what bots made
 * that were put away since, so its numbers can be more than those of `bots` together.
 */
import { botsPositions } from "@ktrader/core/bot"
import { OLD_BOTS } from "@ktrader/core/bots/list"
import { botOfRun } from "@ktrader/core/bots/run-id"
import type { Quote } from "@ktrader/core/market"
import type { Position, RunMode } from "@ktrader/core/orders"
import { type OpenProfit, openProfit } from "@ktrader/core/records/open-profit"
import { returnsOf } from "@ktrader/core/records/returns"
import { liveDays } from "@ktrader/core/strategy/compare"
import type { LegTally } from "@ktrader/core/strategy/run-legs"
import type { Micros } from "@ktrader/core/units"
import { can, listLegTallies, notedPayouts, readBotList } from "@ktrader/db"
import type { KalshiRest } from "@ktrader/kalshi/rest"

import { logError } from "../../../../server/log"
import { type BotSide, MODES_OF } from "../../../bot/side"
import { botWord } from "../../../bots/words"
import type { Answer, BotTools } from "../../bot/service"
import { readOne } from "../list"
import { DATABASE_DOWN, NO_DATABASE, NOT_ALLOWED } from "../runs"

/** After fees, by the days of New York. A trade counts once it has a result. */
export interface Made {
  today: Micros
  /** Today and the six days before. */
  week: Micros
  all: Micros
}

export interface BotSummary {
  /** Its id on the list. */
  id: string
  name: string
  side: BotSide
  /** "Running", "Off", "Stopped itself". */
  word: string
  isTrading: boolean
  /** Something is wrong that the owner should look at. */
  trouble: boolean
  /** Null while the database does not answer. */
  made: Made | null
  open: OpenProfit
}

export interface SideSummary {
  bots: number
  /** How many of them trade right now. */
  trading: number
  made: Made | null
  open: OpenProfit
}

export interface BotsSummary {
  now: number
  sides: Record<BotSide, SideSummary>
  /** Real money first, in the order of the list. None that was put away. */
  bots: BotSummary[]
  /** What could not be read, a sentence each. */
  problems: string[]
}

/** Kalshi takes no more in one question. */
const MOST_TICKERS = 100
const NO_PRICES =
  "Kalshi did not send the prices of the open trades. Try again in a moment."
const LIST_DOWN =
  "The list of your bots cannot be read right now, so only the first two are here."
const SIDES: readonly BotSide[] = ["real", "paper"]

type Rest = Pick<KalshiRest, "markets">

/** The fills of each bot by its id, or why there are none. */
async function talliesByBot({
  openDb,
  viewer,
  store,
}: BotTools): Promise<Record<BotSide, Map<string, LegTally[]>> | string> {
  try {
    const db = await openDb()
    if (!db) return NO_DATABASE
    const noted = await notedPayouts(store).catch((error: unknown) => {
      logError("reading what markets paid", error)
      return undefined
    })
    const read = async (mode: RunMode, into: Map<string, LegTally[]>) => {
      for (const one of await listLegTallies(db, viewer, mode, { noted })) {
        const bot = botOfRun({ id: one.runId, mode })
        const group = into.get(bot)
        if (group) group.push(one)
        else into.set(bot, [one])
      }
    }
    const found = {
      real: new Map<string, LegTally[]>(),
      paper: new Map<string, LegTally[]>(),
    }
    await Promise.all(
      SIDES.flatMap((side) =>
        MODES_OF[side].map((mode) => read(mode, found[side]))
      )
    )
    return found
  } catch (error) {
    logError("reading what the bots made", error)
    return DATABASE_DOWN
  }
}

/** The prices of these markets that still trade. Null when Kalshi did not answer. */
async function pricesOf(
  rest: Rest,
  tickers: readonly string[],
  now: number
): Promise<Map<string, Quote> | null> {
  const pages = Array.from(
    { length: Math.ceil(tickers.length / MOST_TICKERS) },
    (_, at) => tickers.slice(at * MOST_TICKERS, (at + 1) * MOST_TICKERS)
  )
  try {
    const rows = await Promise.all(
      pages.map((page) => rest.markets({ tickers: page }))
    )
    return new Map(
      rows
        .flat()
        .filter(({ spec }) => spec.closeTs > now)
        .map(({ quote }) => [quote.ticker, quote])
    )
  } catch (error) {
    logError("reading the prices of open trades", error)
    return null
  }
}

const madeOf = (groups: Iterable<readonly LegTally[]>, now: number): Made => {
  // Each bot by itself: two that bought in one market made two trades.
  const days = [...groups].flatMap((tallies) => liveDays(tallies))
  const { today, week, all } = returnsOf(days, now)
  return { today: today.pnl, week: week.pnl, all: all.pnl }
}

const together = (parts: readonly OpenProfit[]): OpenProfit => {
  const known = parts.filter(({ trades }) => trades > 0)
  const priced = known.flatMap(({ pnl }) => (pnl === null ? [] : [pnl]))
  return {
    trades: known.reduce((sum, { trades }) => sum + trades, 0),
    unpriced: known.reduce((sum, { unpriced }) => sum + unpriced, 0),
    pnl:
      known.length > 0 && priced.length === 0
        ? null
        : priced.reduce((sum, one) => sum + one, 0),
  }
}

/** `tools` may be those of any bot: this is about all of them. */
export async function readBotsSummary(
  tools: BotTools,
  rest: Rest
): Promise<Answer<BotsSummary>> {
  const { store, viewer } = tools
  if (!can(viewer, "practice_bot")) return NOT_ALLOWED
  const now = tools.now()
  const [list, tallies] = await Promise.all([
    readBotList(store, viewer).then(
      (saved) => saved?.bots ?? OLD_BOTS,
      (error: unknown) => {
        logError("reading the list of bots", error)
        return null
      }
    ),
    talliesByBot(tools),
  ])
  const byBot = typeof tallies === "string" ? null : tallies
  const listed = (list ?? OLD_BOTS).filter(
    ({ archivedTs }) => archivedTs === null
  )
  const read = await Promise.all(
    listed.map(async (bot) => {
      const reading = await readOne(tools, bot)
      const own = byBot?.[bot.side].get(bot.id) ?? []
      // A bot that fell silent still says that it holds what has a result by now.
      const over = new Set(
        own.flatMap(({ ticker, result }) => (result === null ? [] : [ticker]))
      )
      const held: Position[] = botsPositions(reading.status).filter(
        ({ ticker, qty }) => qty !== 0 && !over.has(ticker)
      )
      return { bot, reading, own, held }
    })
  )
  const tickers = [
    ...new Set(read.flatMap(({ held }) => held.map(({ ticker }) => ticker))),
  ]
  const prices = await pricesOf(rest, tickers, now)
  const bots = read
    .map(({ bot, reading, own, held }): BotSummary => {
      const { word, dot, trouble } = botWord(reading, now)
      return {
        ...{ id: bot.id, name: bot.name, side: bot.side, word, trouble },
        isTrading: dot === "live",
        made: byBot && madeOf([own], now),
        open: openProfit(held, (ticker) => prices?.get(ticker) ?? null),
      }
    })
    .sort((a, b) => SIDES.indexOf(a.side) - SIDES.indexOf(b.side))
  const sideOf = (side: BotSide): SideSummary => {
    const own = bots.filter((bot) => bot.side === side)
    return {
      bots: own.length,
      trading: own.filter(({ isTrading }) => isTrading).length,
      made: byBot && madeOf(byBot[side].values(), now),
      open: together(own.map(({ open }) => open)),
    }
  }
  return {
    ok: true,
    value: {
      now,
      sides: { real: sideOf("real"), paper: sideOf("paper") },
      bots,
      problems: [
        ...(list === null ? [LIST_DOWN] : []),
        ...(typeof tallies === "string" ? [tallies] : []),
        ...(prices === null ? [NO_PRICES] : []),
      ],
    },
  }
}
