/**
 * Fills in the charts of `chart-figures.ts`: what a bot's trades made, put together in one way
 * or another. The math is in `@ktrader/core/charts/trades`, and what holds results against
 * tests and odds is in `figure-tests.ts`.
 */
import type {
  Chart,
  ChartPane,
  ChartPoint,
  ChartSeries,
  Hue,
  Unit,
} from "@ktrader/capabilities/chart"
import type {
  FigureAsked,
  GroupedBy,
  Measure,
  OfTrade,
  Shown,
} from "@ktrader/capabilities/chart-figures"
import {
  addedUp,
  addsUp,
  averageMargin,
  binsOf,
  crossed,
  groupsOf,
  measured,
  countOf,
  numberOf,
  outlined,
} from "@ktrader/core/charts/trades"
import { newYorkDayStart } from "@ktrader/core/time"
import { sideOf } from "../../app/bot/side"

import { Missing } from "./chart-missing"
import { againstTests, calibration } from "./figure-tests"
import { givenNumbers } from "./figure-given"
import { type BotTrades, readBotTrades, valueOf } from "./figure-trades"
import type { Tools } from "./tools"

const DAY = 86_400_000
/** Days that fit next to each other. A longer time goes by the week. */
const MOST_DAYS = 120
const MOST_NAMES = 14
/** As many as there are colours that can be told apart. */
const MOST_PARTS = 5
/** More points than a screen has pixels say nothing more. */
const MOST_POINTS = 1_200
const MOST_DOTS = 1_000
const BINS = 24

const LINES: readonly Hue[] = ["line-1", "line-2", "line-3", "line-4", "main"]
const lineAt = (at: number): Hue => LINES[at] ?? "main"

const AXIS: Record<GroupedBy, string> = {
  day: "Day, New York",
  week: "Week from, New York",
  weekday: "Weekday, New York",
  hour: "Hour, New York",
  strategy: "Strategy",
  contract_type: "Contract type",
  asset: "Asset",
  side: "Side",
  entry_price: "Price paid",
  bot: "Bot",
}
const ORDERED: readonly GroupedBy[] = [
  "day",
  "week",
  "weekday",
  "hour",
  "entry_price",
]
const MEASURED: Record<Measure, { unit: Unit; title: string }> = {
  profit: { unit: "profit", title: "Profit after fees" },
  average_profit: { unit: "profit", title: "Profit of a trade after fees" },
  return: { unit: "percent", title: "Return on what was paid" },
  win_rate: { unit: "percent", title: "Trades that made money" },
  trades: { unit: "trades", title: "Trades" },
  contracts: { unit: "contracts", title: "Contracts" },
  paid: { unit: "dollars", title: "Paid" },
  fees: { unit: "dollars", title: "Fees" },
}
/** Above zero is good and below is bad. */
const isSigned = (measure: Measure): boolean =>
  ["profit", "average_profit", "return"].includes(measure)

const OF_TRADE: Record<OfTrade, { unit: Unit; title: string }> = {
  profit: { unit: "profit", title: "Profit of a trade after fees" },
  return: { unit: "percent", title: "Return of a trade" },
  entry_price: { unit: "cents", title: "Price paid" },
  paid: { unit: "dollars", title: "Paid for a trade" },
  contracts: { unit: "contracts", title: "Contracts of a trade" },
  hour: { unit: "hour", title: "Hour, New York" },
}

type Drawn = Pick<Chart, "panes" | "money" | "given">

const moneyOf = (bots: readonly BotTrades[]): Chart["money"] => [
  ...new Set(bots.map(({ money }) => money)),
]

const axisOf = (by: GroupedBy, names: string[]): ChartPane["across"] => ({
  ...{ kind: "names", title: AXIS[by], names },
  ...(ORDERED.includes(by) && { ordered: true }),
})

/** Days over a long time would be thinner than a pixel. */
function groupFor(
  by: GroupedBy,
  bots: readonly BotTrades[],
  sources: Set<string>
): GroupedBy {
  if (by !== "day") return by
  const times = bots.flatMap(({ trades }) => [
    ...trades.slice(0, 1).map(({ ts }) => ts),
    ...trades.slice(-1).map(({ ts }) => ts),
  ])
  if (Math.max(...times) - Math.min(...times) <= MOST_DAYS * DAY) return by
  sources.add(`By the week, because it is more than ${MOST_DAYS} days.`)
  return "week"
}

