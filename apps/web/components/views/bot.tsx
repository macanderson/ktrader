"use client"

import type { BotStatus, Order, StopDistance } from "@ktrader/core"
import {
  knowsMoney,
  knowsOpenEnds,
  moneyOf,
  runPnl,
  usesMoney,
} from "@ktrader/core/bot"
import { PAPER_RUN } from "@ktrader/core/go-live/paper-run"
import { accountValue } from "@ktrader/core/money"
import type { Qty } from "@ktrader/core/units"
import { Badge } from "@ktrader/ui/components/badge"
import { Button } from "@ktrader/ui/components/button"
import { Skeleton } from "@ktrader/ui/components/skeleton"
import { CroppedMark } from "@ktrader/ui/kit/brand"
import { directionOf } from "@ktrader/ui/kit/direction"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { EquityChart } from "@ktrader/ui/kit/equity-chart"
import { FeedDot } from "@ktrader/ui/kit/feed-badge"
import { SelectField } from "@ktrader/ui/kit/field"
import { Panel } from "@ktrader/ui/kit/panel"
import { ReasonText } from "@ktrader/ui/kit/reason-text"
import { StatRow, StatTile } from "@ktrader/ui/kit/stat-tile"
import {
  ago,
  cents,
  contracts,
  dayOfYear,
  dollars,
  signedDollars,
  timeOfDay,
  timeWithSeconds,
} from "@ktrader/ui/lib/format"
import { cn } from "@ktrader/ui/lib/utils"
import { sideWord, STOP_WORDS } from "@ktrader/ui/lib/words"
import {
  BotIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CircleDashedIcon,
} from "lucide-react"
import type { Route } from "next"

import {
  BotActions,
  ChangeLimits,
  ClearOrders,
  type SendCommand,
} from "@/app/bot/actions"
import type {
  BotHistory,
  BotReading,
  CommandList,
  LogCheck,
  OrderHistory,
  RunView,
} from "@/app/bot/api"
import { LIMIT_FIELDS, limitWords, NO_LIMIT } from "@/app/bot/limits"
import { settingsNow, sizingWords } from "@/app/bot/money"
import { ChangePaperRun } from "@/app/bot/paper-run"
import { isArmed, keepsPaperRun, paperRunOf } from "@/app/bot/reading"
import { ChangeSettings } from "@/app/bot/settings"
import {
  armedWords,
  askedWords,
  checkWords,
  commandWords,
  headline,
  limitChangeWords,
  logWords,
  MODE_WORDS,
  momentWords,
  OLD_BOT,
  OLD_FOR_PAPER_RUN,
  ORDER_WORDS,
  PAPER_RUN_STATES,
  PAPER_RUN_TERMS,
  paperRunWords,
  priceWords,
  type Reported,
  strategyNow,
  updateCommand,
} from "@/app/bot/words"
import { DataTable } from "@/components/data-table"
import { Problems } from "@/components/held-back"
import { MoreLink } from "@/components/more-link"
import { PageHeader } from "@/components/page-header"
import { RuleSummary } from "@/components/views/backtest"
import { BotRecord } from "@/components/views/bot-record"
import { RowsSkeleton } from "@/components/views/now"
import { tickerName, tradeWords } from "@/lib/records"

export interface BotData {
  /** The bot's commands and its last status. */
  reading: BotReading
  /** Orders, the signal log and the commands so far. Null until they have been read. */
  history: BotHistory | null
  /** Why the history could not be read. Null when it was, or while it is on its way. */
  historyProblem: string | null
  /** The last chain check of the signal log. Null until one has been made. */
  check: LogCheck | null
}

/** What the page can be asked to do. The view itself changes nothing. */
export interface BotHandlers {
  onCommand: SendCommand
  /** Reads the whole signal log again and proves its chain. */
  onCheck: () => void
  /** Lists the orders of another run. */
  onRun: (runId: string) => void
  /** Adds older orders of the run. */
  onOlder: () => void
}

export interface BotBusy {
  check: boolean
  older: boolean
  run: boolean
}

const COLUMNS =
  "grid gap-x-10 gap-y-10 xl:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]"

/** A part of the side column. */
const SIDE = "grid min-w-0 content-start gap-10 xl:col-start-2"

/**
 * Room that a list keeps from the start on a wide screen, so that a new line
 * moves nothing below it. A long list scrolls inside.
 */
const LIST_ROOM = "max-h-[36rem] overflow-y-auto lg:h-[30rem] lg:max-h-none"
/** Room for the heading row and three rows of a table. */
const TABLE_ROOM = "lg:min-h-[10.5rem]"
/** Room for the chart. */
const CHART_ROOM = "lg:min-h-64"

const NOT_BUSY: BotBusy = { check: false, older: false, run: false }

