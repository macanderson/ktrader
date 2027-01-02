/**
 * One chart of each kind, with numbers that are made up. The gallery of the app, the tests
 * and the pictures in the docs use them. None of these trades ever happened.
 */
import type { Chart, ChartPoint } from "@ktrader/capabilities/chart"

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
/** Noon in New York. */
const NOON = Date.UTC(2026, 10, 30, 17)

/** Numbers that look like chance and are the same each time. */
function chance(seed: number): () => number {
  let state = seed
  return () => {
    state = (state * 48_271) % 2_147_483_647
    return state / 2_147_483_647
  }
}
const cents = (value: number): number => Math.round(value * 100) / 100

const MADE_UP = "Made up to show what this chart looks like."

function walk(
  seed: number,
  count: number,
  start: number,
  step: number,
  every: number
): ChartPoint[] {
  const next = chance(seed)
  let value = start
  return Array.from({ length: count }, (_, at) => {
    value += (next() - 0.49) * step
    return { ts: NOON - (count - at) * every, value: cents(value) }
  })
}

const base = { note: null, ts: NOON, sources: [MADE_UP] }

function price(): Chart {
  const points = walk(7, 181, 90_200, 120, 2 * MINUTE)
  const next = chance(11)
  const bars = points.slice(1).map(({ ts, value }, at) => {
    const open = points[at]?.value ?? 0
    const close = value ?? 0
    return {
      ts,
      open,
      close,
      high: cents(Math.max(open, close) + next() * 40),
      low: cents(Math.min(open, close) - next() * 40),
    }
  })
  const average = bars.map(({ ts }, at) => {
    const some = bars.slice(Math.max(0, at - 13), at + 1)
    return {
      ts,
      value:
        at < 13
          ? null
          : cents(some.reduce((sum, { close }) => sum + close, 0) / 14),
    }
  })
  return {
    ...base,
    title: "Bitcoin with its average",
    note: "The price stayed below the strike for most of the morning.",
    panes: [
      {
        unit: "dollars",
        title: "Price",
        levels: [{ value: 90_300, label: "Strike" }],
        series: [
          { label: "Bitcoin", hue: "sign", style: "candles", bars },
          {
            label: "Average, 14 bars",
            hue: "line-1",
            style: "line",
            points: average,
          },
        ],
      },
      {
        unit: "contracts",
        title: "Contracts traded",
        levels: [],
        series: [
          {
            label: "Volume",
            hue: "kalshi",
            style: "columns",
            points: bars.map(({ ts }) => ({
              ts,
              value: Math.round(next() * 900),
            })),
          },
        ],
      },
    ],
  }
}

function odds(): Chart {
  const ours = walk(3, 240, 52, 5, MINUTE).map(({ ts, value }) => ({
    ts,
    value: Math.min(97, Math.max(3, value ?? 0)),
  }))
  const next = chance(5)
  return {
    ...base,
    title: "Odds of Bitcoin up",
    note: "Between 10:12 and 10:40 nothing was recorded.",
    panes: [
      {
        unit: "percent",
        title: "Chance",
        levels: [],
        series: [
          {
            label: "ktrader",
            hue: "main",
            style: "line",
            points: ours.filter((_, at) => at < 132 || at > 160),
          },
          {
            label: "Kalshi",
            hue: "kalshi",
            style: "steps",
            points: ours.map(({ ts, value }) => ({
              ts,
              value: Math.round((value + (next() - 0.5) * 8) * 10) / 10,
            })),
          },
        ],
      },
    ],
  }
}

const DAYS = Array.from({ length: 21 }, (_, at) => {
  const date = new Date(NOON - (20 - at) * DAY)
  return `${date.toLocaleString("en-US", { month: "short", timeZone: "UTC" })} ${date.getUTCDate()}`
})

function byDay(): Chart {
  const next = chance(21)
  const values = DAYS.map((_, at) =>
    at === 6 || at === 7 ? null : cents((next() - 0.42) * 40)
  )
  return {
    ...base,
    title: "Profit by day",
    money: ["paper"],
    panes: [
      {
        unit: "profit",
        title: "Profit after fees",
        across: {
          kind: "names",
          title: "Day, New York",
          names: DAYS,
          ordered: true,
        },
        levels: [],
        series: [
          {
            label: "Profit",
            hue: "sign",
            style: "bars",
            values,
            trades: values.map((value) =>
              value === null ? null : Math.round(12 + next() * 70)
            ),
          },
        ],
      },
    ],
  }
}

