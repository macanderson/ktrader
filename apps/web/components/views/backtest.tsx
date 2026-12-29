import type {
  BacktestResult,
  BacktestStats,
  DatasetInfo,
  ExitReason,
  Rule,
  TrialRecord,
} from "@ktrader/core"
import { describeRule, ruleInWords } from "@ktrader/core/rules/describe"
import type { TriesBar } from "@ktrader/core/tries"
import { Badge } from "@ktrader/ui/components/badge"
import { Skeleton } from "@ktrader/ui/components/skeleton"
import { CroppedMark } from "@ktrader/ui/kit/brand"
import {
  DIRECTION_TEXT,
  directionOf,
  DirectionMark,
} from "@ktrader/ui/kit/direction"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { EquityChart } from "@ktrader/ui/kit/equity-chart"
import { Panel } from "@ktrader/ui/kit/panel"
import { ReasonText } from "@ktrader/ui/kit/reason-text"
import { StatRow, StatTile } from "@ktrader/ui/kit/stat-tile"
import {
  cents,
  centsValue,
  dayOfYear,
  decimal,
  delay,
  dollars,
  fullDate,
  percent,
  signedCents,
  signedCentsValue,
  signedDollars,
  timeOfDay,
} from "@ktrader/ui/lib/format"
import { cn } from "@ktrader/ui/lib/utils"
import { BACKTEST_WORDS, sideWord } from "@ktrader/ui/lib/words"
import { HistoryIcon } from "lucide-react"

import { type Column, DataTable } from "@/components/data-table"
import { PageHeader } from "@/components/page-header"
import { RowsSkeleton } from "@/components/views/now"
import { ignoredWords } from "@/lib/backtest/calendar"
import type { MissingEvents } from "@/lib/backtest/api"
import { missingCount, missingWords } from "@/lib/backtest/missing"
import { tickerName } from "@/lib/records"

export interface BacktestData {
  dataset: Pick<DatasetInfo, "title" | "from" | "to"> & {
    /** The days of the run in words, when they are not all of the dataset. */
    days?: string
  }
  result: BacktestResult
  /** The events that the days of the run lack. */
  missing?: MissingEvents
  /** Every rule tried on this dataset, newest first. */
  trials: TrialRecord[]
  /** What the tries so far ask of this result. */
  bar?: TriesBar
}

/** One run in the list of rules tried. */
export interface TriedRun {
  id: string
  ts: number
  rule: Rule
  locked: boolean
  /** The events that its days lacked. */
  missing?: MissingEvents
  /** Null for a run whose page never said how it ended. */
  outcome: Pick<TrialRecord, "stats" | "verdict"> | null
}

export interface TriedRuns {
  /** The newest first. */
  list: readonly TriedRun[]
  /** All that count, which can be more than the list holds. */
  count: number
}

const COLUMNS =
  "grid gap-x-10 gap-y-10 xl:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]"

const LATEST_TRADES = 30
const LATEST_TRIALS = 12

const EXIT_WORDS: Record<ExitReason, string> = {
  target: "Target reached",
  stop: "Stopped out",
  time: "Time was up",
  before_close: "Out before the close",
  reversal: "Signal turned",
  result: "Held to the result",
}

const NO_TEST = {
  title: "No test yet",
  description:
    "A test replays a rule over past contracts with the real fees, the spread and a delay before every order. It says how much was made, and whether that could be luck.",
}