/** What the bot is doing, with whose money, and how much it may still lose. */
export function BotView({
  data,
  now,
  handlers,
  busy = NOT_BUSY,
  problems = [],
  empty,
  setup,
  liveLog,
}: {
  data: BotData | null
  /** The moment the page is looked at, by the clock of the server that read the status. */
  now: number
  handlers?: BotHandlers
  busy?: BotBusy
  /** What could not be read just now. */
  problems?: readonly string[]
  /** What to say when there is nothing to show. */
  empty?: { title: string; description: string; action?: React.ReactNode }
  setup?: React.ReactNode
  /** The bot's live log. It reads itself again while it is open. */
  liveLog?: React.ReactNode
}) {
  if (!data || !handlers)
    return (
      <div className={COLUMNS}>
        <EmptyState
          size="page"
          icon={<BotIcon />}
          {...(empty ?? {
            title: "No bot is running",
            description:
              "The bot is a separate program that trades what you have tested, on paper unless you decide otherwise. Its trades, its limits and its reasons for stopping show up here.",
            action: <MoreLink href="/backtest">Test a rule first</MoreLink>,
          })}
        />
        {setup}
      </div>
    )
  const { reading, history, check } = data
  const { status } = reading
  const orders = history?.orders ?? null
  const failed = history === null ? data.historyProblem : null
  return (
    <div className="grid gap-10">
      <Problems problems={problems} />
      <Status reading={reading} now={now} onCommand={handlers.onCommand} />
      {reading.side === "paper" && (
        <PaperRun reading={reading} now={now} onCommand={handlers.onCommand} />
      )}
      <Settings reading={reading} now={now} onCommand={handlers.onCommand} />
      <BotRecord record={history?.record ?? null} failed={failed} />
      <div className={cn(COLUMNS, "xl:grid-rows-[auto_1fr]")}>
        {/* First in the document, so that a phone shows it right below the status. On a wide screen it heads the side column. */}
        <div className={cn(SIDE, "xl:row-start-1")}>
          <Stops reading={reading} now={now} />
        </div>
        <div className="grid min-w-0 content-start gap-10 xl:col-start-1 xl:row-span-2 xl:row-start-1">
          <Profit orders={orders} failed={failed} />
          {status && (
            <Open status={status}>
              <ClearOrders
                reading={reading}
                now={now}
                onCommand={handlers.onCommand}
              />
            </Open>
          )}
          {liveLog}
          <Orders
            orders={orders}
            failed={failed}
            now={now}
            busy={busy}
            onRun={handlers.onRun}
            onOlder={handlers.onOlder}
          />
          <SignalLog
            history={history}
            failed={failed}
            check={check}
            written={status?.signals.seq ?? null}
            isChecking={busy.check}
            onCheck={handlers.onCheck}
          />
        </div>
        <div className={cn(SIDE, "xl:row-start-2")}>
          <Limits reading={reading} now={now} onCommand={handlers.onCommand} />
          <Strategy reading={reading} />
          <Commands commands={history?.commands ?? null} failed={failed} />
        </div>
      </div>
    </div>
  )
}

/* Status */

function Status({
  reading,
  now,
  onCommand,
}: {
  reading: BotReading
  now: number
  onCommand: SendCommand
}) {
  const { status, control } = reading
  if (!status)
    return (
      <section
        aria-label="Bot status"
        className="relative isolate grid gap-7 overflow-hidden rounded-xl border bg-card p-5 md:p-7"
      >
        <CroppedMark className="-top-[42%] -right-[8%] h-[180%] text-muted" />
        <div>
          <Badge variant="outline" className="h-6 px-2.5">
            {MODE_WORDS[control.mode]}
          </Badge>
          <p className="mt-5 flex items-center gap-4 text-[clamp(2.25rem,8vw,3.5rem)] headline leading-none">
            <FeedDot state="connecting" className="size-4 border-[3px]" />
            No bot yet
          </p>
          <div className="mt-5 grid max-w-[62ch] gap-2 text-soft">
            <p>{noStatusWords(reading)}</p>
            {reading.side === "real" ? (
              <RealMoneySteps commit={reading.commit} />
            ) : (
              <p>
                <code className="font-mono text-ui">docs/bot-on-aws.md</code>{" "}
                puts it on a server. On your own computer, start it with{" "}
                <code className="font-mono text-ui">
                  pnpm --filter bot start
                </code>
                . It needs the same file storage as this app. Then it shows up
                here within half a minute.
              </p>
            )}
            {!reading.permission.ok && control.revision > 0 && (
              <p>{reading.permission.reason}</p>
            )}
          </div>
        </div>
        <BotActions reading={reading} now={now} onCommand={onCommand} />
      </section>
    )
  const reported: Reported = { ...reading, status }
  const { word, dot, trouble, stop, lines } = headline(reported, now)
  const armed = armedWords(reading)
  const prices = priceWords(status, now)
  const { limits } = status
  return (
    <section
      aria-label="Bot status"
      className={cn(
        "relative isolate grid gap-7 overflow-hidden rounded-xl border bg-card p-5 md:p-7",
        trouble && "border-down-mark/50"
      )}
    >
      <CroppedMark className="-top-[42%] -right-[8%] h-[180%] text-muted" />
      <div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <Badge
            variant="outline"
            className={cn(
              "h-6 px-2.5",
              status.mode === "live" && "border-warn bg-warn-wash text-warn"
            )}
          >
            {MODE_WORDS[status.mode]}
          </Badge>
          <span className="text-ui text-muted-foreground tabular-nums">
            Last heard {ago(Math.max(0, now - status.heartbeatTs))}
          </span>
          <span className="text-ui text-muted-foreground tabular-nums">
            {armed}
          </span>
          {prices !== null && (
            <span className="text-ui text-muted-foreground tabular-nums">
              {prices}
            </span>
          )}
        </div>
        <p className="mt-5 flex items-center gap-4 text-[clamp(2.25rem,8vw,3.5rem)] headline leading-none">
          <FeedDot state={dot} className="size-4 border-[3px]" />
          {word}
        </p>
        <div className="mt-5 grid max-w-[62ch] gap-2 text-soft">
          {stop !== null && <ReasonText about="stop" reason={stop} />}
          {lines.map((line) => (
            <p key={line}>{line}</p>
          ))}
        </div>
      </div>
      <BotActions reading={reading} now={now} onCommand={onCommand} />
      <StatRow className="border-t pt-6">
        <StatTile
          label="Today"
          value={signedDollars(status.pnlToday)}
          direction={directionOf(status.pnlToday)}
          note={
            limits.maxDailyLoss === null
              ? "No limit on a day's loss"
              : `Stops for the day after losing ${dollars(limits.maxDailyLoss)}`
          }
        />
        <StatTile
          label="This run"
          value={signedDollars(runPnl(status))}
          direction={directionOf(runPnl(status))}
          note={`Fees ${dollars(status.feesTotal)}`}
        />
        <StatTile
          label="At risk"
          value={dollars(status.atRisk)}
          note={
            limits.maxOpenLoss === null
              ? "No limit"
              : `Of ${dollars(limits.maxOpenLoss)} allowed`
          }
        />
        <StatTile
          label="Account value"
          value={dollars(accountValue(status.cash, status.positions))}
          note={`${reading.side === "real" ? "Cash at Kalshi" : "Cash"} ${dollars(status.cash)}`}
        />
      </StatRow>
    </section>
  )
}

