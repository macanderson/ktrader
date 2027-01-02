/** Charts that hold what happened against what was expected: live results beside the tests, and odds beside outcomes. */
import type {
  ChartDot,
  ChartPane,
  ChartPoint,
  Hue,
} from "@ktrader/capabilities/chart"
import type { Shown } from "@ktrader/capabilities/chart-figures"
import { paidAgainstWon } from "@ktrader/core/charts/trades"
import type { OddsSource } from "@ktrader/core/journal"
import { curveOf } from "@ktrader/core/strategy/track"
import { newYorkDayStart } from "@ktrader/core/time"
import { botIdOf } from "@ktrader/db"
import { sideOf } from "../../app/bot/side"
import { loadScores } from "@ktrader/live/jobs/readers"
import { sealedNote } from "@ktrader/live/jobs/seal"

import { readRunLedger } from "../../app/api/bots/runs"
import type { BotTools } from "../../app/api/bot/service"
import { readTracks } from "../../app/strategies/tracks"

import { Missing } from "./chart-missing"
import { readBotTrades, valueOf } from "./figure-trades"
import { inCents, inDollars, inPercent } from "./plain"
import type { Tools } from "./tools"

/** Strategies in one chart. With more, their names cannot be read on a phone. */
const MOST_STRATEGIES = 12

/** A strategy on its contracts: what one contract made live, and in its test. */
interface Beside {
  name: string
  trades: number
  live: number | null
  liveMargin?: number | null
  test: number | null
  testTrades?: number | null
  testMargin?: number | null
}

const DAY = 86_400_000
/** The last moment of a day in New York: noon a day later, back to where that day began. */
const endOf = (day: string): number =>
  newYorkDayStart(Date.parse(`${day}T17:00:00Z`) + DAY) - 1

/** The two bots from before the list have a record of each day, with what the test had shown by then. */
const hasRecord = ({ viewer }: BotTools): boolean =>
  botIdOf(viewer) === sideOf(viewer)

async function tracksOf(bot: BotTools) {
  const { tracks, problem } = await readTracks(bot)
  if (tracks === null) throw new Missing(problem ?? "")
  return tracks.filter(({ side }) => side === sideOf(bot.viewer))
}

async function besideTests(bot: BotTools): Promise<Beside[]> {
  if (hasRecord(bot))
    return (await tracksOf(bot)).map(({ title, facts, live, test }) => ({
      name: `${title}, ${facts.asset.name}, ${facts.kind.name}`,
      trades: live.trades,
      live: inCents(live.net),
      liveMargin: live.days < 2 ? null : inCents(live.margin),
      test: test && inCents(test.net),
      testTrades: test?.trades ?? null,
      testMargin: test && inCents(test.margin),
    }))
  const { run } = valueOf(await readRunLedger(bot, null))
  return (run?.parts ?? []).map(({ strategy, contracts, totals, against }) => ({
    name: `${strategy}, ${contracts}`,
    trades: totals.stats.settled,
    live: against && inCents(against.madeEdge),
    test: against && inCents(against.testedEdge),
  }))
}

export async function againstTests(
  bot: BotTools,
  view: Shown<"against_tests">["view"],
  sources: Set<string>
): Promise<ChartPane[]> {
  if (view === "over_time") {
    if (!hasRecord(bot))
      throw new Missing(
        "Only real and paper have this over time. Ask for each_strategy.",
        true
      )
    const curve = curveOf(await tracksOf(bot))
    sources.add(
      "The record of each day that a strategy with a test traded, held against what its test had shown before that day, for the same contracts."
    )
    const line = (key: "made" | "promised"): ChartPoint[] =>
      curve.map((point) => ({
        ts: endOf(point.day),
        value: inDollars(point[key]),
      }))
    return [
      {
        unit: "profit",
        title: "Profit after fees, added up",
        levels: [],
        series: [
          {
            label: "Live",
            hue: "line-1",
            style: "steps",
            points: line("made"),
          },
          {
            label: "Promised by the tests",
            hue: "kalshi",
            style: "steps",
            points: line("promised"),
          },
        ],
      },
    ]
  }
  const all = (await besideTests(bot)).filter(({ trades }) => trades > 0)
  const shown = all
    .toSorted((a, b) => b.trades - a.trades)
    .slice(0, MOST_STRATEGIES)
  sources.add(
    hasRecord(bot)
      ? "Live: every day in the record of this bot. Tests: what they had shown before the newest of these days."
      : "Live: the newest run of this bot. Tests: what they had shown before it began, for the same contracts."
  )
  if (shown.some(({ test }) => test === null))
    sources.add("Where the second bar is missing, no test came before.")
  if (shown.length < all.length)
    sources.add(
      `The ${shown.length} with the most trades, of ${all.length} strategies.`
    )
  const values = <T>(read: (one: Beside) => T): T[] => shown.map(read)
  return [
    {
      unit: "edge",
      title: "Profit of a contract after fees",
      across: {
        kind: "names",
        title: "Strategy",
        names: values(({ name }) => name),
      },
      levels: [],
      series: [
        {
          label: "Live",
          hue: "line-1",
          style: "bars",
          values: values(({ live }) => live),
          trades: values(({ trades }) => trades),
          margins: values(({ liveMargin }) => liveMargin ?? null),
        },
        {
          label: "In its tests",
          hue: "kalshi",
          style: "bars",
          values: values(({ test }) => test),
          trades: values(({ testTrades }) => testTrades ?? null),
          margins: values(({ testMargin }) => testMargin ?? null),
        },
      ],
    },
  ]
}

