import { PRICE_ONE } from "@ktrader/core/units"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@ktrader/ui/components/collapsible"
import { directionOf } from "@ktrader/ui/kit/direction"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { Panel } from "@ktrader/ui/kit/panel"
import { StatRow, StatTile } from "@ktrader/ui/kit/stat-tile"
import {
  cents,
  dayOfYear,
  decimal,
  percent,
  signedCents,
  signedDollars,
} from "@ktrader/ui/lib/format"
import { ChevronDownIcon } from "lucide-react"

import type { BotSide } from "@/app/bot/side"
import { AssignButtons, DeleteSaved } from "@/app/strategies/actions"
import type {
  Backtested,
  StrategiesRead,
  StrategyRow,
  Traded,
} from "@/app/strategies/load"
import { Problems } from "@/components/held-back"
import { MoreLink } from "@/components/more-link"
import { PageHeader } from "@/components/page-header"
import { RuleSummary } from "@/components/views/backtest"
import { RowsSkeleton } from "@/components/views/now"

export function StrategiesHeader() {
  return (
    <PageHeader
      title="Strategies"
      description="What each strategy would have made, what your bots made with it, and which bot trades it."
    />
  )
}

export const StrategiesSkeleton = () => (
  <div role="status" aria-label="Loading">
    <RowsSkeleton rows={8} />
  </div>
)

/** Every strategy with its versions, then the owner's own rules. */
export function StrategiesView({
  strategies,
  own,
  isPaperRun,
  problems,
}: StrategiesRead) {
  return (
    <div className="grid gap-12">
      <Problems problems={problems} />
      <p className="max-w-[75ch] text-muted-foreground">
        The large number is the profit on one contract after fees, had the
        strategy bought one contract at a time on Kalshi&apos;s real prices. The
        ± next to it is how far that average can be off, with 95% certainty.
      </p>
      {strategies.map(({ id, name, note, rows }) => (
        <Panel key={id} title={name} description={note}>
          <ul className="grid gap-5 xl:grid-cols-2">
            {rows.map((row, index) => (
              <Version
                key={row.ref}
                row={row}
                title={`${index + 1}. ${row.name ?? ""}`}
                label={`${name} ${index + 1}`}
                isPaperRun={isPaperRun}
              />
            ))}
          </ul>
        </Panel>
      ))}
      <Panel
        title="Your own"
        description="Rules that you committed on the Backtest page, and others that a bot has traded"
        action={<MoreLink href="/backtest">Backtest</MoreLink>}
      >
        {own.length === 0 ? (
          <EmptyState
            title="None yet"
            description="Change a rule on the Backtest page, test it and commit it. It is then listed here, and a bot can trade it."
          />
        ) : (
          <ul className="grid gap-5 xl:grid-cols-2">
            {own.map((row) => {
              const title = row.name ?? "A rule that a bot traded"
              return (
                <Version
                  key={row.ref}
                  row={row}
                  title={title}
                  label={title}
                  isPaperRun={isPaperRun}
                />
              )
            })}
          </ul>
        )}
      </Panel>
    </div>
  )
}

/** "± 0.8¢". Two days at least are needed to say how far an average can be off. */
const marginWords = (margin: number, days: number): string =>
  days < 2 || margin >= PRICE_ONE
    ? "Too few days to say how sure that is"
    : `± ${cents(margin, 1)}`

function Version({
  row,
  title,
  label,
  isPaperRun,
}: {
  row: StrategyRow
  title: string
  label: string
  isPaperRun: boolean
}) {
  const { followed, note, ref, rule, assigned } = row
  const stats = followed && followed.stats.trades > 0 ? followed.stats : null
  const savedId = ref.startsWith("saved:") ? ref.slice("saved:".length) : null
  return (
    <li className="grid min-w-0 content-start gap-5 rounded-xl border bg-card p-5 md:p-6">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h3 className="text-lg headline">{title}</h3>
          {note !== null && (
            <p className="mt-1 text-ui text-muted-foreground">{note}</p>
          )}
        </div>
        {savedId !== null && <DeleteSaved id={savedId} name={title} />}
      </div>
      <StatRow>
        <StatTile
          label="Profit a contract"
          value={stats && signedCents(stats.net, 1)}
          direction={stats ? directionOf(stats.net) : undefined}
          note={stats && marginWords(stats.margin, stats.days)}
        />
        <StatTile
          label="Trades a day"
          value={
            followed?.tradesADay == null
              ? null
              : decimal(followed.tradesADay, 1)
          }
          note={
            followed &&
            `${followed.stats.trades.toLocaleString("en-US")} since ${dayOfYear(followed.from)}`
          }
        />
        <StatTile
          label="Won"
          value={stats && percent(stats.winRate, 1)}
          note={stats && `Paid ${cents(stats.avgPaid, 1)} on average`}
        />
      </StatRow>
      <dl className="divide-y border-y text-ui">
        <Line name="Backtests">{backtestWords(row.backtested)}</Line>
        <Line name="Paper bot">{tradedWords(row.traded.paper)}</Line>
        <Line name="Real-money bot">{tradedWords(row.traded.real)}</Line>
      </dl>
      {followed === null && (
        <p className="text-ui text-muted-foreground">
          {ref.startsWith("version:")
            ? "Not followed yet. The scheduled jobs work out the last weeks, a day at a time."
            : "Rules of your own are not followed day by day. Their backtests and the bots' trades are counted."}
        </p>
      )}
      {rule.order.kind === "wait" && (
        <p className="text-ui text-muted-foreground">
          Its orders wait, and a test cannot know whether they would have been
          filled. Here one counts as filled only when a trade went through its
          price.
        </p>
      )}
      <Collapsible>
        <CollapsibleTrigger className="group inline-flex min-h-6 items-center gap-1 rounded-md text-ui font-medium text-soft touch-target hover:text-foreground">
          The rule
          <ChevronDownIcon
            aria-hidden="true"
            className="size-4 transition-transform group-data-panel-open:rotate-180"
          />
        </CollapsibleTrigger>
        <CollapsibleContent className="mt-3">
          <RuleSummary rule={rule} />
        </CollapsibleContent>
      </Collapsible>
      <AssignButtons
        strategy={ref}
        label={label}
        assigned={assigned satisfies readonly BotSide[]}
        isPaperRun={isPaperRun}
      />
    </li>
  )
}

function Line({ name, children }: { name: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2.5">
      <dt className="text-muted-foreground">{name}</dt>
      <dd className="tabular-nums">{children}</dd>
    </div>
  )
}

function backtestWords(backtested: Backtested | null): string {
  if (backtested === null) return "None"
  const { count, ts, stats } = backtested
  const result =
    stats.trades === 0
      ? "no trades"
      : `${signedCents(stats.net, 1)} a contract, ${stats.days < 2 ? "one day only" : `± ${cents(stats.margin, 1)}`}`
  return `${count}, the newest on ${dayOfYear(ts)}: ${result}`
}

function tradedWords(traded: Traded | null): string {
  if (traded === null) return "Not traded yet"
  const { settled, waiting, winRate, net } = traded.stats
  if (settled === 0 || winRate === null)
    return waiting > 0
      ? `${waiting} waiting for a result`
      : "Started, no trade yet"
  return `${signedDollars(net)} in ${settled.toLocaleString("en-US")} ${settled === 1 ? "trade" : "trades"}, ${percent(winRate, 0)} won`
}