/** Why there is no status to show. */
function noStatusWords({ side, statusUnreachable }: BotReading): string {
  if (statusUnreachable)
    return "File storage did not answer, so the bot's status could not be read."
  return side === "real"
    ? "No bot has reported for real money yet. One that shows up on the paper side only is an older version."
    : "No bot has written a status to file storage yet. The bot is a separate program."
}

/** What the owner does once, on Kalshi and on the bot's server, before the bot can trade real money. */
function RealMoneySteps({ commit }: { commit: string | null }) {
  return (
    <ol className="grid list-decimal gap-2 pl-5">
      <li>
        Make a key on Kalshi that may trade, and store it for the bot&apos;s
        server. <code className="font-mono text-ui">docs/bot-on-aws.md</code>{" "}
        says how.
      </li>
      <li>
        Bring the bot up to date on its server:{" "}
        <code className="font-mono text-ui wrap-anywhere select-all">
          {updateCommand(commit)}
        </code>
      </li>
      <li>Come back here. The bot shows up within half a minute.</li>
    </ol>
  )
}

/* What is open */

function Open({
  status: { positions, openOrders },
  children,
}: {
  status: BotStatus
  /** What can be done about the waiting orders. */
  children: React.ReactNode
}) {
  const held = new Map(positions.map(({ ticker, qty }) => [ticker, qty]))
  return (
    <>
      <Panel title="Holding">
        <div className={TABLE_ROOM}>
          {positions.length === 0 ? (
            <EmptyState
              size="small"
              title="Nothing"
              description="No contract is open."
            />
          ) : (
            <DataTable
              caption="Open positions"
              rows={positions}
              keyOf={({ ticker }) => ticker}
              columns={[
                {
                  head: "Contract",
                  cell: ({ ticker }) => (
                    <span className="whitespace-nowrap">
                      {tickerName(ticker)}
                    </span>
                  ),
                },
                {
                  head: "Holds",
                  cell: ({ qty }) => (
                    <span className="font-medium whitespace-nowrap">
                      {contracts(Math.abs(qty))}{" "}
                      {sideWord(qty > 0 ? "yes" : "no")}
                    </span>
                  ),
                },
                {
                  head: "Paid",
                  numeric: true,
                  cell: ({ cost }) => dollars(cost),
                },
                {
                  head: "Fees",
                  numeric: true,
                  wideOnly: true,
                  cell: ({ fees }) => dollars(fees),
                },
              ]}
            />
          )}
        </div>
      </Panel>
      <Panel
        title="Waiting orders"
        description="Each expires within seconds unless the bot renews it"
      >
        <div className={TABLE_ROOM}>
          {openOrders.length === 0 ? (
            <EmptyState
              size="small"
              title="None"
              description="Nothing is waiting in the book."
            />
          ) : (
            <DataTable
              caption="Waiting orders"
              rows={openOrders}
              keyOf={({ clientId }) => clientId}
              columns={[
                {
                  head: "Contract",
                  cell: ({ ticker }) => (
                    <span className="whitespace-nowrap">
                      {tickerName(ticker)}
                    </span>
                  ),
                },
                {
                  head: "Order",
                  cell: (order) => (
                    <span className="whitespace-nowrap">
                      {orderLine(order, held.get(order.ticker) ?? 0)}
                    </span>
                  ),
                },
                {
                  head: "Filled",
                  numeric: true,
                  cell: ({ filledQty, qty }) =>
                    `${contracts(filledQty)} of ${contracts(qty)}`,
                },
                {
                  head: "Why",
                  wideOnly: true,
                  cell: ({ reason }) => reason,
                },
              ]}
            />
          )}
        </div>
        {children}
      </Panel>
    </>
  )
}

