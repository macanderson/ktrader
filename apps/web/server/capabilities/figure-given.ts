/** A chart of numbers that the agent worked out itself. It always says so. */
import type { Chart, ChartPane, Hue } from "@ktrader/capabilities/chart"
import type { Shown } from "@ktrader/capabilities/chart-figures"
import { binsOf } from "@ktrader/core/charts/trades"

import { Missing } from "./chart-missing"

const LINES: readonly Hue[] = ["line-1", "line-2", "line-3", "line-4", "main"]
const BINS = 20

const wrong = (problem: string) => new Missing(problem, true)

export function givenNumbers(
  asked: Shown<"numbers">,
  sources: Set<string>
): Pick<Chart, "panes" | "given"> {
  const { style, unit, title, acrossTitle, names, series } = asked
  sources.add(asked.source)
  const hue = (at: number): Hue => LINES[at] ?? "main"
  const draw = (pane: Partial<ChartPane> & Pick<ChartPane, "series">) => ({
    given: true,
    panes: [{ unit, title, levels: [], ...pane }],
  })
  const numbers = {
    kind: "numbers",
    title: acrossTitle,
    unit: "number",
  } as const
  switch (style) {
    case "histogram": {
      const [one, ...more] = series
      if (!one || more.length > 0)
        throw wrong("A histogram takes one series: the values to be sorted.")
      return draw({
        ...{ unit: "number", title: "How many" },
        // Here the values lie across, and what goes up is a count of them.
        across: { ...numbers, title, unit },
        series: [
          {
            ...{ label: one.label, hue: hue(0), style: "bins" },
            bins: binsOf(
              one.values.filter((value) => value !== null),
              BINS
            ),
          },
        ],
      })
    }
    case "scatter":
      return draw({
        across: numbers,
        series: series.map(({ label, values, x }, at) => {
          if (x?.length !== values.length)
            throw wrong(`${label} needs as many x as values.`)
          return {
            ...{ label, hue: hue(at), style: "dots" },
            dots: values.flatMap((y, place) => {
              const along = x[place]
              return y === null || along === undefined ? [] : [{ x: along, y }]
            }),
          }
        }),
      })
    case "bars":
    case "stacked_bars":
    case "line": {
      const odd = series.find(({ values }) => values.length !== names.length)
      if (odd)
        throw wrong(
          `${odd.label} has ${odd.values.length} values, and there are ${names.length} names. Give one name for each value.`
        )
      return draw({
        across: {
          ...{ kind: "names", title: acrossTitle, names },
          ...(style === "line" && { ordered: true }),
        },
        ...(style === "stacked_bars" && { stacked: true }),
        series: series.map(({ label, values }, at) => ({
          ...{ label, hue: hue(at), values },
          style: style === "line" ? "joined" : "bars",
        })),
      })
    }
  }
}
