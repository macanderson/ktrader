import type { TradeRatio } from "@ktrader/core/strategy/against-test"
import { Badge } from "@ktrader/ui/components/badge"
import { directionOf } from "@ktrader/ui/kit/direction"
import { EdgeVerdict } from "@ktrader/ui/kit/edge-verdict"
import { StatTile } from "@ktrader/ui/kit/stat-tile"
import { signedCents, signedDollars } from "@ktrader/ui/lib/format"
import { cn } from "@ktrader/ui/lib/utils"
import {
  ArrowDownIcon,
  ArrowUpIcon,
  EqualIcon,
  HourglassIcon,
} from "lucide-react"

import {
  againstNote,
  foundWords,
  overOrUnder,
  PACE_WORDS,
  ratioWords,
} from "@/app/bots/against-words"
import type { RunAgainst, RunTotals } from "@/app/bots/api"

const PACE_ICONS = {
  too_early: HourglassIcon,
  fewer: ArrowDownIcon,
  in_line: EqualIcon,
  more: ArrowUpIcon,
} as const

/** Whether a bot finds as many trades as its tests did. More or fewer is no gain or loss by itself, so it has no colour. */
export function PaceVerdict({ verdict }: Pick<TradeRatio, "verdict">) {
  const Icon = PACE_ICONS[verdict]
  return (
    <Badge
      variant={verdict === "too_early" ? "outline" : "secondary"}
      className={cn(verdict === "too_early" && "text-muted-foreground")}
    >
      <Icon aria-hidden="true" data-icon="inline-start" />
      {PACE_WORDS[verdict]}
    </Badge>
  )
}

const Under = ({ children }: { children: React.ReactNode }) => (
  <span className="grid justify-items-start gap-1.5">{children}</span>
)

const Section = ({ children }: { children: React.ReactNode }) => (
  <section aria-label="Against the tests" className="grid gap-3.5">
    <h3 className="eyebrow text-muted-foreground">Against the tests</h3>
    {children}
  </section>
)

/** What a run found and made against what the tests of its strategies had shown before it began. */
export function AgainstTests({
  against,
  totals,
}: {
  against: RunAgainst
  totals: Pick<RunTotals, "stats" | "edge">
}) {
  if (against === "no_strategy")
    return (
      <Section>
        <p className="max-w-[75ch] text-ui text-muted-foreground">
          {againstNote(against, totals)}
        </p>
      </Section>
    )
  const trades = against?.trades ?? null
  const money = against?.money ?? null
  const over = overOrUnder(against)
  const note = againstNote(against, totals)
  return (
    <Section>
      <dl className="grid grid-cols-2 gap-x-5 gap-y-6 lg:grid-cols-4">
        <StatTile
          label="Trades found"
          explain="Markets that the bot traded for each one that the tests would have traded in the same time."
          value={trades && ratioWords(trades)}
          note={
            trades && (
              <Under>
                {foundWords(trades)} expected
                <PaceVerdict verdict={trades.verdict} />
              </Under>
            )
          }
        />
        <StatTile
          label="Profit, over or under"
          explain="The profit of the run minus what the tests made on as many contracts."
          value={over === null ? null : signedDollars(over)}
          direction={over === null ? undefined : directionOf(over)}
          note={
            against && (
              <Under>
                {money &&
                  `${signedDollars(money.made)} against ${signedDollars(money.promised)}`}
                <EdgeVerdict kind={against.profit.kind} words="short" />
              </Under>
            )
          }
        />
        <StatTile
          label="Made on a contract"
          explain="What one contract made on average, after fees."
          value={
            against?.madeEdge == null ? null : signedCents(against.madeEdge)
          }
          direction={
            against?.madeEdge == null
              ? undefined
              : directionOf(against.madeEdge)
          }
          note={
            against?.testedEdge == null
              ? null
              : `${signedCents(against.testedEdge)} in the tests`
          }
        />
        <StatTile
          label="Edge at the trade"
          explain="What the bot's odds said a contract was worth, minus its price and its fee, when the bot bought. A strategy that goes by no odds has none."
          value={totals.edge === null ? null : signedCents(totals.edge)}
          note={
            against?.testedEdge == null
              ? null
              : `${signedCents(against.testedEdge)} in the tests`
          }
        />
      </dl>
      {note !== null && (
        <p className="max-w-[75ch] text-ui text-muted-foreground">{note}</p>
      )}
    </Section>
  )
}