/** An order that may only close does. Otherwise an offer of YES closes when YES is held, a bid for it when NO is held. */
const closes = (
  { book, reduceOnly }: Pick<Order, "book" | "reduceOnly">,
  held: Qty
): boolean => reduceOnly || (book === "ask" ? held > 0 : held < 0)

function orderLine(order: Order, held: Qty): string {
  const { verb, side, price } = tradeWords(
    order.book,
    order.price,
    closes(order, held)
  )
  return `${verb} ${sideWord(side)} at ${cents(price)}`
}

/* History */

const NO_DATABASE = {
  title: "The database is not connected",
  description:
    "The bot keeps its orders and its profit over time in the database. Connect a Neon database to the project on Vercel, give the bot the same one, and deploy again.",
}

const NO_ANSWER = {
  title: "The database did not answer",
  description: "Load the page again in a moment.",
}

/** What stands in a panel until the history has been read, or when it could not be. */
function NotRead({
  failed,
  what,
  children,
}: {
  failed: string | null
  /** "the orders", "the signal log". */
  what: string
  children: React.ReactNode
}) {
  if (failed !== null)
    return (
      <EmptyState
        size="small"
        title={`${what.charAt(0).toUpperCase()}${what.slice(1)} could not be read`}
        description={failed}
      />
    )
  return (
    <div role="status" aria-label={`Loading ${what}`}>
      {children}
    </div>
  )
}

function Profit({
  orders,
  failed,
}: {
  orders: OrderHistory | null
  failed: string | null
}) {
  return (
    <Panel title="Profit" description="After fees, since the run began">
      <div className={CHART_ROOM}>
        {orders === null ? (
          <NotRead failed={failed} what="the profit">
            <Skeleton className="h-56 rounded-xl" />
          </NotRead>
        ) : orders.state === "no_database" ? (
          <EmptyState size="small" {...NO_DATABASE} />
        ) : orders.state === "unreachable" ? (
          <EmptyState size="small" {...NO_ANSWER} />
        ) : orders.equity.length > 0 ? (
          <EquityChart points={orders.equity} />
        ) : (
          <EmptyState
            size="small"
            title="Nothing yet"
            description="The line starts when a run does."
          />
        )}
      </div>
    </Panel>
  )
}

/** "Dec 28, 1:05 PM, paper money, still running". */
function runWords({ startedTs, endedTs, mode, stopReason }: RunView): string {
  const end =
    endedTs === null
      ? "still open"
      : stopReason
        ? STOP_WORDS[stopReason].title.toLowerCase()
        : "ended"
  return `${momentWords(startedTs)}, ${MODE_WORDS[mode].toLowerCase()}, ${end}`
}

/** One order of the history in two lines: what it was, and what became of it and why. */
function orderWords(order: Order): { title: string; detail: string } {
  const { verb, side, price } = tradeWords(
    order.book,
    order.price,
    order.reduceOnly
  )
  const filled =
    order.filledQty === 0
      ? "Nothing filled."
      : `${contracts(order.filledQty)} of ${contracts(order.qty)} filled${order.avgPrice === null ? "" : ` at a YES price of ${cents(order.avgPrice, 1)}`}, fee ${dollars(order.fees)}.`
  return {
    title: `${verb} ${contracts(order.qty)} ${sideWord(side)} at ${cents(price)}, ${tickerName(order.ticker)}`,
    detail: `${ORDER_WORDS[order.status]}. ${filled}${order.error ? ` ${order.error}` : ""}`,
  }
}

/** A moment in the first column of a list. The day is added when it is not today. */
function When({ ts, now }: { ts: number; now: number }) {
  const day = dayOfYear(ts)
  return (
    <time
      dateTime={new Date(ts).toISOString()}
      className="text-muted-foreground tabular-nums"
    >
      {timeOfDay(ts)}
      {day !== dayOfYear(now) && <span className="block text-xs">{day}</span>}
    </time>
  )
}

const LIST = "divide-y border-y"
const LINE =
  "grid grid-cols-[4.75rem_minmax(0,1fr)] items-baseline gap-x-3 py-2.5 text-ui"
