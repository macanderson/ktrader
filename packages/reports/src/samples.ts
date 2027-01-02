/**
 * Reports with numbers that are made up, short and long. The tests, the sample library of the
 * app and the files in `docs/reports/` use them. None of these trades ever happened.
 */
import type { Artifact, ArtifactBlock } from "@ktrader/capabilities/artifact"
import { SAMPLES as CHARTS } from "@ktrader/charts/samples"
import { fullDate } from "@ktrader/ui/lib/format"

const DAY = 24 * 60 * 60_000
/** Noon in New York on 1 December 2026. */
const FIRST = Date.UTC(2026, 11, 1, 17)
export const SAMPLE_MADE = Date.UTC(2026, 11, 31, 20, 15)

const MADE_UP = {
  source: "made-up numbers that show what a report looks like",
  readTs: SAMPLE_MADE - 60_000,
}

type Unnamed<T> = T extends unknown ? Omit<T, "id"> : never
const named = (blocks: readonly Unnamed<ArtifactBlock>[]): ArtifactBlock[] =>
  blocks.map((block, at) => ({ id: `b${at + 1}`, ...block }))

const signed = (value: number): string =>
  `${value < 0 ? "−" : "+"}$${Math.abs(value).toFixed(2)}`

/** Days of a bot that never was. The numbers only have to look like some. */
const days = Array.from({ length: 30 }, (_, at) => {
  const profit = Math.round(Math.sin(at * 2.3) * 420 + 95) / 100
  const trades = 9 + ((at * 7) % 11)
  const won = Math.round(trades * (0.55 + Math.sin(at * 2.3) * 0.2))
  return { ts: FIRST + at * DAY, profit, trades, won }
})
const dayRows = days.map(({ ts, profit, trades, won }) => [
  ...[fullDate(ts), String(trades), String(won), String(trades - won)],
  ...[`$${(trades * 4.1).toFixed(2)}`, `$${(trades * 0.07).toFixed(2)}`],
  signed(profit),
])
const DAY_COLUMNS = [
  { label: "Day", isNumber: false },
  { label: "Trades", isNumber: true },
  { label: "Won", isNumber: true },
  { label: "Lost", isNumber: true },
  { label: "Paid", isNumber: true },
  { label: "Fees", isNumber: true },
  { label: "Profit", isNumber: true },
]

const chart = (name: string): Unnamed<ArtifactBlock>[] => {
  const found = CHARTS[name]
  return found ? [{ type: "chart", chart: found }] : []
}

const shared = {
  account: "Sample account",
  madeTs: SAMPLE_MADE,
  cover: null,
} as const

const SHORT: Artifact = {
  ...shared,
  title: "How the sample bot did this week",
  kind: "performance",
  period: "Dec 26 to Dec 30, 2026",
  blocks: named([
    {
      type: "text",
      text: "The sample bot made **more on its winners than it lost on its losers**, and most of it came on two days. Every number here is made up.",
    },
    {
      type: "figures",
      title: null,
      items: [
        { label: "Profit after fees", value: "+$9.42" },
        { label: "Trades", value: "86" },
        { label: "Won", value: "57%" },
        { label: "Largest fall", value: "$5.18" },
      ],
      origin: MADE_UP,
    },
    ...chart("bots"),
    { type: "heading", text: "Day by day", level: 2 },
    {
      type: "table",
      title: null,
      columns: DAY_COLUMNS,
      rows: dayRows.slice(-5),
      left: 0,
      origin: MADE_UP,
    },
  ]),
}

const LONG: Artifact = {
  ...shared,
  title: "The sample bot in December",
  kind: "performance",
  period: "December 2026",
  blocks: named([
    { type: "heading", text: "In short", level: 1 },
    {
      type: "text",
      text: "This report shows every kind of block. Its numbers are **made up**.\n\nWhat stands out:\n- The month ended higher than it began, with a fall in the middle that took six days to make good.\n- The hours after the market opens in New York paid best.\n- What the bot expected to win and what it won are close to each other.",
    },
    {
      type: "figures",
      title: "The month in numbers",
      items: [
        { label: "Profit after fees", value: "+$28.74" },
        { label: "Trades", value: "421" },
        { label: "Won", value: "58%" },
        { label: "Fees", value: "$29.47" },
        { label: "Best day", value: "+$5.15" },
        { label: "Worst day", value: "−$3.25" },
      ],
      origin: MADE_UP,
    },
    {
      type: "note",
      tone: "caution",
      text: "One month is a short time. Luck alone can do as well as this.",
    },
    { type: "heading", text: "How the profit came together", level: 1 },
    ...chart("bots"),
    { type: "heading", text: "Against the market", level: 2 },
    ...chart("odds"),
    { type: "heading", text: "When it paid", level: 1 },
    {
      type: "text",
      text: "Each cell is an hour of a weekday. An empty one had no trade.",
    },
    ...chart("heatmap"),
    { type: "heading", text: "Every day", level: 1 },
    {
      type: "table",
      title: "Profit by day",
      columns: DAY_COLUMNS,
      rows: dayRows,
      left: 0,
      origin: MADE_UP,
    },
    { type: "heading", text: "What was expected", level: 1 },
    ...chart("calibration"),
    { type: "heading", text: "What to try next", level: 1 },
    {
      type: "table",
      title: null,
      columns: [
        { label: "Idea", isNumber: false },
        { label: "Why", isNumber: false },
        { label: "What would show it", isNumber: false },
      ],
      rows: [
        [
          "Trade the first hours alone",
          "They paid best in this month, and a test on other months has to say whether that holds.",
          "The same hours in three other months, with fees.",
        ],
        [
          "Smaller stakes after a loss",
          "The fall in the middle of the month came from five losses in a row.",
          "The same trades with half the stake after each loss.",
        ],
      ],
      left: 0,
      origin: { source: null, readTs: null },
    },
  ]),
}

/** So wide that it needs the page on its side. */
const WIDE: Artifact = {
  ...shared,
  title: "Every trade of the sample bot",
  kind: "statement",
  period: "December 30, 2026",
  blocks: named([
    {
      type: "table",
      title: "Trades",
      columns: [
        { label: "Time", isNumber: false },
        { label: "Market", isNumber: false },
        { label: "Side", isNumber: false },
        { label: "Contracts", isNumber: true },
        { label: "Price", isNumber: true },
        { label: "Paid", isNumber: true },
        { label: "Fees", isNumber: true },
        { label: "Expected", isNumber: true },
        { label: "Ended", isNumber: false },
        { label: "Profit", isNumber: true },
        { label: "So far", isNumber: true },
      ],
      rows: Array.from({ length: 64 }, (_, at) => {
        const won = (at * 5) % 8 > 2
        const profit = won ? 4.12 : -5.88
        return [
          ...[
            `Dec 30, 2026 ${1 + (at % 12)}:${String((at * 15) % 60).padStart(2, "0")} PM`,
          ],
          ...[`Bitcoin, 15 minutes, sample ${at + 1}`, at % 2 ? "Up" : "Down"],
          ...[
            "10.00",
            "58.8¢",
            "$5.88",
            "$0.17",
            "+2.1¢",
            won ? "Won" : "Lost",
          ],
          ...[signed(profit), signed(at * 0.38 - 3)],
        ]
      }),
      left: 136,
      origin: MADE_UP,
    },
  ]),
}

export const SAMPLE_REPORTS = { short: SHORT, long: LONG, wide: WIDE } as const
export type SampleName = keyof typeof SAMPLE_REPORTS
