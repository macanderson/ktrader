import type {
  ProjectedMonth,
  ProjectedMonths,
} from "@ktrader/core/strategy/projected-months"
import { Badge } from "@ktrader/ui/components/badge"
import {
  DIRECTION_TEXT,
  directionOf,
  DirectionMark,
} from "@ktrader/ui/kit/direction"
import { Panel } from "@ktrader/ui/kit/panel"
import { signedDollars } from "@ktrader/ui/lib/format"
import { cn } from "@ktrader/ui/lib/utils"
import {
  ArrowDownIcon,
  ArrowUpIcon,
  EqualIcon,
  HourglassIcon,
} from "lucide-react"

import { monthName } from "@/app/backtest/money-result"
import {
  middlesWords,
  MONTH_WORDS,
  monthNote,
  projectedWords,
  projectionSource,
} from "@/app/bots/month-words"

import { type Column, DataTable } from "./data-table"

const ICONS = {
  too_early: HourglassIcon,
  below: ArrowDownIcon,
  within: EqualIcon,
  above: ArrowUpIcon,
} as const

function MonthVerdict({ row }: { row: ProjectedMonth }) {
  const { verdict } = row
  const Icon = ICONS[verdict]
  const note = monthNote(row)
  return (
    <span className="grid justify-items-end gap-1">
      <Badge
        variant={verdict === "too_early" ? "outline" : "secondary"}
        className={cn(verdict === "too_early" && "text-muted-foreground")}
      >
        <Icon aria-hidden="true" data-icon="inline-start" />
        {MONTH_WORDS[verdict]}
      </Badge>
      {note !== null && (
        <span className="text-xs text-muted-foreground">{note}</span>
      )}
    </span>
  )
}

const COLUMNS: Column<ProjectedMonth>[] = [
  { head: "Month", cell: ({ month }) => monthName(month) },
  {
    head: "Made",
    numeric: true,
    cell: ({ made }) => {
      const direction = directionOf(made)
      return (
        <span
          className={cn(
            "inline-flex items-baseline gap-1 font-medium",
            DIRECTION_TEXT[direction]
          )}
        >
          <DirectionMark direction={direction} className="size-[0.6em]" />
          {signedDollars(made)}
        </span>
      )
    },
  },
  {
    head: "Projected",
    numeric: true,
    cell: ({ projected }) =>
      projected === null ? "–" : projectedWords(projected),
  },
  {
    head: "All / half / no edge",
    numeric: true,
    wideOnly: true,
    cell: ({ projected }) =>
      projected === null ? "–" : middlesWords(projected),
  },
  {
    head: "Verdict",
    numeric: true,
    cell: (row) => <MonthVerdict row={row} />,
  },
]

/** What a run made in each month, beside what the tests of its strategies had projected for it. */
export const MonthsAgainstTests = ({
  months: projected,
}: {
  /** Null when nothing could be projected for the run. */
  months: ProjectedMonths | null
}) => (
  <Panel
    title="Month by month against the projection"
    explain="The projection is what the tests from before the run say for as many days, at the size that the bot bought. Its low end is with no edge left and its high end with all the edge of the tests, and the middles stand beside it. It takes the days to come to be like those of the tests: when the strategies find more or fewer trades than they did there, a month ends outside of it more often than luck alone would explain."
  >
    {projected === null ? (
      <p className="max-w-[75ch] text-ui text-muted-foreground">
        Nothing was projected for this run, because one of its strategies had no
        test of at least five days before it began.
      </p>
    ) : (
      <div className="grid gap-3">
        <DataTable
          caption="What the run made in each month and what the tests had projected"
          columns={COLUMNS}
          rows={projected.months}
          keyOf={({ month }) => month}
        />
        <p className="max-w-[75ch] text-ui text-muted-foreground">
          {projectionSource(projected.basis)}
        </p>
      </div>
    )}
  </Panel>
)