/** What a rule would have done on past contracts, and how far to believe it. */
export function BacktestView({
  data,
  setup,
  empty = NO_TEST,
  controls,
  draft,
  lock,
  runs,
}: {
  data: BacktestData | null
  /** What this deployment is missing, beside the empty page. */
  setup?: React.ReactNode
  /** What the empty page says, when it is not simply that no test has run. */
  empty?: { title: string; description: React.ReactNode }
  /** The settings of a run and the button that starts it. */
  controls?: React.ReactNode
  /** The rule in the settings, spelled out while there is no result. */
  draft?: Rule | null
  /** What is locked, and the way to the one look at it. */
  lock?: React.ReactNode
  /** The runs so far. Without them, `data.trials` are listed. */
  runs?: TriedRuns
}) {
  const tried: TriedRuns = runs ?? {
    list: (data?.trials ?? []).map(({ stats, verdict, ...trial }) => ({
      ...trial,
      outcome: { stats, verdict },
    })),
    count: data?.trials.length ?? 0,
  }
  const rule = data?.result.rule ?? draft
  const side = (
    <>
      {rule && (
        <Panel title="The rule">
          <RuleSummary rule={rule} />
        </Panel>
      )}
      {lock}
      <Panel
        title="Rules tried"
        description={`Every run counts, because the more are tried, the easier it is to get lucky.${tried.count > LATEST_TRIALS ? ` The newest ${LATEST_TRIALS} of ${tried.count.toLocaleString("en-US")}:` : ""}`}
      >
        <Trials trials={tried.list.slice(0, LATEST_TRIALS)} />
      </Panel>
    </>
  )
  if (!data)
    return (
      <div className="grid gap-10">
        {controls}
        <div className={COLUMNS}>
          <EmptyState size="page" icon={<HistoryIcon />} {...empty} />
          {controls ? (
            <div className="grid min-w-0 content-start gap-10">{side}</div>
          ) : (
            setup
          )}
        </div>
      </div>
    )
  const { dataset, result, missing, bar } = data
  const traded = result.all.trades > 0
  return (
    <div className="grid gap-10">
      {controls}
      {traded && <Verdict result={result} missing={missing} bar={bar} />}
      <div className={cn(COLUMNS, "xl:grid-rows-[auto_1fr]")}>
        {traded ? (
          <div className="grid min-w-0 content-start gap-10">
            <Panel
              title="Profit over time, after fees"
              description={`${dataset.title}, ${dataset.days ?? `${fullDate(dataset.from)} to ${fullDate(dataset.to)}`}`}
            >
              <div className="grid items-start gap-x-8 gap-y-5 @3xl/panel:grid-cols-[minmax(0,1fr)_17rem]">
                <EquityChart points={result.equity} table={false} />
                <EquityTable points={result.equity} />
              </div>
            </Panel>
            <Breakdown result={result} />
          </div>
        ) : (
          <NeverTraded unfilled={result.unfilled} missing={missing} />
        )}
        <div className="grid min-w-0 content-start gap-10 xl:col-start-2 xl:row-span-2 xl:row-start-1">
          {side}
        </div>
        {traded && <Trades result={result} />}
      </div>
    </div>
  )
}