const STRATEGIES = [
  "Late favourite, version 3",
  "Ask pulled, buy the side that left",
  "Quiet hour",
  "Above 98, version 2",
  "Fast tape, both sides",
]

function byStrategy(): Chart {
  const values = [48.2, 31.75, 6.1, -4.4, -19.85]
  return {
    ...base,
    title: "Profit by strategy",
    money: ["real"],
    panes: [
      {
        unit: "profit",
        title: "Profit after fees",
        across: { kind: "names", title: "Strategy", names: STRATEGIES },
        levels: [],
        series: [
          {
            label: "Profit",
            hue: "sign",
            style: "bars",
            values,
            trades: [212, 96, 11, 64, 130],
          },
        ],
      },
    ],
  }
}

function stacked(): Chart {
  const next = chance(77)
  const days = DAYS.slice(-12)
  return {
    ...base,
    title: "Profit by day and side",
    money: ["paper"],
    panes: [
      {
        unit: "profit",
        title: "Profit after fees",
        stacked: true,
        across: {
          kind: "names",
          title: "Day, New York",
          names: days,
          ordered: true,
        },
        levels: [],
        series: (["Yes", "No", "Both sides"] as const).map((label, at) => ({
          label,
          hue: (["line-1", "line-2", "line-3"] as const)[at] ?? "main",
          style: "bars" as const,
          values: days.map(() => cents((next() - 0.35) * 18)),
        })),
      },
    ],
  }
}

function againstTests(): Chart {
  return {
    ...base,
    title: "Live against the tests",
    money: ["paper"],
    panes: [
      {
        unit: "edge",
        title: "Profit of a contract",
        across: {
          kind: "names",
          title: "Strategy",
          names: STRATEGIES.slice(0, 4),
        },
        levels: [],
        series: [
          {
            label: "Live",
            hue: "line-1",
            style: "bars",
            values: [2.1, 1.4, 3.9, -0.6],
            trades: [212, 96, 11, 64],
            margins: [1.1, 1.6, 5.2, 1.9],
          },
          {
            label: "In its tests",
            hue: "kalshi",
            style: "bars",
            values: [1.8, 2.2, 2.4, 0.9],
            trades: [2_140, 860, 410, 1_280],
          },
        ],
      },
    ],
  }
}

/** Profit that adds up, trade by trade, and how far below its best it was. */
function addedUp(count: number): Chart {
  const next = chance(99)
  let [sum, best] = [0, 0]
  const made: ChartPoint[] = []
  const below: ChartPoint[] = []
  for (let at = 0; at < count; at++) {
    sum += next() < 0.71 ? next() * 3.1 : -next() * 6.4
    best = Math.max(best, sum)
    const ts = NOON - (count - at) * Math.round((20 * DAY) / count)
    made.push({ ts, value: cents(sum) })
    below.push({ ts, value: cents(sum - best) })
  }
  return {
    ...base,
    title: "Profit that adds up, and its drawdown",
    money: ["paper"],
    panes: [
      {
        unit: "profit",
        title: "Profit after fees, added up",
        levels: [],
        series: [
          {
            label: "Profit",
            hue: "line-1",
            style: "area",
            stepped: true,
            points: made,
          },
        ],
      },
      {
        unit: "profit",
        title: "Below its best",
        levels: [],
        series: [
          {
            label: "Drawdown",
            hue: "line-2",
            style: "area",
            stepped: true,
            points: below,
          },
        ],
      },
    ],
  }
}

function bots(): Chart {
  return {
    ...base,
    title: "Three bots side by side",
    note: "Each on its own. Nothing is added together.",
    money: ["real", "paper"],
    panes: [
      {
        unit: "profit",
        title: "Profit after fees, added up",
        levels: [],
        series: [
          ["Main bot, real money", "line-1", 41],
          ["Paper bot, paper", "line-2", 43],
          ["Trial bot, paper", "line-3", 47],
        ].map(([label, hue, seed]) => ({
          label: String(label),
          hue: hue as "line-1" | "line-2" | "line-3",
          style: "steps" as const,
          points: walk(Number(seed), 160, 0, 6, 3 * 60 * MINUTE),
        })),
      },
    ],
  }
}

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]
const HOURS = Array.from(
  { length: 24 },
  (_, hour) => `${hour % 12 || 12} ${hour < 12 ? "AM" : "PM"}`
)

