import type { BacktestStats, BacktestVerdict } from "@ktrader/core"
import type { TriesBar } from "@ktrader/core/tries"
import { StatRow, StatTile } from "@ktrader/ui/kit/stat-tile"
import { eachDollars, signedEachDollars } from "@ktrader/ui/lib/format"

import type { MissingEvents } from "@/lib/backtest/api"
import { dayWords, daysWords } from "@/lib/backtest/draft"
import { daysReadWords, emptyDaysOf } from "@/lib/backtest/missing"
import { triesWords } from "@/lib/backtest/results"

/**
 * What a result rests on: its days, and the tries on the same data with what they ask of it.
 * The numbers of `backtest_run`: `days`, `firstDay`, `lastDay`, `daysWithoutData`,
 * `runsSoFar`, `neededCentsAboveZero` and `whatTheRunsSoFarAsk`.
 */
export function ResultBasis({
  daysRead,
  missing,
  all,
  bar,
  verdict,
}: {
  /** As "2026-11-30", oldest first. */
  daysRead: readonly string[]
  missing?: MissingEvents
  all: BacktestStats
  bar?: TriesBar
  verdict: BacktestVerdict
}) {
  const [first, last] = [daysRead[0], daysRead.at(-1)]
  const empty = missing ? emptyDaysOf(missing) : null
  return (
    <StatRow>
      {first !== undefined && last !== undefined && (
        <StatTile
          label="Days of data"
          value={daysRead.length.toLocaleString("en-US")}
          note={daysWords(first, last)}
        />
      )}
      {first !== undefined && (
        <StatTile
          label="Days without data"
          value={empty && empty.length.toLocaleString("en-US")}
          note={emptyNote(empty)}
          explain={
            empty !== null &&
            empty.length > 0 && <p>{daysReadWords(daysRead, missing)}</p>
          }
        />
      )}
      {bar && (
        <StatTile
          label="Tries so far"
          value={bar.tries.toLocaleString("en-US")}
          note="On this data, with this one"
        />
      )}
      {bar && (
        <StatTile
          label="Needed each"
          value={bar.margin === null ? null : eachDollars(bar.margin)}
          note={
            bar.margin === null
              ? "One day cannot say"
              : `To be more than luck. It made ${signedEachDollars(all.net)}`
          }
          explain={<p>{triesWords(all, bar, verdict)}</p>}
        />
      )}
    </StatRow>
  )
}

/** The day, or the first of them. The icon names more. */
function emptyNote(
  empty: readonly { day: string }[] | null
): string | undefined {
  const day = empty?.[0]?.day
  if (empty === null) return "Nobody counted them"
  if (day === undefined) return "Every day has some"
  const others = empty.length - 1
  return others === 0
    ? dayWords(day)
    : `${dayWords(day)} and ${others.toLocaleString("en-US")} more`
}