/** The same with room for the seconds. */
const LOG_LINE =
  "grid grid-cols-[5.75rem_minmax(0,1fr)] items-baseline gap-x-3 py-2.5 text-ui"

function Orders({
  orders,
  failed,
  now,
  busy,
  onRun,
  onOlder,
}: {
  orders: OrderHistory | null
  failed: string | null
  now: number
  busy: BotBusy
  onRun: (runId: string) => void
  onOlder: () => void
}) {
  const ready = orders?.state === "ready" ? orders : null
  const run = ready?.runs.find(({ id }) => id === ready.runId)
  return (
    <Panel
      title="Orders"
      description="Every order of a run with its reason, newest first"
    >
      {ready && run && ready.runs.length > 1 && (
        <SelectField
          label="Run"
          value={run.id}
          disabled={busy.run}
          onChange={onRun}
          choices={ready.runs.map((each) => ({
            value: each.id,
            label: runWords(each),
          }))}
          className="mb-4 max-w-md"
        />
      )}
      {ready && run && ready.runs.length === 1 && (
        <p className="mb-3 text-ui text-muted-foreground">
          The run that started {runWords(run)}.
        </p>
      )}
      {run && run.limitChanges.length > 0 && (
        <section aria-label="Limit changes of the run" className="mb-4">
          <h3 className="mb-2 text-ui font-medium">Limit changes</h3>
          <ol className={LIST}>
            {limitChangeWords(run).map(({ ts, words }) => (
              <li key={ts} className={LINE}>
                <When ts={ts} now={now} />
                <p className="min-w-0">{words}</p>
              </li>
            ))}
          </ol>
        </section>
      )}
      <div
        role="group"
        aria-label="Orders of the run"
        tabIndex={0}
        className={LIST_ROOM}
      >
        {orders === null ? (
          <NotRead failed={failed} what="the orders">
            <RowsSkeleton rows={6} />
          </NotRead>
        ) : orders.state === "no_database" ? (
          <EmptyState size="small" {...NO_DATABASE} />
        ) : orders.state === "unreachable" ? (
          <EmptyState size="small" {...NO_ANSWER} />
        ) : orders.orders.length === 0 ? (
          <EmptyState
            size="small"
            title="No order yet"
            description={
              orders.runId === null
                ? "The bot has not started a run. Its orders are listed here from the first one on."
                : "This run has not sent an order."
            }
          />
        ) : (
          <>
            <ol className={LIST}>
              {orders.orders.map((order) => {
                const { title, detail } = orderWords(order)
                return (
                  <li key={order.clientId} className={LINE}>
                    <When ts={order.createdTs} now={now} />
                    <div className="min-w-0">
                      <p className="font-medium">{title}</p>
                      <p className="text-soft">Why: {order.reason}</p>
                      <p className="text-muted-foreground">{detail}</p>
                    </div>
                  </li>
                )
              })}
            </ol>
            {orders.older !== null && (
              <Button
                variant="outline"
                disabled={busy.older}
                onClick={onOlder}
                className="mt-3 touch-target"
              >
                {busy.older ? "Loading older orders" : "Show older orders"}
              </Button>
            )}
          </>
        )}
      </div>
    </Panel>
  )
}

function CheckResult({
  check,
  written,
  isChecking,
}: {
  check: LogCheck | null
  written: number | null
  isChecking: boolean
}) {
  if (check === null)
    return (
      <div
        // A check that is under way is one of the page's placeholders.
        role={isChecking ? "status" : undefined}
        className="flex gap-3 rounded-xl border bg-card p-4 text-ui"
      >
        <CircleDashedIcon
          aria-hidden="true"
          className="mt-0.5 size-4 shrink-0 text-muted-foreground"
        />
        <div>
          <p className="font-medium">
            {isChecking ? "Checking the chain" : "The chain is not checked yet"}
          </p>
          <p className="text-muted-foreground">
            Every line of the log names the one before it. The check reads them
            all and proves that none was changed, added or taken away.
          </p>
        </div>
      </div>
    )
  const { ok, title, detail } = checkWords(check, written)
  const Icon = ok ? CircleCheckIcon : CircleAlertIcon
  return (
    <div
      className={cn(
        "flex gap-3 rounded-xl border bg-card p-4 text-ui",
        !ok && "border-down-mark/50"
      )}
    >
      <Icon
        aria-hidden="true"
        className={cn("mt-0.5 size-4 shrink-0", ok ? "text-up" : "text-down")}
      />
      <div>
        <p className="font-medium">{title}</p>
        <p className="text-muted-foreground">{detail}</p>
      </div>
    </div>
  )
}

