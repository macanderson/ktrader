import type {
  BacktestResult,
  BacktestStats,
  DatasetInfo,
  ExitReason,
  Rule,
  TrialRecord,
} from "@ktrader/core"
import type { KScores, RunMoney } from "@ktrader/core/account"
import { describeRule, ruleInWords } from "@ktrader/core/rules/describe"
import type { TriesBar } from "@ktrader/core/tries"
import { Badge } from "@ktrader/ui/components/badge"
import { Button } from "@ktrader/ui/components/button"
import { Skeleton } from "@ktrader/ui/components/skeleton"
import { CroppedMark } from "@ktrader/ui/kit/brand"
import {
  DIRECTION_TEXT,
  directionOf,
  DirectionMark,
} from "@ktrader/ui/kit/direction"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { EquityChart } from "@ktrader/ui/kit/equity-chart"
import { Explain } from "@ktrader/ui/kit/explain"
import { Panel } from "@ktrader/ui/kit/panel"
import { StatRow, StatTile } from "@ktrader/ui/kit/stat-tile"
import {
  became,
  betweenEach,
  cents,
  centsValue,
  dayOfYear,
  decimal,
  delay,
  eachDollars,
  fullDate,
  percent,
  perContract,
  rangeEach,
  signedDollars,
  signedEachDollars,
  timeOfDay,
} from "@ktrader/ui/lib/format"
import { cn } from "@ktrader/ui/lib/utils"
import { BACKTEST_WORDS, sideWord } from "@ktrader/ui/lib/words"
import { HistoryIcon } from "lucide-react"

import { ResultBasis } from "@/app/backtest/basis"
import {
  MoneyHero,
  MoneyNotes,
  MoneyOverTime,
  MoneyTiles,
  monthName,
  StrategyHeading,
} from "@/app/backtest/money-result"
import { type Column, DataTable } from "@/components/data-table"
import { PageHeader } from "@/components/page-header"
import { KScoresView } from "@/components/strategy-results/k-scores"
import {
  endsWords,
  projectionWords,
} from "@/components/strategy-results/projection-words"
import { RowsSkeleton } from "@/components/rows-skeleton"
import { ignoredWords } from "@/lib/backtest/calendar"
import type { MissingEvents } from "@/lib/backtest/api"
import {
  daysReadWords,
  missingCount,
  missingWords,
} from "@/lib/backtest/missing"
import type { StrategyName } from "@/lib/backtest/results"
import { bidsWords, moneyMeaning, strategyOf } from "@/lib/backtest/results"
import { tickerName } from "@/lib/records"