const different = (one: GroupedBy, other: GroupedBy | undefined) => {
  if (one === other)
    throw new Missing(`Both ways are ${one}. Choose two that differ.`, true)
}

async function tradesBy(
  tools: Tools,
  asked: Shown<"trades">,
  sources: Set<string>
): Promise<Drawn> {
  const { split, measure } = asked
  different(asked.by, split)
  const bots = await readBotTrades(tools, asked, [asked.by, split], sources)
  if (split !== undefined && bots.length > 1)
    throw new Missing(
      "split divides the bars of one bot. Name one bot, or leave split out.",
      true
    )
  const by = groupFor(asked.by, bots, sources)
  const trades = bots.flatMap((bot) => bot.trades)
  // The bars of several bots stand side by side, each bot in its own colour.
  const parts = split ?? (bots.length > 1 && by !== "bot" ? "bot" : undefined)
  const pane = { ...MEASURED[measure], levels: [] }
  if (parts === undefined) {
    const groups = groupsOf(trades, by, MOST_NAMES)
    return {
      money: moneyOf(bots),
      panes: [
        {
          ...pane,
          across: axisOf(
            by,
            groups.map(({ name }) => name)
          ),
          series: [
            {
              label: pane.title,
              hue: isSigned(measure) ? "sign" : "line-1",
              style: "bars",
              values: groups.map((group) => measured(group.trades, measure)),
              trades: groups.map((group) =>
                group.trades.length === 0 ? null : countOf(group.trades)
              ),
              ...(measure === "average_profit" && {
                margins: groups.map((group) => averageMargin(group.trades)),
              }),
            },
          ],
        },
      ],
    }
  }
  const table = crossed(trades, {
    ...{ by, split: parts, measure },
    ...{ most: MOST_NAMES, mostParts: MOST_PARTS },
  })
  // A bot keeps its place and colour, however much it made.
  const order = bots.map(({ name }) => name)
  const found =
    parts === "bot"
      ? table.parts.toSorted(
          (a, b) => order.indexOf(a.name) - order.indexOf(b.name)
        )
      : table.parts
  return {
    money: moneyOf(bots),
    panes: [
      {
        ...pane,
        across: axisOf(by, table.names),
        ...(split !== undefined && addsUp(measure) && { stacked: true }),
        series: found.map((part, at) => ({
          label: part.name,
          hue: lineAt(parts === "bot" ? order.indexOf(part.name) : at),
          style: "bars",
          values: part.values,
          trades: part.trades,
        })),
      },
    ],
  }
}

async function overTime(
  tools: Tools,
  asked: Shown<"cumulative_profit" | "drawdown">,
  sources: Set<string>
): Promise<Drawn> {
  const bots = await readBotTrades(tools, asked, [], sources)
  const isAlone = bots.length === 1
  const grown = bots.map(({ name, trades }) => {
    const points = addedUp(trades)
    const [first] = points
    const start = first && newYorkDayStart(first.ts)
    return {
      name,
      // It begins with nothing made, on the day of the first trade.
      points:
        start === undefined || start === first?.ts
          ? points
          : [{ ts: start, made: 0, below: 0, trades: 0 }, ...points],
    }
  })
  if (grown.some(({ points }) => points.length > MOST_POINTS))
    sources.add(
      `A line has at most about ${MOST_POINTS.toLocaleString("en-US")} points. Every high and low is among them.`
    )
  const line = (key: "made" | "below", label: string, hue: Hue) =>
    grown.map(({ name, points }, at): ChartSeries => {
      const shown = outlined(points, MOST_POINTS, (point) => point[key]).map(
        (point): ChartPoint => ({
          ts: point.ts,
          value: point[key],
          trades: point.trades,
        })
      )
      return isAlone
        ? { label, hue, style: "area", stepped: true, points: shown }
        : { label: name, hue: lineAt(at), style: "steps", points: shown }
    })
  const made: ChartPane = {
    ...{ unit: "profit", title: "Profit after fees, added up", levels: [] },
    series: line("made", "Profit", "line-1"),
  }
  const below: ChartPane = {
    ...{ unit: "profit", title: "Below its best", levels: [] },
    series: line("below", "Drawdown", "line-2"),
  }
  return {
    money: moneyOf(bots),
    panes:
      asked.show === "drawdown"
        ? [below]
        : asked.drawdown
          ? [made, below]
          : [made],
  }
}

