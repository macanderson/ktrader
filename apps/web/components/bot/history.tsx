"use client"

import type { Order } from "@ktrader/core"
import { contractsText, isSaleOrder } from "@ktrader/core/orders"
import type { ContractChoice } from "@ktrader/kalshi/contract-choice"
import { Button } from "@ktrader/ui/components/button"
import { Skeleton } from "@ktrader/ui/components/skeleton"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { EquityChart } from "@ktrader/ui/kit/equity-chart"
import { Explain } from "@ktrader/ui/kit/explain"
import { SelectField } from "@ktrader/ui/kit/field"
import { Panel } from "@ktrader/ui/kit/panel"
import {
  cents,
  dayOfYear,
  timeOfDay,
  timeWithSeconds,
} from "@ktrader/ui/lib/format"
import { cn } from "@ktrader/ui/lib/utils"
import { STOP_WORDS } from "@ktrader/ui/lib/words"
import {
  CircleAlertIcon,
  CircleCheckIcon,
  CircleDashedIcon,
} from "lucide-react"
import type {
  BotHistory,
  BotReading,
  CommandList,
  LogCheck,
  OrderHistory,
  RunView,
} from "@/app/bot/api"
import { paidDollars } from "@/app/bot/small-money"
import { nightFacts } from "@/app/bot/night-words"
import { EndedPaperRuns } from "@/app/bot/paper-runs"
import {
  checkWords,
  commandWords,
  limitChangeWords,
  logWords,
  MODE_WORDS,
  momentWords,
  ORDER_WORDS,
  priceWords,
  watchWords,
} from "@/app/bot/words"
import { BooksPanel } from "@/components/views/bot-books"
import { BotRecord } from "@/components/views/bot-record"
import { SpeedPanel } from "@/components/views/bot-speed"
import { TurnsPanel } from "@/components/views/bot-turns"
import { RowsSkeleton } from "@/components/rows-skeleton"
import { sideOn, tickerName, tradeWords } from "@/lib/records"
import type { BotBusy, BotData, BotHandlers } from "./data"

const COLUMNS =
  "grid gap-x-10 gap-y-10 xl:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]"

/**
 * Room that a list keeps from the start on a wide screen, so that a new line
 * moves nothing below it. A long list scrolls inside.
 */
const LIST_ROOM = "max-h-[36rem] overflow-y-auto lg:h-[30rem] lg:max-h-none"
/** Room for the chart. */
const CHART_ROOM = "lg:min-h-64"

/** Everything that is over: results, orders and what was written down. */
export function HistoryTab({
  data: { reading, history, check },
  choice,
  failed,
  now,
  busy,
  handlers,
  liveLog,
  report,
}: {
  data: BotData
  /** The contracts that the history is about. */
  choice: ContractChoice
  failed: string | null
  now: number
  busy: BotBusy
  handlers: BotHandlers
  liveLog: React.ReactNode
  report: React.ReactNode
}) {
  const orders = history?.orders ?? null
  return (
    <div className="grid gap-10">
      {report}
      <BotRecord
        record={history?.record ?? null}
        own={history?.own ?? null}
        failed={failed}
        choice={choice}
      />
      <BooksPanel books={history?.books} side={reading.side} failed={failed} />
      <EndedPaperRuns status={reading.status} />
      <Profit orders={orders} failed={failed} />
      <Workings status={reading.status} now={now} />
      <div className={COLUMNS}>
        <div className="grid min-w-0 content-start gap-10">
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
            written={reading.status?.signals.seq ?? null}
            isChecking={busy.check}
            onCheck={handlers.onCheck}
          />
        </div>
        <div className="grid min-w-0 content-start gap-10">
          {liveLog}
          <Commands commands={history?.commands ?? null} failed={failed} />
        </div>
      </div>
    </div>
  )
}