function SignalLog({
  history,
  failed,
  check,
  written,
  isChecking,
  onCheck,
}: {
  history: BotHistory | null
  failed: string | null
  check: LogCheck | null
  written: number | null
  isChecking: boolean
  onCheck: () => void
}) {
  const log = history?.log ?? null
  const costs = new Map(
    log?.state === "ready" ? log.costs.map((cost) => [cost.seq, cost]) : []
  )
  return (
    <Panel
      title="Signal log"
      description="What the bot saw and did, line by line, newest first"
      action={
        <Button
          variant="outline"
          disabled={isChecking}
          onClick={onCheck}
          className="touch-target"
        >
          {isChecking ? "Checking" : "Check the chain"}
        </Button>
      }
    >
      <div aria-live="polite" className="mb-4">
        <CheckResult check={check} written={written} isChecking={isChecking} />
      </div>
      <div
        role="group"
        aria-label="Lines of the signal log"
        tabIndex={0}
        className={LIST_ROOM}
      >
        {log === null ? (
          <NotRead failed={failed} what="the signal log">
            <RowsSkeleton rows={6} />
          </NotRead>
        ) : log.state === "unreachable" ? (
          <EmptyState
            size="small"
            title="The signal log could not be read"
            description="File storage did not answer. Load the page again in a moment."
          />
        ) : log.entries.length === 0 ? (
          <EmptyState
            size="small"
            title="Nothing yet"
            description="Every signal, order, fill and stop is written down here, and the price one, three and five minutes after each signal."
          />
        ) : (
          <ol className={LIST}>
            {log.entries.map((entry) => {
              const { title, detail } = logWords(entry, costs.get(entry.seq))
              return (
                <li key={entry.seq} className={LOG_LINE}>
                  <div>
                    <time
                      dateTime={new Date(entry.line.ts).toISOString()}
                      className="block text-muted-foreground tabular-nums"
                    >
                      {timeWithSeconds(entry.line.ts)}
                    </time>
                    <span className="text-xs text-muted-foreground tabular-nums">
                      Line {entry.seq.toLocaleString("en-US")}
                    </span>
                  </div>
                  <div className="min-w-0">
                    <p className="font-medium">{title}</p>
                    <p className="text-muted-foreground">{detail}</p>
                  </div>
                </li>
              )
            })}
          </ol>
        )}
      </div>
    </Panel>
  )
}

/* Stops, limits, rule, commands */

const STOP_NAMES: Record<StopDistance["stop"], string> = {
  daily_loss: "Loss in a day",
  total_loss: "Loss in the whole run",
  drawdown: "Fall from the best point",
}

const ROWS = "divide-y rounded-xl border bg-card px-4 text-ui"

function Stops({ reading, now }: { reading: BotReading; now: number }) {
  const { stops, control, permission } = reading
  const { armedUntil } = control
  const until = ((): string => {
    if (armedUntil === null)
      return isArmed(control, now) ? "Until you stop it" : "None"
    if (permission.ok) return `Ends ${momentWords(armedUntil)}`
    return armedUntil > 0 && armedUntil <= now
      ? `Ran out ${momentWords(armedUntil)}`
      : "None"
  })()
  return (
    <Panel
      title="Distance to each stop"
      description="What the run may still lose before the bot stops itself"
    >
      {stops === null ? (
        <EmptyState
          size="small"
          title="Not known yet"
          description="The distances are counted from the bot's own books, and no bot has reported."
        />
      ) : (
        <dl className={ROWS}>
          {stops.map(({ stop, limit, left }) => (
            <div
              key={stop}
              className="flex items-baseline justify-between gap-4 py-2.5"
            >
              <dt className="text-muted-foreground">{STOP_NAMES[stop]}</dt>
              <dd className="text-right">
                <span className="figure font-medium">
                  {left > 0 ? `${dollars(left)} left` : "Reached"}
                </span>
                <span className="block text-xs text-muted-foreground tabular-nums">
                  Limit {dollars(limit)}
                </span>
              </dd>
            </div>
          ))}
          <div className="flex items-baseline justify-between gap-4 py-2.5">
            <dt className="text-muted-foreground">Permission to trade</dt>
            <dd className="text-right font-medium tabular-nums">{until}</dd>
          </div>
        </dl>
      )}
    </Panel>
  )
}

/** What an older bot cannot do, and the command that brings it up to date. */
function OldBot({
  problem,
  commit,
}: {
  problem: string
  commit: string | null
}) {
  return (
    <div className="grid gap-3">
      <Problems problems={[problem]} />
      <div className="grid gap-2 rounded-xl border bg-card p-4 text-ui">
        <code className="font-mono wrap-anywhere select-all">
          {updateCommand(commit)}
        </code>
        {commit === null && (
          <p className="text-muted-foreground">
            Put the full hash of a commit on main in place of {"<commit>"}.
          </p>
        )}
      </div>
    </div>
  )
}

/**
 * The 90-day paper run: how it stands against its two lines, or how to start it.
 * Nothing where it cannot be started: on an exchange, without a bot, and with
 * one so old that the trading settings ask for the update already.
 */