async function heatmap(
  tools: Tools,
  asked: Shown<"heatmap">,
  sources: Set<string>
): Promise<Drawn> {
  const { down, measure } = asked
  different(asked.across, down)
  const bots = await readBotTrades(tools, asked, [asked.across, down], sources)
  const across = groupFor(asked.across, bots, sources)
  const trades = bots.flatMap((bot) => bot.trades)
  const { names, parts } = crossed(trades, {
    ...{ by: across, split: groupFor(down, bots, sources), measure },
    ...{ most: MOST_NAMES, mostParts: MOST_NAMES },
  })
  return {
    money: moneyOf(bots),
    panes: [
      {
        ...MEASURED[measure],
        levels: [],
        across: axisOf(across, names),
        series: [
          {
            label: MEASURED[measure].title,
            hue: isSigned(measure) ? "sign" : "line-1",
            style: "cells",
            down: AXIS[down],
            rows: parts.map(({ name }) => name),
            values: parts.map(({ values }) => values),
            trades: parts.map((part) => part.trades),
          },
        ],
      },
    ],
  }
}

async function histogram(
  tools: Tools,
  asked: Shown<"histogram">,
  sources: Set<string>
): Promise<Drawn> {
  const { of } = asked
  const bots = await readBotTrades(tools, asked, [], sources)
  const values = bots.flatMap(({ trades }) =>
    trades.flatMap((trade) => numberOf(trade, of) ?? [])
  )
  return {
    money: moneyOf(bots),
    panes: [
      {
        ...{ unit: "trades", title: "How many trades", levels: [] },
        across: { kind: "numbers", ...OF_TRADE[of] },
        series: [
          {
            label: "Trades",
            hue: of === "profit" || of === "return" ? "sign" : "line-1",
            style: "bins",
            bins: binsOf(values, BINS),
          },
        ],
      },
    ],
  }
}

async function scatter(
  tools: Tools,
  asked: Shown<"scatter">,
  sources: Set<string>
): Promise<Drawn> {
  const { x, y, split } = asked
  if (x === y) throw new Missing("x and y are the same. Choose two.", true)
  const bots = await readBotTrades(tools, asked, [split], sources)
  const all = bots.flatMap(({ trades }) =>
    trades.filter(({ count }) => count === 1)
  )
  const shown = all.slice(-MOST_DOTS)
  if (shown.length < all.length)
    sources.add(
      `The newest ${MOST_DOTS.toLocaleString("en-US")} of ${all.length.toLocaleString("en-US")} trades.`
    )
  return {
    money: moneyOf(bots),
    panes: [
      {
        ...OF_TRADE[y],
        levels: [],
        across: { kind: "numbers", ...OF_TRADE[x] },
        series: groupsOf(shown, split, MOST_PARTS)
          .filter(({ trades }) => trades.length > 0)
          .map(({ name, trades }, at) => ({
            label: name,
            hue: lineAt(at),
            style: "dots",
            dots: trades.flatMap((trade) => {
              const [along, up] = [numberOf(trade, x), numberOf(trade, y)]
              return along === null || up === null
                ? []
                : [{ x: along, y: up, name: trade.ticker }]
            }),
          })),
      },
    ],
  }
}

/** The panes of a figure. Throws `Missing` when there is nothing to draw. */
export async function drawFigure(
  asked: FigureAsked,
  tools: Tools,
  sources: Set<string>
): Promise<Drawn> {
  switch (asked.show) {
    case "trades":
      return tradesBy(tools, asked, sources)
    case "cumulative_profit":
    case "drawdown":
      return overTime(tools, asked, sources)
    case "heatmap":
      return heatmap(tools, asked, sources)
    case "histogram":
      return histogram(tools, asked, sources)
    case "scatter":
      return scatter(tools, asked, sources)
    case "calibration":
      return calibration(tools, asked, sources)
    case "against_tests": {
      const bot = valueOf(await tools.listedBot(asked.bot), true)
      return {
        money: [sideOf(bot.viewer)],
        panes: await againstTests(bot, asked.view, sources),
      }
    }
    case "numbers":
      return givenNumbers(asked, sources)
  }
}
