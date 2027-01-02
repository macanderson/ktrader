/** The numbers of a chart as tables: for people who do not see it, and as a file. */
import type { Chart, ChartPane, Unit } from "@ktrader/capabilities/chart"
import { newYork } from "@ktrader/core/time"

import { isOverTime, namesOf, pointAt, pointsOf } from "./series"
import { axisTitle, inUnit, momentWords, UNIT_WORDS } from "./words"

interface Column {
  /** With its unit, as a file has no other place to say it. */
  head: string
  label: string
  unit: Unit | "time" | "words"
}
export interface Table {
  caption: string
  columns: Column[]
  rows: (number | string | null)[][]
}

const column = (label: string, unit: Unit): Column => ({
  head: axisTitle(unit, label),
  label,
  unit,
})
const capital = (word: string): string =>
  word.slice(0, 1).toUpperCase() + word.slice(1)
const words = (label: string): Column => ({ head: label, label, unit: "words" })

function timeTable({ title, panes }: Chart): Table {
  const all = panes.flatMap(({ unit, series }) =>
    series.flatMap((one) => (isOverTime(one) ? [{ one, unit }] : []))
  )
  const moments = [
    ...new Set(all.flatMap(({ one }) => pointsOf(one).map(({ ts }) => ts))),
  ].sort((a, b) => b - a)
  return {
    caption: title,
    columns: [
      { head: "Time, New York", label: "Time", unit: "time" },
      ...all.map(({ one, unit }) => column(one.label, unit)),
    ],
    rows: moments.map((ts) => [
      ts,
      ...all.map(({ one }) => pointAt(one, ts)?.value ?? null),
    ]),
  }
}

function paneTable(pane: ChartPane, title: string): Table {
  const { across, series, unit } = pane
  const caption = pane.title ? `${title}: ${pane.title}` : title
  const names = namesOf(pane)
  const [first] = series
  if (first?.style === "cells")
    return {
      caption,
      columns: [words(first.down), ...names.map((name) => column(name, unit))],
      rows: first.rows.map((row, at) => [
        row,
        ...names.map((_, name) => first.values[at]?.[name] ?? null),
      ]),
    }
  if (across?.kind === "names") {
    const columns = series.flatMap((one) => {
      if (one.style !== "bars" && one.style !== "joined") return []
      const own = [{ column: column(one.label, unit), values: one.values }]
      if (one.style === "joined") return own
      const more = series.length > 1 ? `, ${one.label}` : ""
      return [
        ...own,
        ...(one.margins
          ? [
              {
                column: column(`Give or take${more}`, unit),
                values: one.margins,
              },
            ]
          : []),
        ...(one.trades
          ? [{ column: column(`Trades${more}`, "trades"), values: one.trades }]
          : []),
      ]
    })
    return {
      caption,
      columns: [words(across.title), ...columns.map((one) => one.column)],
      rows: names.map((name, at) => [
        name,
        ...columns.map(({ values }) => values[at] ?? null),
      ]),
    }
  }
  const along = across?.kind === "numbers" ? across : null
  if (first?.style === "bins")
    return {
      caption,
      columns: [
        column(`${along?.title ?? ""} from`, along?.unit ?? "number"),
        column("To", along?.unit ?? "number"),
        ...series.map(({ label }) => column(label, unit)),
      ],
      rows: first.bins.map(({ from, to }, at) => [
        from,
        to,
        ...series.map((one) =>
          one.style === "bins" ? (one.bins[at]?.value ?? null) : null
        ),
      ]),
    }
  const dots = series.flatMap((one) =>
    one.style === "dots" ? one.dots.map((dot) => ({ dot, of: one.label })) : []
  )
  const has = {
    name: dots.some(({ dot }) => dot.name !== undefined),
    trades: dots.some(({ dot }) => dot.trades !== undefined),
    range: dots.some(({ dot }) => dot.low !== undefined),
  }
  return {
    caption,
    columns: [
      words("Of"),
      ...(has.name ? [words("What")] : []),
      column(along?.title ?? "Across", along?.unit ?? "number"),
      column(pane.title ?? UNIT_WORDS[unit], unit),
      ...(has.range
        ? [column("Likely from", unit), column("Likely to", unit)]
        : []),
      ...(has.trades
        ? [column(capital(pane.counted ?? "trades"), "trades")]
        : []),
    ],
    rows: dots.map(({ dot, of }) => [
      of,
      ...(has.name ? [dot.name ?? null] : []),
      dot.x,
      dot.y,
      ...(has.range ? [dot.low ?? null, dot.high ?? null] : []),
      ...(has.trades ? [dot.trades ?? null] : []),
    ]),
  }
}

/** One table for everything over time, the newest first, and else one for each pane. */
export const tablesOf = (chart: Chart): Table[] =>
  chart.panes.every(({ across }) => across === undefined)
    ? [timeTable(chart)]
    : chart.panes.map((pane) => paneTable(pane, chart.title))

export const MOST_ROWS = 120

/** What a person can go through: every so many rows of a long one. `left` is how many are not there. */
export function readable({ rows, columns }: Table): {
  head: string[]
  rows: string[][]
  left: number
} {
  const every = Math.ceil(rows.length / MOST_ROWS) || 1
  const shown = rows.filter((_, at) => at % every === 0)
  return {
    head: columns.map(({ label, head, unit }) =>
      unit === "words" || unit === "time" ? label : head
    ),
    rows: shown.map((row) =>
      row.map((value, at) => {
        const unit = columns[at]?.unit ?? "words"
        if (value === null) return "–"
        if (typeof value === "string" || unit === "words") return String(value)
        return unit === "time" ? momentWords(value) : inUnit(value, unit)
      })
    ),
    left: rows.length - shown.length,
  }
}

const two = (value: number): string => String(value).padStart(2, "0")
/** A time that a spreadsheet reads, on a clock in New York. */
function clock(ts: number): string {
  const { year, month, day, hour, minute, second } = newYork(ts)
  return `${year}-${two(month)}-${two(day)} ${two(hour)}:${two(minute)}:${two(second)}`
}

/**
 * Words as one field. A leading sign would make a spreadsheet run them as a formula, and
 * names come from people and agents, so those get a quote in front.
 */
function field(value: number | string | null): string {
  if (value === null) return ""
  if (typeof value === "number") return String(Number(value.toPrecision(12)))
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe
}

/** Every number of a chart with all of its decimals, as comma separated values. */
export function csvOf(chart: Chart): string {
  const tables = tablesOf(chart)
  return `${tables
    .map(({ caption, columns, rows }) =>
      [
        ...(tables.length > 1 ? [field(caption)] : []),
        columns.map(({ head }) => field(head)).join(","),
        ...rows.map((row) =>
          row
            .map((value, at) =>
              columns[at]?.unit === "time" && typeof value === "number"
                ? clock(value)
                : field(value)
            )
            .join(",")
        ),
      ].join("\r\n")
    )
    .join("\r\n\r\n")}\r\n`
}