const ODDS: Record<
  Exclude<Shown<"calibration">["odds"], "prices_paid">,
  { label: string; source: OddsSource; hue: Hue }
> = {
  ktrader: { label: "ktrader's odds", source: "model", hue: "main" },
  kalshi: { label: "Kalshi's odds", source: "kalshi", hue: "kalshi" },
  blended: { label: "Blended odds", source: "blended", hue: "line-1" },
}
const SCORED_DAYS = 30

const pane = (
  label: string,
  hue: Hue,
  counted: string,
  titles: { along: string; up: string },
  dots: ChartDot[]
): ChartPane => ({
  ...{ unit: "percent", title: titles.up, equal: true, counted },
  across: { kind: "numbers", title: titles.along, unit: "percent" },
  levels: [],
  series: [{ label, hue, style: "dots", dots }],
})

export async function calibration(
  tools: Tools,
  { odds, bot }: Shown<"calibration">,
  sources: Set<string>
): Promise<{ panes: ChartPane[]; money?: ("real" | "paper")[] }> {
  if (odds === "prices_paid") {
    if (bot === undefined)
      throw new Missing("prices_paid needs bot: an id of bots_list.", true)
    const [read] = await readBotTrades(tools, { bots: [bot] }, [], sources)
    if (!read) return { panes: [] }
    sources.add(
      "The price of a contract is its odds. Trades with contracts of both sides are left out. The thin lines hold the true share in 95 of 100 cases."
    )
    return {
      money: [read.money],
      panes: [
        pane(
          "Trades",
          "line-1",
          "trades",
          { along: "Price paid, as odds", up: "How often that side won" },
          paidAgainstWon(read.trades).map(
            ({ from, to, paid, won, low, high, trades }) => ({
              ...{ x: paid, y: won, low, high, trades },
              name: `Paid ${from}¢ to ${to}¢`,
            })
          )
        ),
      ],
    }
  }
  const { label, source, hue } = ODDS[odds]
  const db = await tools.openDb()
  if (!db) throw new Missing("No database is connected, so no odds were kept.")
  const { bins } = await loadScores(db, tools.store, tools.now(), "agent", {
    days: SCORED_DAYS,
    odds: source,
  })
  sources.add(
    `The journal of the last ${SCORED_DAYS} days: one prediction of each contract with a result, minutes before it closed. The thin lines hold the true share in 95 of 100 cases.`
  )
  const { sealed } = sealedNote()
  if (sealed !== undefined) sources.add(sealed)
  if (bins.length === 0)
    throw new Missing(
      [
        `No odds of the last ${SCORED_DAYS} days have a result that can be counted.`,
        sealed,
      ]
        .filter(Boolean)
        .join(" ")
    )
  return {
    panes: [
      pane(
        label,
        hue,
        "contracts",
        { along: "Odds of yes", up: "How often it was yes" },
        bins.map(({ from, to, n, predicted, actual, low, high }) => ({
          ...{ x: inPercent(predicted), y: inPercent(actual), trades: n },
          ...{ low: inPercent(low), high: inPercent(high) },
          name: `Odds from ${inPercent(from)}% to ${inPercent(to)}%`,
        }))
      ),
    ],
  }
}