export interface BacktestData {
  dataset: Pick<DatasetInfo, "title" | "from" | "to"> & {
    /** The days of the run in words, when they are not all of the dataset. */
    days?: string
  }
  /** The UTC days that the run was tested on, oldest first, as "2026-11-30". */
  daysRead?: readonly string[]
  result: BacktestResult
  /** Which strategy the result belongs to. Worked out from the rule alone when it is left out. */
  strategy?: StrategyName
  /** Whether the newest days of this data are locked. They are when it is left out. */
  hasLocked?: boolean
  /** Why the result has no money in it, in words for the owner. */
  noMoney?: string
  /** That the sum of money is too large, because no sizes of real order books held it down. */
  sizesLeftOut?: string
  /** Why the test covers fewer days than were picked, in words for the owner. */
  fewerDays?: string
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
  /** The server ran it or is at it, so its result can be opened. */
  onServer?: true
  /** Null while the run is at work, in another tab or on the server, and for one that broke off. Nobody can tell them apart here. */
  outcome:
    | (Pick<TrialRecord, "stats" | "verdict"> & {
        /** What it made of a sum of money, when that was worked out. */
        account?: RunMoney
      })
    | null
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
  onOpen,
  trading,
  checks,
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
  /** Shows the result of a run on the server. Null while another test is under way. */
  onOpen?: ((run: string) => void) | null
  /** Who trades the strategy of the result, and the buttons that put it on duty. Right below the answer. */
  trading?: React.ReactNode
  /** Harder tests of the same result. They stand right below the money. */
  checks?: React.ReactNode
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
        fact={
          tried.count > LATEST_TRIALS &&
          `The newest ${LATEST_TRIALS} of ${tried.count.toLocaleString("en-US")}`
        }
        explain="Every run counts, because the more are tried, the easier it is to get lucky."
      >
        <Trials trials={tried.list.slice(0, LATEST_TRIALS)} onOpen={onOpen} />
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
  const { account } = result
  const traded = result.all.trades > 0
  const period = `${dataset.title}, ${dataset.days ?? `${fullDate(dataset.from)} to ${fullDate(dataset.to)}`}`
  return (
    <div className="grid gap-10">
      {controls}
      {traded && (
        <Verdict
          result={result}
          bar={bar}
          strategy={data.strategy ?? strategyOf(result.rule)}
          missing={missing}
          daysRead={data.daysRead ?? []}
          noMoney={data.noMoney}
          sizesLeftOut={data.sizesLeftOut}
          fewerDays={data.fewerDays}
          hasLocked={data.hasLocked}
        />
      )}
      {traded && trading}
      <div className={cn(COLUMNS, "xl:grid-rows-[auto_1fr]")}>
        {traded ? (
          <div className="grid min-w-0 content-start gap-10">
            {account ? (
              <MoneyOverTime account={account} period={period} />
            ) : (
              <Panel title="Profit over time, after fees" fact={period}>
                <div className="grid items-start gap-x-8 gap-y-5 @3xl/panel:grid-cols-[minmax(0,1fr)_17rem]">
                  <EquityChart points={result.equity} table={false} />
                  <EquityTable points={result.equity} />
                </div>
              </Panel>
            )}
            {checks}
            <OneContract result={result} hasBar={bar !== undefined} />
            <Breakdown result={result} />
          </div>
        ) : (
          <NeverTraded
            unfilled={result.unfilled}
            missed={result.missed}
            missing={missing}
            daysRead={daysReadWords(data.daysRead ?? [], missing)}
            fewerDays={data.fewerDays}
          />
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
  missed = 0,
  missing,
  daysRead,
  fewerDays,
}: {
  unfilled: number
  missed?: number
  missing?: MissingEvents
  daysRead: string | null
  fewerDays?: string
}) {
  const words =
    unfilled > 0
      ? `It left ${counted(unfilled, "order", "orders")} waiting, and nobody took one. Offer a better price, or buy at once.`
      : missed > 0
        ? `It sent ${counted(missed, "order", "orders")}, and by the time ${missed === 1 ? "it" : "they"} arrived the price had gone past the limit. Let the rule pay more above the price it saw.`
        : "Its signal never came up within its limits. Give it more time, a wider price range or a weaker signal."
  return (
    <EmptyState
      size="page"
      icon={<HistoryIcon />}
      title="It never traded"
      description={[
        words,
        ...(daysRead ? [daysRead] : []),
        ...(fewerDays ? [fewerDays] : []),
        ...missingWords(missing),
      ].join(" ")}
    />
  )
}

const counted = (count: number, one: string, many: string): string =>
  `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`

/** The answer: which strategy, what the money became and how sure that is. */
function Verdict({
  result,
  bar,
  strategy,
  missing,
  daysRead,
  noMoney,
  sizesLeftOut,
  fewerDays,
  hasLocked = true,
}: {
  result: BacktestResult
  /** What the tries on this data ask of the result. */
  bar?: TriesBar
  strategy: StrategyName
  noMoney?: string
  sizesLeftOut?: string
  fewerDays?: string
  hasLocked?: boolean
  missing?: MissingEvents
  /** `BacktestData.daysRead`. */
  daysRead: readonly string[]
}) {
  const { all, account, verdict, locked } = result
  const isSure = verdict === "promising" || verdict === "loses"
  const leftOut = [
    ...(!locked && hasLocked
      ? ["The newest weeks are locked and not part of this."]
      : []),
    ...ignoredWords(result.ignored),
    ...missingWords(missing),
  ]
  return (
    <section
      aria-label="Result"
      className="relative isolate grid grid-cols-[minmax(0,1fr)] gap-x-12 gap-y-7 overflow-hidden rounded-xl border bg-card p-5 md:p-7 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]"
    >
      <CroppedMark className="-top-[42%] -right-[8%] h-[180%] text-muted" />
      <StrategyHeading strategy={strategy} />
      {account?.kScores && (
        <div className="lg:col-span-full">
          <KScoresView scores={account.kScores} />
        </div>
      )}
      {account ? (
        <MoneyHero account={account} isSure={isSure} />
      ) : (
        <ContractHero all={all} isSure={isSure} />
      )}
      <div className="grid content-between gap-7">
        <div>
          <p className="text-xl font-semibold tracking-tight">
            {BACKTEST_WORDS[verdict].title}
          </p>
          <p className="mt-1 max-w-[60ch]">{moneyMeaning(result, bar)}</p>
          {[
            ...(locked ? ["This was the one look at the locked weeks."] : []),
            ...(fewerDays ? [fewerDays] : []),
            ...(noMoney ? [noMoney] : []),
            ...(account && sizesLeftOut ? [sizesLeftOut] : []),
          ].map((text) => (
            <p key={text} className="mt-2 max-w-[60ch] text-ui">
              {text}
            </p>
          ))}
          {leftOut.length > 0 && (
            <div className="mt-2 flex items-center gap-1 text-ui text-muted-foreground">
              <p>What this test leaves out</p>
              <Explain about="what this test leaves out" isLong>
                {leftOut.map((text) => (
                  <p key={text}>{text}</p>
                ))}
              </Explain>
            </div>
          )}
        </div>
        {account && account.trades > 0 && <MoneyTiles account={account} />}
      </div>
      {(bar !== undefined || daysRead.length > 0) && (
        <div className="border-t pt-5 lg:col-span-full">
          <ResultBasis
            daysRead={daysRead}
            missing={missing}
            all={all}
            bar={bar}
            verdict={verdict}
          />
        </div>
      )}
      {account && (
        <div className="border-t pt-5 lg:col-span-full">
          <MoneyNotes account={account} />
        </div>
      )}
    </section>
  )
}

/** For a result without an account: what one contract made. */
function ContractHero({
  all,
  isSure,
}: {
  all: BacktestStats
  /** Whether the number may carry its colour. Green would promise more than a lucky run can keep. */
  isSure: boolean
}) {
  const direction = isSure ? directionOf(all.net) : null
  return (
    <div>
      <p className="eyebrow text-sm">Made on one contract, after fees</p>
      <p
        className={cn(
          "mt-4 flex items-baseline gap-2.5 text-[clamp(2.75rem,13cqi,4.5rem)] leading-none display",
          direction && DIRECTION_TEXT[direction]
        )}
      >
        {direction && (
          <DirectionMark direction={direction} className="size-[0.4em]" />
        )}
        <span>{signedEachDollars(all.net)}</span>
      </p>
      <p className="mt-3 text-muted-foreground">
        {hasMargin(all)
          ? `Going by ${all.days} days, the average lies ${betweenEach(all.net, all.margin)}, 95% sure`
          : "From a single day, so it can be far off"}
      </p>
    </div>
  )
}

/** The rule on one contract at a time: the numbers that do not depend on the money. */
function OneContract({
  result,
  hasBar,
}: {
  result: BacktestResult
  /** Whether `ResultBasis` says what the tries ask of it. */
  hasBar: boolean
}) {
  const { all, reaction, tried, neededT, unfilled } = result
  const bids = bidsWords(result)
  return (
    <Panel
      title="On one contract"
      explain={
        <>
          <p>
            The same whatever you start with, so rules can be compared by it.
          </p>
          {!hasBar && (
            <p>
              Evidence score {decimal(all.t, 1)}. After trying{" "}
              {counted(tried, "rule", "rules")}, anything under{" "}
              {decimal(neededT, 1)} can be luck.
            </p>
          )}
          {bids !== null && <p>{bids}</p>}
        </>
      }
    >
      <StatRow>
        <StatTile
          label="Made each"
          value={signedEachDollars(all.net)}
          direction={directionOf(all.net)}
          note={
            hasMargin(all)
              ? `95% sure: ${rangeEach(all.net, all.margin)}`
              : "One day only, so it can be far off"
          }
        />
        <StatTile
          label="Won"
          value={percent(all.winRate)}
          note={`Paid ${eachDollars(all.avgPaid)} on average`}
        />
        <StatTile
          label="Trades"
          value={all.trades.toLocaleString("en-US")}
          note={`On ${counted(all.days, "day", "days")}${unfilled > 0 ? `, ${counted(unfilled, "order", "orders")} never filled` : ""}`}
        />
        <StatTile
          label="Delay"
          value={delay(reaction.delayMs)}
          explain="The time between the signal and the order."
        />
      </StatRow>
    </Panel>
  )
}

/** The trades of one day share its luck, so one day alone says nothing about how far off its average is. */
const hasMargin = ({ days }: BacktestStats): boolean => days > 1

interface Slice {
  name: string
  stats: BacktestStats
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
      explain="A real edge shows in most slices, not in one. The small numbers are where the average can lie, 95% sure."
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
    head: "Made each",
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
            {signedEachDollars(stats.net)}
          </span>
          <span className="block text-xs text-muted-foreground">
            {hasMargin(stats)
              ? rangeEach(stats.net, stats.margin)
              : "One day only"}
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
      fact={
        latest.length > 0 &&
        `The last ${latest.length} of ${all.trades.toLocaleString("en-US")}, at the size in the rule`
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

function Trials({
  trials,
  onOpen,
}: {
  trials: readonly TriedRun[]
  onOpen?: ((run: string) => void) | null
}) {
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
      {trials.map(({ id, ts, rule, outcome, locked, missing, onServer }) => (
        <li key={id} className="grid grid-cols-1 gap-1 py-3">
          <div className="flex items-baseline gap-4">
            <div className="min-w-0 flex-1">
              <TriedName rule={rule} />
              <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                {dayOfYear(ts)},{" "}
                {outcome
                  ? BACKTEST_WORDS[outcome.verdict].title
                  : "No result so far"}
                {outcome?.account && outcome.stats.trades > 0 && (
                  <span>{perContract(outcome.stats.net)}</span>
                )}
                {missingCount(missing) && <span>{missingCount(missing)}</span>}
                {locked && <Badge variant="outline">Locked weeks</Badge>}
              </p>
            </div>
            <div
              className={cn(
                "text-right figure font-medium whitespace-nowrap",
                !outcome || outcome.stats.trades === 0
                  ? "text-muted-foreground"
                  : DIRECTION_TEXT[
                      directionOf(
                        outcome.account
                          ? outcome.account.end - outcome.account.start
                          : outcome.stats.net
                      )
                    ]
              )}
            >
              {!outcome
                ? "No result"
                : outcome.stats.trades === 0
                  ? "No trades"
                  : outcome.account
                    ? became(outcome.account.start, outcome.account.end)
                    : perContract(outcome.stats.net)}
            </div>
          </div>
          {outcome?.account && outcome.stats.trades > 0 && (
            <TriedRange scores={outcome.account.kScores ?? null} />
          )}
          {onServer && onOpen !== undefined && (
            <Button
              size="sm"
              variant="outline"
              className="mt-1 justify-self-start touch-target"
              disabled={onOpen === null}
              aria-label={`Open the result of ${dayOfYear(ts)}, ${timeOfDay(ts)}`}
              onClick={() => onOpen?.(id)}
            >
              Open
            </Button>
          )}
        </li>
      ))}
    </ol>
  )
}

/**
 * Where the replays of a test ended, on a line of its own below the name and the sum. It is a
 * whole sentence: in the cell of the sum, which never breaks, it leaves the name no room.
 */
function TriedRange({ scores }: { scores: KScores | null }) {
  if (scores === null)
    return <p className="text-xs text-muted-foreground">No range</p>
  const { inside, source } = projectionWords(scores)
  return (
    <div className="flex items-start gap-1 text-xs text-muted-foreground tabular-nums">
      <p className="min-w-0 text-pretty">{endsWords(scores)}</p>
      <Explain about="this range" isLong>
        <p>{inside}</p>
        {source !== null && <p>{source}</p>}
      </Explain>
    </div>
  )
}

/** The strategy by its name where the rule is one. A rule without a name is told by the start of what it does. The icon has the whole rule. */
function TriedName({ rule }: { rule: Rule }) {
  const { title, version } = strategyOf(rule)
  const does = describeRule(rule)
  return (
    <div className="flex items-start gap-1">
      {version ? (
        <p className="text-ui font-medium">{title}</p>
      ) : (
        <p className="line-clamp-2 min-w-0 text-ui leading-snug">{does}</p>
      )}
      <Explain about={version ? title : "this rule"}>{does}</Explain>
    </div>
  )
}

export function BacktestHeader() {
  return (
    <PageHeader
      title="Backtest"
      explain="Try a rule on past contracts before it touches money."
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