/** The line of the chart as numbers: every point it is drawn through, oldest first. */
function EquityTable({ points }: { points: BacktestResult["equity"] }) {
  const caption = "Profit after fees, point by point"
  return (
    <div
      role="group"
      aria-label={caption}
      tabIndex={0}
      className="relative max-h-64 overflow-auto rounded-lg border"
    >
      <table className="w-full text-xs">
        <caption className="sr-only">{caption}</caption>
        <thead className="sticky top-0 bg-muted text-muted-foreground">
          <tr className="[&>th]:px-3 [&>th]:py-1.5 [&>th]:font-medium">
            <th scope="col" className="text-left">
              When
            </th>
            <th scope="col" className="text-right">
              Total
            </th>
          </tr>
        </thead>
        <tbody className="divide-y">
          {points.map(({ ts, pnl }, row) => (
            // The first trade can end in the moment the line starts.
            <tr key={`${ts}-${row}`} className="[&>*]:px-3 [&>*]:py-1.5">
              <th
                scope="row"
                className="text-left font-normal whitespace-nowrap text-soft"
              >
                {dayOfYear(ts)}, {timeOfDay(ts)}
              </th>
              <td
                className={cn(
                  "text-right figure font-medium whitespace-nowrap",
                  DIRECTION_TEXT[directionOf(pnl)]
                )}
              >
                {signedDollars(pnl)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function NeverTraded({
  unfilled,
  missing,
}: {
  unfilled: number
  missing?: MissingEvents
}) {
  const words =
    unfilled > 0
      ? `It left ${unfilled.toLocaleString("en-US")} ${unfilled === 1 ? "order" : "orders"} waiting, and nobody took one. Offer a better price, or buy at once.`
      : "Its signal never came up within its limits. Give it more time, a wider price range or a weaker signal."
  return (
    <EmptyState
      size="page"
      icon={<HistoryIcon />}
      title="It never traded"
      description={[words, ...missingWords(missing)].join(" ")}
    />
  )
}

const counted = (count: number, one: string, many: string): string =>
  `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`

/** How many runs came before this one, and what that many ask of it. */
function triesWords({ all }: BacktestResult, bar: TriesBar): string {
  const { tries, errors, margin, clears } = bar
  const before =
    tries === 1
      ? "No run came before this one."
      : `${counted(tries - 1, "run", "runs")} came before this one.`
  const asked = `After ${counted(tries, "try", "tries")} a result has to beat zero by ${decimal(errors, 2)} standard errors`
  if (margin === null)
    return `${before} ${asked}, and a single day cannot say how much that is.`
  return `${before} ${asked}: ${cents(margin, 2)} a contract here. This one ${clears ? "does" : all.net > 0 ? "does not" : "lost money"}.`
}

function Verdict({
  result,
  missing,
  bar,
}: {
  result: BacktestResult
  missing?: MissingEvents
  bar?: TriesBar
}) {
  const { all, verdict, tried, neededT, reaction, locked, unfilled } = result
  // Green would promise more than a lucky run can keep.
  const direction =
    verdict === "promising" || verdict === "loses" ? directionOf(all.net) : null
  return (
    <section
      aria-label="Result"
      className="relative isolate grid gap-x-12 gap-y-7 overflow-hidden rounded-xl border bg-card p-5 md:p-7 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]"
    >
      <CroppedMark className="-top-[42%] -right-[8%] h-[180%] text-muted" />
      <div>
        <p className="eyebrow text-sm">Made per contract, after fees</p>
        <p
          className={cn(
            "mt-4 flex items-baseline gap-2.5 text-[clamp(3rem,14cqi,5rem)] leading-none display",
            direction && DIRECTION_TEXT[direction]
          )}
        >
          {direction && (
            <DirectionMark direction={direction} className="size-[0.4em]" />
          )}
          <span>
            {signedCentsValue(all.net, 2)}
            <span className="text-[0.6em]">¢</span>
          </span>
        </p>
        <p className="mt-3 text-muted-foreground">
          {hasMargin(all)
            ? `Give or take ${cents(all.margin, 2)}, going by ${all.days} days`
            : "From a single day, so it can be far off"}
        </p>
        {bar && bar.margin !== null && (
          <p className="mt-1 text-ui text-muted-foreground">
            Has to beat {cents(bar.margin, 2)} after{" "}
            {counted(bar.tries, "try", "tries")}
          </p>
        )}
      </div>
      <div className="grid content-between gap-7">
        <div>
          <ReasonText
            about="backtest"
            reason={verdict}
            className="max-w-[60ch] [&>p:first-child]:text-xl [&>p:first-child]:tracking-tight"
          />
          <p className="mt-2 max-w-[60ch] text-ui text-muted-foreground">
            Evidence score {decimal(all.t, 1)}.{" "}
            {bar
              ? triesWords(result, bar)
              : `After trying ${counted(tried, "rule", "rules")}, anything under ${decimal(neededT, 1)} can be luck.`}{" "}
            {locked
              ? "This was the one look at the locked weeks."
              : "The newest weeks are locked and not part of this."}
          </p>
          {[...ignoredWords(result.ignored), ...missingWords(missing)].map(
            (text) => (
              <p key={text} className="mt-2 max-w-[60ch] text-ui">
                {text}
              </p>
            )
          )}
        </div>
        <StatRow>
          <StatTile
            label="Total"
            value={signedDollars(all.pnl)}
            direction={directionOf(all.pnl)}
            note={`Fees ${dollars(all.fees)}`}
          />
          <StatTile
            label="Trades"
            value={all.trades.toLocaleString("en-US")}
            note={`On ${all.days} ${all.days === 1 ? "day" : "days"}${unfilled > 0 ? `, ${unfilled.toLocaleString("en-US")} orders never filled` : ""}`}
          />
          <StatTile
            label="Won"
            value={percent(all.winRate)}
            note={`Paid ${cents(all.avgPaid)} on average`}
          />
          <StatTile
            label="Worst drop"
            value={signedDollars(-all.maxDrawdown)}
            note={
              <>
                Worst day{" "}
                <span className="whitespace-nowrap">
                  {signedDollars(all.worstDay)}
                </span>
              </>
            }
          />
          <StatTile
            label="Delay"
            value={delay(reaction.delayMs)}
            note="Between the signal and the order"
          />
        </StatRow>
      </div>
    </section>
  )
}

/** The trades of one day share its luck, so one day alone says nothing about how far off its average is. */
const hasMargin = ({ days }: BacktestStats): boolean => days > 1

interface Slice {
  name: string
  stats: BacktestStats
}

/** "2026-10" as "Oct 2026", without a time zone moving it into another month. */
const monthName = (month: string): string => {
  const [year = 0, number = 1] = month.split("-").map(Number)
  return `${dayOfYear(Date.UTC(year, number - 1, 15)).slice(0, 3)} ${year}`
}
const minutes = (seconds: number) => Math.round((seconds / 60) * 10) / 10

function Breakdown({ result }: { result: BacktestResult }) {
  const groups: { title: string; slices: Slice[] }[] = [
    {
      title: "First half against second",
      slices: [
        { name: "First half", stats: result.firstHalf },
        { name: "Second half", stats: result.secondHalf },
      ],
    },
    {
      title: "By price paid",
      slices: result.byPrice.map(({ from, to, stats }) => ({
        name: `${centsValue(from)} to ${centsValue(to)}¢`,
        stats,
      })),
    },
    {
      title: "By time left",
      slices: result.bySecondsLeft.map(({ from, to, stats }) => ({
        name: `${minutes(from)} to ${minutes(to)} min`,
        stats,
      })),
    },
    {
      title: "By month",
      slices: result.byMonth.map(({ month, stats }) => ({
        name: monthName(month),
        stats,
      })),
    },
  ]
  return (
    <Panel
      title="Does it hold up?"
      description="A real edge shows in most slices, not in one"
    >
      <div className="grid gap-x-10 gap-y-8 @2xl/panel:grid-cols-2">
        {groups.map(({ title, slices }) => (
          <div key={title}>
            <h3 className="mb-3 text-ui font-medium text-soft">{title}</h3>
            <DataTable
              caption={title}
              columns={SLICE_COLUMNS}
              rows={slices}
              keyOf={({ name }) => name}
            />
          </div>
        ))}
      </div>
    </Panel>
  )
}

const SLICE_COLUMNS: Column<Slice>[] = [
  { head: "Part", cell: ({ name }) => name },
  {
    head: "Trades",
    numeric: true,
    cell: ({ stats }) => stats.trades.toLocaleString("en-US"),
  },
  {
    head: "Each",
    numeric: true,
    cell: ({ stats }) =>
      stats.trades === 0 ? (
        "–"
      ) : (
        <span>
          <span
            className={cn(
              "font-medium",
              DIRECTION_TEXT[directionOf(stats.net)]
            )}
          >
            {signedCents(stats.net, 2)}
          </span>{" "}
          <span className="text-muted-foreground">
            {hasMargin(stats) ? `± ${centsValue(stats.margin, 2)}` : "one day"}
          </span>
        </span>
      ),
  },
]

function Trades({ result: { trades, all } }: { result: BacktestResult }) {
  const latest = trades.slice(-LATEST_TRADES).reverse()
  return (
    <Panel
      title="Trades"
      description={
        latest.length > 0
          ? `The last ${latest.length} of ${all.trades.toLocaleString("en-US")}`
          : undefined
      }
    >
      {latest.length === 0 ? (
        <EmptyState
          size="small"
          title="No single trades"
          description="This result was saved without them."
        />
      ) : (
        <DataTable
          caption="Trades, newest first"
          rows={latest}
          // A rule that offers both sides can buy both in the same moment.
          keyOf={({ ticker, side, entryTs }) => `${ticker}@${entryTs}-${side}`}
          columns={[
            {
              head: "Contract",
              cell: ({ ticker, entryTs }) => (
                <span className="whitespace-nowrap">
                  {tickerName(ticker)}
                  <span className="block text-xs font-normal text-muted-foreground">
                    {dayOfYear(entryTs)}, {timeOfDay(entryTs)}
                  </span>
                </span>
              ),
            },
            {
              head: "Bought",
              cell: ({ side, entryPrice }) => (
                <span className="whitespace-nowrap">
                  {sideWord(side)} at {cents(entryPrice)}
                </span>
              ),
            },
            {
              head: "Out at",
              cell: ({ exit, exitPrice }) => (
                <span>
                  {cents(exitPrice)}
                  <span className="block text-xs text-muted-foreground">
                    {EXIT_WORDS[exit]}
                  </span>
                </span>
              ),
              wideOnly: true,
            },
            {
              head: "Made",
              numeric: true,
              cell: ({ pnl }) => (
                <span
                  className={cn(
                    "font-medium",
                    DIRECTION_TEXT[directionOf(pnl)]
                  )}
                >
                  {signedDollars(pnl)}
                </span>
              ),
            },
          ]}
        />
      )}
    </Panel>
  )
}

/** A rule spelled out, so its owner can check that it says what they meant. */
export function RuleSummary({ rule }: { rule: BacktestResult["rule"] }) {
  return (
    <dl className="divide-y rounded-xl border bg-card px-4 text-ui">
      {ruleInWords(rule).parts.map(({ label, text }) => (
        <div key={label} className="grid grid-cols-[6rem_1fr] gap-3 py-2.5">
          <dt className="text-muted-foreground">{label}</dt>
          <dd>{text}</dd>
        </div>
      ))}
    </dl>
  )
}

function Trials({ trials }: { trials: readonly TriedRun[] }) {
  if (trials.length === 0)
    return (
      <EmptyState
        size="small"
        title="None yet"
        description="Every test is counted here, the bad ones too."
      />
    )
  return (
    <ol className="divide-y border-y">
      {trials.map(({ id, ts, rule, outcome, locked, missing }) => (
        <li key={id} className="flex items-baseline gap-4 py-3">
          <div className="min-w-0 flex-1">
            <p className="text-ui leading-snug">{describeRule(rule)}</p>
            <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
              {dayOfYear(ts)},{" "}
              {outcome
                ? BACKTEST_WORDS[outcome.verdict].title
                : "No result came back"}
              {missingCount(missing) && <span>{missingCount(missing)}</span>}
              {locked && <Badge variant="outline">Locked weeks</Badge>}
            </p>
          </div>
          <p
            className={cn(
              "figure font-medium whitespace-nowrap",
              !outcome || outcome.stats.trades === 0
                ? "text-muted-foreground"
                : DIRECTION_TEXT[directionOf(outcome.stats.net)]
            )}
          >
            {!outcome
              ? "No result"
              : outcome.stats.trades === 0
                ? "No trades"
                : signedCents(outcome.stats.net, 2)}
          </p>
        </li>
      ))}
    </ol>
  )
}

export function BacktestHeader() {
  return (
    <PageHeader
      title="Backtest"
      description="Try a rule on past contracts before it touches money."
    />
  )
}

export function BacktestSkeleton() {
  return (
    <div role="status" aria-label="Loading" className="grid gap-10">
      <Skeleton className="h-64 rounded-xl" />
      <div className={COLUMNS}>
        <Skeleton className="h-80 rounded-xl" />
        <RowsSkeleton rows={7} />
      </div>
    </div>
  )
}
