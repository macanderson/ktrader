import type {
  NothingProjected,
  ProjectedMonth,
  ProjectedMonths,
} from "@ktrader/core/strategy/projected-months"
import { Badge } from "@ktrader/ui/components/badge"
import {
  DIRECTION_TEXT,
  directionOf,
  DirectionMark,
} from "@ktrader/ui/kit/direction"
import { Explain } from "@ktrader/ui/kit/explain"
import { Panel } from "@ktrader/ui/kit/panel"
import { signedDollars, signedEachDollars } from "@ktrader/ui/lib/format"
import { cn } from "@ktrader/ui/lib/utils"
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CircleHelpIcon,
  EqualIcon,
  HourglassIcon,
} from "lucide-react"

import { monthName } from "@/app/backtest/money-result"
import {
  edgeWords,
  marketsWords,
  middlesWords,
  MONTH_NOTES,
  MONTH_RANGE,
  MONTH_VERDICT,
  MONTH_WORDS,
  NOTHING_PROJECTED,
  partOfMonth,
  projectedWords,
  projectionSource,
  restWords,
} from "@/app/bots/month-words"

import { type Column, DataTable } from "./data-table"

const ICONS = {
  not_over: HourglassIcon,
  too_early: HourglassIcon,
  low: ArrowDownIcon,
  high: ArrowUpIcon,
  part: EqualIcon,
  unclear: CircleHelpIcon,
} as const

const Small = ({ children }: { children: React.ReactNode }) => (
  <span className="block text-xs font-normal text-muted-foreground">
    {children}
  </span>
)

/** A sentence below a number. The cells of numbers never break a line, and a sentence in a single line pushes the verdict out of view. */
const Note = ({ children }: { children: React.ReactNode }) => (
  <span className="ml-auto block max-w-56 font-sans text-xs font-normal tracking-normal text-pretty whitespace-normal text-muted-foreground">
    {children}
  </span>
)

function MonthVerdict({ verdict }: Pick<ProjectedMonth, "verdict">) {
  const Icon = ICONS[verdict]
  const note = MONTH_NOTES[verdict]
  const isSure = verdict === "low" || verdict === "high" || verdict === "part"
  return (
    <span className="grid min-w-28 justify-items-end gap-1">
      <Badge
        variant={isSure ? "secondary" : "outline"}
        className={cn(
          // On a phone it breaks into two lines: in one the longest verdict left the screen.
          "h-auto min-h-5 rounded-[0.625rem] font-sans tracking-normal whitespace-normal @min-[34rem]/table:whitespace-nowrap [&>svg]:shrink-0",
          !isSure && "text-muted-foreground"
        )}
      >
        <Icon aria-hidden="true" data-icon="inline-start" />
        {MONTH_WORDS[verdict]}
      </Badge>
      {note !== null && <Note>{note}</Note>}
    </span>
  )
}

const COLUMNS: Column<ProjectedMonth>[] = [
  {
    head: "Month",
    cell: (row) => {
      const part = partOfMonth(row)
      return (
        <>
          {monthName(row.month)}
          {part !== null && <Small>{part}</Small>}
        </>
      )
    },
  },
  {
    head: "Made",
    numeric: true,
    cell: ({ made, rest }) => {
      const direction = directionOf(made)
      const without = restWords({ rest })
      return (
        <>
          <span
            className={cn(
              "inline-flex items-baseline gap-1 font-medium",
              DIRECTION_TEXT[direction]
            )}
          >
            <DirectionMark direction={direction} className="size-[0.6em]" />
            {signedDollars(made)}
          </span>
          {without !== null && <Note>{without}</Note>}
        </>
      )
    },
  },
  {
    head: "Projected at these trades",
    numeric: true,
    cell: ({ projected, markets }) =>
      projected === null ? (
        "–"
      ) : (
        <span className="whitespace-normal @min-[34rem]/table:whitespace-nowrap">
          {projectedWords(projected)}
          {/* In a column of its own where there is room for one. */}
          <span className="font-sans tracking-normal @min-[34rem]/table:hidden">
            <Small>
              <span className="whitespace-nowrap">
                {marketsWords({ markets })} markets
              </span>
            </Small>
          </span>
        </span>
      ),
  },
  {
    head: "All / half / no edge",
    numeric: true,
    wideOnly: true,
    cell: ({ projected }) =>
      projected === null ? "–" : middlesWords(projected),
  },
  {
    head: "Markets of projected",
    numeric: true,
    wideOnly: true,
    cell: marketsWords,
  },
  {
    head: "Each contract",
    numeric: true,
    wideOnly: true,
    cell: ({ edge }) =>
      edge === null ? (
        "–"
      ) : (
        <>
          {signedEachDollars(edge.made)}
          <Note>{edgeWords(edge)}</Note>
        </>
      ),
  },
  {
    head: "Edge",
    numeric: true,
    cell: ({ verdict }) => <MonthVerdict verdict={verdict} />,
  },
]

/** What a run made in each month, beside what the tests of its strategies had projected for it. */
export const MonthsAgainstTests = ({
  months: projected,
}: {
  /** Or why nothing was projected for the run. */
  months: ProjectedMonths | NothingProjected
}) => (
  <Panel
    title="Month by month against the projection"
    explain={`${MONTH_RANGE} The projected markets go by the last four weeks of the tests, or by all of them where that is fewer.`}
  >
    {typeof projected === "string" ? (
      <p className="max-w-[75ch] text-ui text-muted-foreground">
        {NOTHING_PROJECTED[projected]}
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
        <div className="flex items-center gap-1 text-ui text-muted-foreground">
          <p>The verdict on the edge goes by the profit of one contract.</p>
          <Explain about="the verdict on the edge" isLong>
            {MONTH_VERDICT}
          </Explain>
        </div>
      </div>
    )}
  </Panel>
)
