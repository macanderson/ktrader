import {
  EVERYTHING,
  FEWEST_DAYS,
  type SkillLine,
} from "@ktrader/core/learning/skill"
import { MIN_LOSSES } from "@ktrader/core/sim/stats"
import type { SkillRead } from "@ktrader/live/odds-skill"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { Panel } from "@ktrader/ui/kit/panel"
import { decimal, signedDecimal } from "@ktrader/ui/lib/format"
import { cn } from "@ktrader/ui/lib/utils"

import { DataTable } from "@/components/data-table"
import { utcDate } from "@/lib/records"

const GROUP_WORDS: Record<SkillLine["group"], string> = {
  all: "All contracts",
  price: "Kalshi's price of the likelier side",
  time: "Time left",
  coin: "Coin",
  market: "How much the coin moves",
}
const VERDICT_WORDS: Record<SkillLine["verdict"], string> = {
  better: "Better",
  worse: "Worse",
  unclear: "Unclear",
  no_results: "No results",
}

const number = (value: number | null | undefined, signed = false): string =>
  value === null || value === undefined
    ? "–"
    : signed
      ? signedDecimal(value, 4)
      : decimal(value, 4)

/** Where ktrader's odds beat Kalshi's price, and where they do not. Null while that cannot be read. */
export function Skill({ skill }: { skill: SkillRead | null }) {
  const days = skill?.days
  return (
    <Panel
      title="Where are ktrader's odds better?"
      explain="On whole days of contracts that have ended, both odds taken at the same moment. Above zero ktrader's were better."
      details={
        <>
          <p>
            Better by is the difference of the two errors. To be sure of a line
            it has to be further from zero than the number beside it. That
            number is larger than for a single question, because 21 parts are
            looked at and one of them would look good by luck. It is larger
            still with few days. There is none yet with fewer than {FEWEST_DAYS}{" "}
            days, or while fewer than {MIN_LOSSES} results went against the
            likelier side.
          </p>
          <p>
            Likely is the same difference with part of the luck taken out: it
            lies nearer to that of all contracts, the more so the fewer days
            there are.
          </p>
          <p>
            Calibration says how far the odds were from how often they came
            true: lower is better. Sharpness says how well they told the likely
            from the unlikely: higher is better.
          </p>
        </>
      }
    >
      {skill && days ? (
        <div className="grid gap-3">
          <p className="text-ui text-muted-foreground">
            {days.count === 1
              ? `${utcDate(Date.parse(days.to))}.`
              : `${days.count} days, ${utcDate(Date.parse(days.from))} to ${utcDate(Date.parse(days.to))}.`}
            {skill.unsettled > 0 &&
              ` Left out without a result: ${skill.unsettled.toLocaleString("en-US")}.`}
            {skill.sealedAfter !== null &&
              ` Without Bitcoin contracts of 15 minutes or less from ${utcDate(skill.sealedAfter)} on, until the January test has its result.`}
          </p>
          <SkillTable lines={skill.lines} />
        </div>
      ) : (
        <EmptyState
          title="No whole day yet"
          description="A day is scored three hours after it ended, once its results are in."
        />
      )}
    </Panel>
  )
}

function SkillTable({ lines }: { lines: readonly SkillLine[] }) {
  return (
    <DataTable
      caption="How much better ktrader's odds were than Kalshi's price"
      rows={lines}
      keyOf={({ id }) => id}
      columns={[
        {
          head: "Part",
          cell: ({ label, group }) => (
            <>
              {label}
              <span className="block text-xs font-normal text-muted-foreground">
                {GROUP_WORDS[group]}
              </span>
            </>
          ),
        },
        {
          head: "Better by",
          numeric: true,
          cell: ({ id, skill, bar, margin }) => {
            const needed = id === EVERYTHING ? margin : bar
            return (
              <>
                {number(skill, true)}
                {skill !== null && needed !== null && (
                  <span className="block text-xs text-muted-foreground">
                    ± {number(needed)}
                  </span>
                )}
              </>
            )
          },
        },
        {
          head: "Likely",
          numeric: true,
          wideOnly: true,
          cell: ({ pulled }) => number(pulled, true),
        },
        {
          head: "Calibration",
          numeric: true,
          wideOnly: true,
          cell: ({ ours, kalshi }) => (
            <Pair ours={ours?.calibration} kalshi={kalshi?.calibration} />
          ),
        },
        {
          head: "Sharpness",
          numeric: true,
          wideOnly: true,
          cell: ({ ours, kalshi }) => (
            <Pair ours={ours?.sharpness} kalshi={kalshi?.sharpness} />
          ),
        },
        {
          head: "So far",
          cell: ({ verdict, events }) => (
            <>
              <span
                className={cn(
                  verdict === "better" && "font-medium text-up",
                  verdict === "worse" && "font-medium text-down"
                )}
              >
                {VERDICT_WORDS[verdict]}
              </span>
              {events > 0 && (
                <span className="block text-xs whitespace-nowrap text-muted-foreground">
                  {events.toLocaleString("en-US")}{" "}
                  {events === 1 ? "result" : "results"}
                </span>
              )}
            </>
          ),
        },
      ]}
    />
  )
}

function Pair({ ours, kalshi }: { ours?: number; kalshi?: number }) {
  return (
    <>
      {number(ours)}
      {kalshi !== undefined && (
        <span className="block text-xs text-muted-foreground">
          Kalshi {number(kalshi)}
        </span>
      )}
    </>
  )
}