function PaperRun({
  reading,
  now,
  onCommand,
}: {
  reading: BotReading
  now: number
  onCommand: SendCommand
}) {
  const { control, controlProblem, status } = reading
  const run = paperRunOf(reading, now)
  const canStart =
    control.mode === "paper" &&
    controlProblem !== "unreachable" &&
    status !== null &&
    knowsMoney(status)
  if (run === null && !canStart) return null
  const change = (
    <ChangePaperRun
      reading={reading}
      now={now}
      isOn={run !== null}
      onCommand={onCommand}
    />
  )
  const card = "grid gap-6 rounded-xl border bg-card p-5 md:p-7"
  const words = "grid max-w-[62ch] gap-2 text-ui text-muted-foreground"
  return (
    <Panel
      title="90-day paper run"
      description="One frozen rule, one paper account, and two lines that do not move"
    >
      {run !== null ? (
        <div className={card}>
          <StatRow>
            <StatTile
              label="90-day run"
              value={PAPER_RUN_STATES[run.state]}
              note={
                run.state === "running"
                  ? `${run.daysLeft} of ${PAPER_RUN.days} days left`
                  : null
              }
            />
            <StatTile
              label="Profit"
              value={run.isOpen ? signedDollars(run.profit) : null}
              direction={directionOf(run.profit)}
              note={
                run.toPass > 0
                  ? `${dollars(run.toPass)} short of the ${dollars(PAPER_RUN.passProfit, 0)} it needs at the end`
                  : `Above the ${dollars(PAPER_RUN.passProfit, 0)} it needs at the end`
              }
            />
            <StatTile
              label="Below its best point"
              value={run.isOpen ? dollars(run.fall) : null}
              note={`${dollars(run.toStop)} left before it stops at ${dollars(PAPER_RUN.stopFall, 0)}`}
            />
          </StatRow>
          <div className={words}>
            {paperRunWords(run, reading).map((line) => (
              <p key={line}>{line}</p>
            ))}
          </div>
          {change}
        </div>
      ) : keepsPaperRun(reading) ? (
        <div className={card}>
          <div className={words}>
            <p>{PAPER_RUN_TERMS}</p>
          </div>
          {change}
        </div>
      ) : (
        <OldBot problem={OLD_FOR_PAPER_RUN} commit={reading.commit} />
      )}
    </Panel>
  )
}

/** How the bot sizes its trades and, on paper, its account. Nothing for a plan whose rule names the size itself. */
function Settings({
  reading,
  now,
  onCommand,
}: {
  reading: BotReading
  now: number
  onCommand: SendCommand
}) {
  if (!usesMoney(reading.control)) return null
  const { money } = settingsNow(reading)
  const size = sizingWords(money.sizing)
  const isKnown = knowsMoney(reading.status)
  return (
    <Panel
      title="Trading settings"
      description="Yours to change. Only the strategy is fixed"
      action={
        isKnown && (
          <ChangeSettings reading={reading} now={now} onCommand={onCommand} />
        )
      }
    >
      {isKnown ? (
        <div className="grid gap-4 rounded-xl border bg-card p-5 md:p-7">
          <StatRow>
            {/* With real money the account is the one at Kalshi. */}
            {reading.side === "paper" && (
              <StatTile
                label="Account started with"
                value={dollars(money.bankroll)}
              />
            )}
            <StatTile label="Trade size" value={size.value} note={size.note} />
            <StatTile
              label="Smallest trade"
              value={money.minTrade === 0 ? "None" : dollars(money.minTrade)}
            />
            <StatTile
              label="Largest trade"
              value={
                money.maxTrade === null ? "No cap" : dollars(money.maxTrade)
              }
            />
          </StatRow>
          {reading.control.money === null && (
            <p className="text-xs text-muted-foreground">
              These apply from the next time you arm the bot.
            </p>
          )}
        </div>
      ) : (
        <OldBot problem={OLD_BOT} commit={reading.commit} />
      )}
    </Panel>
  )
}

function Limits({
  reading,
  now,
  onCommand,
}: {
  reading: BotReading
  now: number
  onCommand: SendCommand
}) {
  const { status, control } = reading
  const inForce = status?.limits ?? control.limits
  // An older bot has ceilings of its own.
  const isAlone =
    knowsOpenEnds(status) ||
    ((status?.mode ?? control.mode) === "paper" && knowsMoney(status))
  const isFixed = paperRunOf(reading, now) !== null
  return (
    <Panel
      title="Limits"
      description={
        isFixed
          ? "Fixed for the 90-day run"
          : isAlone
            ? "What the bot goes by: your limits and no others"
            : "What the bot goes by: the stricter of yours and its own ceilings"
      }
      action={
        // Where the trading settings count, the limits are part of them.
        isFixed || (usesMoney(control) && knowsMoney(status)) ? undefined : (
          <ChangeLimits reading={reading} now={now} onCommand={onCommand} />
        )
      }
    >
      <dl className={ROWS}>
        {LIMIT_FIELDS.map((field) => {
          const value = inForce[field.key]
          const asked = askedWords(reading, field)
          return (
            <div
              key={field.key}
              className="flex items-baseline justify-between gap-4 py-2.5"
            >
              <dt className="text-muted-foreground">{field.label}</dt>
              <dd className="text-right">
                <span className="figure font-medium">
                  {value === null ? NO_LIMIT : limitWords(field, value)}
                </span>
                {asked !== null && (
                  <span className="block text-xs text-muted-foreground tabular-nums">
                    {asked}
                  </span>
                )}
              </dd>
            </div>
          )
        })}
      </dl>
    </Panel>
  )
}