/** How the bot itself has been working: what it reads, what it let go and how fast it is. */
function Workings({
  status,
  now,
}: {
  status: BotReading["status"]
  now: number
}) {
  if (status === null) return null
  const facts = [
    priceWords(status, now),
    ...watchWords(status, now),
    ...nightFacts(status, now),
  ].filter((fact) => fact !== null)
  return (
    <>
      <ul
        aria-label="What the bot reads"
        className="flex flex-wrap gap-x-5 gap-y-1 rounded-xl border px-4 py-3 text-ui text-soft tabular-nums"
      >
        {facts.map((fact) => (
          <li key={fact}>{fact}</li>
        ))}
      </ul>
      <TurnsPanel counts={status.counts} />
      <SpeedPanel
        speed={status.speed}
        counts={status.counts}
        clockGapMs={status.clockGapMs}
      />
    </>
  )
}

/* History */

const NO_DATABASE = {
  title: "The database is not connected",
  description:
    "The bot keeps its orders and its profit over time in the database. Set DATABASE_URL on the server, give the bot the same database, and restart the server.",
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
  const run =
    orders?.state === "ready"
      ? orders.runs.find(({ id }) => id === orders.runId)
      : undefined
  return (
    <Panel
      title="Profit"
      fact={run && `Started ${runWords(run)}`}
      explain="What one run made, in dollars after fees."
    >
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
    isSaleOrder(order)
  )
  const filled =
    order.filledQty === 0
      ? "Nothing filled."
      : `${contractsText(order.filledQty)} of ${contractsText(order.qty)} filled${order.avgPrice === null ? "" : ` at a YES price of ${cents(order.avgPrice, 1)}`}, fee ${paidDollars(order.fees)}.`
  return {
    title: `${verb} ${contractsText(order.qty)} ${sideOn(order.ticker, side)} at ${cents(price)}, ${tickerName(order.ticker)}`,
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
      fact={
        run && ready?.runs.length === 1 && `The run started ${runWords(run)}`
      }
      explain="Every order of a run with its reason, newest first."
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
  onCheck,
}: {
  check: LogCheck | null
  written: number | null
  isChecking: boolean
  onCheck: BotHandlers["onCheck"]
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
        <p className="font-medium">
          {isChecking ? "Checking the chain" : "The chain is not checked yet"}
        </p>
      </div>
    )
  const { ok, title, detail, open } = checkWords(check, written)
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
        <div className="flex items-center gap-1">
          <p className="font-medium">{title}</p>
          {ok && <Explain about="the check">{detail}</Explain>}
        </div>
        {(!ok || open !== null) && (
          <p className="text-muted-foreground">{ok ? open : detail}</p>
        )}
        {check.checkpoint !== null && (
          <Button
            variant="outline"
            size="sm"
            disabled={isChecking}
            onClick={() => {
              onCheck("start")
            }}
            className="mt-3 touch-target"
          >
            Check every line
          </Button>
        )}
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
  onCheck: BotHandlers["onCheck"]
}) {
  const log = history?.log ?? null
  const costs = new Map(
    log?.state === "ready" ? log.costs.map((cost) => [cost.seq, cost]) : []
  )
  return (
    <Panel
      title="Signal log"
      explain={
        <>
          <p>What the bot saw and did, line by line, newest first.</p>
          <p>
            Every line names the one before it. The check reads the lines and
            proves that none was changed, added or taken away.
          </p>
        </>
      }
      action={
        <Button
          variant="outline"
          disabled={isChecking}
          onClick={() => {
            onCheck("checkpoint")
          }}
          className="touch-target"
        >
          {isChecking ? "Checking" : "Check the chain"}
        </Button>
      }
    >
      <div aria-live="polite" className="mb-4">
        <CheckResult
          check={check}
          written={written}
          isChecking={isChecking}
          onCheck={onCheck}
        />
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
      explain="Everything the bot was told from this page, newest first."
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
          description={`"${commands.name}" in file storage is damaged. Until it is repaired or moved away, the bot cannot be started and its settings cannot be changed. A stop still works.`}
        />
      ) : commands.entries.length === 0 ? (
        <EmptyState
          size="small"
          title="None yet"
          description="Every start, stop and change is written down here before it is carried out."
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