function heatmap(): Chart {
  const next = chance(123)
  const values = WEEKDAYS.map((_, day) =>
    HOURS.map((_, hour) =>
      day > 4 && hour < 8
        ? null
        : cents((next() - 0.44) * (hour > 8 && hour < 17 ? 30 : 12))
    )
  )
  return {
    ...base,
    title: "Profit by hour and weekday",
    money: ["paper"],
    panes: [
      {
        unit: "profit",
        title: "Profit after fees",
        across: {
          kind: "names",
          title: "Hour, New York",
          names: HOURS,
          ordered: true,
        },
        levels: [],
        series: [
          {
            label: "Profit",
            hue: "sign",
            style: "cells",
            down: "Weekday",
            rows: WEEKDAYS,
            values,
            trades: values.map((row) =>
              row.map((value) =>
                value === null ? null : Math.round(4 + next() * 60)
              )
            ),
          },
        ],
      },
    ],
  }
}

function histogram(): Chart {
  const next = chance(8)
  const bins = Array.from({ length: 22 }, (_, at) => ({
    from: at - 12,
    to: at - 11,
    value: Math.round(
      (at < 12 ? 9 + at * 1.5 : 110 * Math.exp(-(at - 12) / 2.6)) *
        (0.8 + next() * 0.4)
    ),
  }))
  return {
    ...base,
    title: "How much single trades made",
    money: ["paper"],
    panes: [
      {
        unit: "trades",
        title: "How many trades",
        across: { kind: "numbers", title: "Profit of a trade", unit: "profit" },
        levels: [],
        series: [{ label: "Trades", hue: "sign", style: "bins", bins }],
      },
    ],
  }
}

function scatter(): Chart {
  const next = chance(15)
  const dots = (shift: number) =>
    Array.from({ length: 90 }, () => {
      const x = Math.round(8 + next() * 90)
      return {
        x,
        y: cents(next() * 100 < x + shift ? (100 - x) / 12 : -x / 12),
        name: "A made-up trade",
      }
    })
  return {
    ...base,
    title: "Entry price and profit of each trade",
    money: ["paper"],
    panes: [
      {
        unit: "profit",
        title: "Profit after fees",
        across: { kind: "numbers", title: "Entry price", unit: "cents" },
        levels: [],
        series: [
          { label: "Yes", hue: "line-1", style: "dots", dots: dots(4) },
          { label: "No", hue: "line-2", style: "dots", dots: dots(-3) },
        ],
      },
    ],
  }
}

function calibration(): Chart {
  const next = chance(64)
  return {
    ...base,
    title: "Do the odds come true?",
    note: "A dot above the dashed line: it happened more often than the odds said.",
    panes: [
      {
        unit: "percent",
        title: "How often it happened",
        equal: true,
        counted: "contracts",
        across: { kind: "numbers", title: "Odds", unit: "percent" },
        levels: [],
        series: [
          {
            label: "Blended odds",
            hue: "line-1",
            style: "dots",
            dots: Array.from({ length: 10 }, (_, at) => {
              const x = at * 10 + 5
              const y = Math.min(98, Math.max(1, x + (next() - 0.5) * 12))
              const room = 3 + next() * 7
              return {
                x,
                y: Math.round(y * 10) / 10,
                low: Math.max(0, Math.round((y - room) * 10) / 10),
                high: Math.min(100, Math.round((y + room) * 10) / 10),
                trades: Math.round(20 + next() * 400),
                name: `Odds from ${at * 10}% to ${at * 10 + 10}%`,
              }
            }),
          },
        ],
      },
    ],
  }
}

function given(): Chart {
  return {
    ...base,
    title: "Three ideas in numbers of my own",
    given: true,
    panes: [
      {
        unit: "percent",
        title: "Growth a day",
        across: {
          kind: "names",
          title: "Idea",
          names: ["One", "Two", "Three"],
        },
        levels: [],
        series: [
          {
            label: "Growth",
            hue: "line-1",
            style: "bars",
            values: [1.2, 0.4, 2.1],
          },
        ],
      },
    ],
  }
}

const empty = (): Chart => ({
  ...base,
  title: "A bot without trades",
  panes: [
    {
      unit: "profit",
      levels: [],
      series: [{ label: "Profit", hue: "line-1", style: "area", points: [] }],
    },
  ],
})

export const SAMPLES: Readonly<Record<string, Chart>> = {
  price: price(),
  odds: odds(),
  "profit-by-day": byDay(),
  "profit-by-strategy": byStrategy(),
  stacked: stacked(),
  "against-tests": againstTests(),
  "cumulative-and-drawdown": addedUp(900),
  bots: bots(),
  heatmap: heatmap(),
  histogram: histogram(),
  scatter: scatter(),
  calibration: calibration(),
  given: given(),
  empty: empty(),
}

/** Far more points than any screen has room for. */
export const manyPoints = (count: number): Chart => addedUp(count)