/** The strategy version that this bot trades. Another one is assigned on the Strategies page. */
function Strategy({ reading }: { reading: BotReading }) {
  const { control, status, checksum, planProblem } = reading
  const { plan } = control
  const { name, note, isChosen, running: other } = strategyNow(reading)
  const about = (
    <div className="grid gap-1 rounded-xl border bg-card p-4">
      <p className="font-medium">{name}</p>
      {note !== null && <p className="text-ui text-muted-foreground">{note}</p>}
      {!isChosen && (
        <p className="text-ui text-muted-foreground">
          Nothing is assigned yet, so the first arm takes this one.
        </p>
      )}
      {other !== null && (
        <p className="text-ui font-medium text-warn">
          The run under way still trades another one: {other}. The bot changes
          over at its next look.
        </p>
      )}
    </div>
  )
  const more = <MoreLink href={"/strategies" as Route}>All strategies</MoreLink>
  if (!plan)
    return (
      <Panel title="Strategy" action={more}>
        {about}
      </Panel>
    )
  const running = status?.rule ?? null
  return (
    <Panel title="Strategy" action={more}>
      <div className="grid gap-3">
        {planProblem !== null && <Problems problems={[planProblem]} />}
        {about}
        <RuleSummary rule={plan.rule} />
        {moneyOf(control) !== null && knowsMoney(status) && (
          <p className="text-ui text-muted-foreground">
            The size in this rule is not used. Your trading settings pick the
            size of each trade.
          </p>
        )}
        <dl className={ROWS}>
          <div className="grid gap-1 py-2.5">
            <dt className="text-muted-foreground">Checksum</dt>
            <dd className="font-mono text-xs break-all">{checksum}</dd>
          </div>
          <div className="flex items-baseline justify-between gap-4 py-2.5">
            <dt className="text-muted-foreground">Counts as proof</dt>
            <dd className="font-medium">
              {plan.counted ? "Yes, the rule is frozen" : "No"}
            </dd>
          </div>
          {running !== null && running.checksum !== checksum && (
            <div className="grid gap-1 py-2.5">
              <dt className="text-muted-foreground">
                The run under way trades another rule
              </dt>
              <dd className="font-mono text-xs break-all">
                {running.checksum}
              </dd>
            </div>
          )}
        </dl>
        <p className="text-xs text-muted-foreground">
          The checksum names exactly what the rule decides. A rule with another
          checksum is another rule.
        </p>
      </div>
    </Panel>
  )
}

function Commands({
  commands,
  failed,
}: {
  commands: CommandList | null
  failed: string | null
}) {
  return (
    <Panel
      title="Commands"
      description="Everything the bot was told from this page, newest first"
    >
      {commands === null ? (
        <NotRead failed={failed} what="the commands">
          <RowsSkeleton rows={3} />
        </NotRead>
      ) : commands.state === "unreachable" ? (
        <EmptyState
          size="small"
          title="The list could not be read"
          description="File storage did not answer. Load the page again in a moment."
        />
      ) : commands.state === "damaged" ? (
        <EmptyState
          size="small"
          title="The list cannot be read"
          description={`"${commands.name}" in file storage is damaged. Until it is repaired or moved away, the bot cannot be armed and its limits cannot be changed. Disarm and stop still work.`}
        />
      ) : commands.entries.length === 0 ? (
        <EmptyState
          size="small"
          title="None yet"
          description="Arm, disarm, stop and new limits are written down here before they are carried out."
        />
      ) : (
        <ol className={LIST}>
          {commands.entries.map((entry) => {
            const { title, detail } = commandWords(entry)
            return (
              <li
                key={entry.id}
                className="grid grid-cols-[6.5rem_minmax(0,1fr)] items-baseline gap-x-3 py-2.5 text-ui"
              >
                <time
                  dateTime={new Date(entry.ts).toISOString()}
                  className="text-muted-foreground tabular-nums"
                >
                  {dayOfYear(entry.ts)}
                  <span className="block">{timeOfDay(entry.ts)}</span>
                </time>
                <div className="min-w-0">
                  <p className="font-medium">{title}</p>
                  <p className="text-muted-foreground">{detail}</p>
                </div>
              </li>
            )
          })}
        </ol>
      )}
    </Panel>
  )
}

export function BotHeader({
  action,
}: {
  /** The switch between the two bots. */
  action?: React.ReactNode
}) {
  return (
    <PageHeader
      title="Bot"
      description="Trades by itself, with the money and the limits you set."
      action={action}
    />
  )
}

export function BotSkeleton() {
  return (
    <div role="status" aria-label="Loading the bot" className="grid gap-10">
      <Skeleton className="h-72 rounded-xl" />
      <div className={COLUMNS}>
        <Skeleton className="h-72 rounded-xl" />
        <RowsSkeleton rows={9} />
      </div>
    </div>
  )
}
