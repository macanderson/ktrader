"use client"

import type {
  BotControl,
  BotEvent,
  BotState,
  BotStatus,
  EquityPoint,
  Order,
  OrderStatus,
  RiskLimits,
  RunMode,
} from "@ktrader/core"
import type { Qty } from "@ktrader/core/units"
import { Badge } from "@ktrader/ui/components/badge"
import { Skeleton } from "@ktrader/ui/components/skeleton"
import {
  DIRECTION_TEXT,
  directionOf,
  DirectionMark,
} from "@ktrader/ui/kit/direction"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { EquityChart } from "@ktrader/ui/kit/equity-chart"
import { FeedDot } from "@ktrader/ui/kit/feed-badge"
import { Panel } from "@ktrader/ui/kit/panel"
import { ReasonText } from "@ktrader/ui/kit/reason-text"
import { StatRow, StatTile } from "@ktrader/ui/kit/stat-tile"
import type { FeedState } from "@ktrader/ui/lib/contract"
import {
  ago,
  cents,
  contracts,
  dayOfYear,
  delay,
  dollars,
  signedDollars,
  timeOfDay,
} from "@ktrader/ui/lib/format"
import { cn } from "@ktrader/ui/lib/utils"
import { sideWord } from "@ktrader/ui/lib/words"
import { BotIcon } from "lucide-react"

import { DataTable } from "@/components/data-table"
import { useClock } from "@/components/live-provider"
import { MoreLink } from "@/components/more-link"
import { PageHeader } from "@/components/page-header"
import { Playbook, type PlaybookData } from "@/components/playbook"
import { RuleSummary } from "@/components/views/backtest"
import { RowsSkeleton } from "@/components/views/now"
import { tickerName, tradeWords } from "@/lib/records"

export interface BotData {
  status: BotStatus
  /** What the owner allowed. */
  control: Pick<BotControl, "plan" | "armedUntil">
  /** Only while the plan is the playbook, and null until the first pick. */
  playbook: PlaybookData | null
  /** Newest first. */
  events: BotEvent[]
  equity: EquityPoint[]
}

const COLUMNS =
  "grid gap-x-10 gap-y-10 xl:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]"

/** The bot writes a sign of life every few seconds. Silence this long means nobody is there. */
const SILENCE_MS = 30_000

const MODE_WORDS: Record<RunMode, string> = {
  paper: "Paper money",
  demo: "Kalshi's demo",
  live: "Real money",
}

const STATE_WORDS: Record<BotState, { word: string; dot: FeedState }> = {
  off: { word: "Off", dot: "connecting" },
  starting: { word: "Starting", dot: "connecting" },
  running: { word: "Running", dot: "live" },
  stopping: { word: "Stopping", dot: "delayed" },
  halted: { word: "Stopped itself", dot: "down" },
}

/** What the bot is doing, with whose money, and how much it may still lose. */
export function BotView({
  data,
  setup,
}: {
  data: BotData | null
  setup?: React.ReactNode
}) {
  if (!data)
    return (
      <div className={COLUMNS}>
        <EmptyState
          size="page"
          icon={<BotIcon />}
          title="No bot is running"
          description="The bot is a separate program that trades what you have tested, on paper unless you decide otherwise. Its trades, its limits and its reasons for stopping show up here."
          action={<MoreLink href="/backtest">Test a rule first</MoreLink>}
        />
        {setup}
      </div>
    )
  const { status, control, playbook, events, equity } = data
  return (
    <div className="grid gap-10">
      <Status status={status} armedUntil={control.armedUntil} />
      <div className={COLUMNS}>
        <div className="grid min-w-0 content-start gap-10">
          <Panel title="Profit" description="After fees, since the run began">
            {equity.length > 0 ? (
              <EquityChart points={equity} />
            ) : (
              <EmptyState
                size="small"
                title="Nothing settled yet"
                description="The line starts with the first finished trade."
              />
            )}
          </Panel>
          <Open status={status} />
          <Log events={events} />
        </div>
        <div className="grid min-w-0 content-start gap-10">
          <Panel
            title="Limits"
            description="The lower of these and the bot's own ceilings applies"
          >
            <Limits limits={status.limits} />
          </Panel>
          <Plan plan={control.plan} playbook={playbook} />
        </div>
      </div>
    </div>
  )
}

function Plan({
  plan,
  playbook,
}: {
  plan: BotControl["plan"]
  playbook: PlaybookData | null
}) {
  if (plan?.kind === "playbook")
    return (
      <Panel
        title="The playbook"
        description="Before each window at most one rule may trade: the one with the best outlook, once it is very likely to make money. Trust is that chance."
      >
        {playbook ? (
          <Playbook playbook={playbook} />
        ) : (
          <EmptyState
            size="small"
            title="No pick yet"
            description="The first one is made before the next window opens."
          />
        )}
      </Panel>
    )
  return (
    <Panel title="The rule it trades">
      {plan ? (
        <RuleSummary rule={plan.rule} />
      ) : (
        <EmptyState
          size="small"
          title="No rule chosen"
          description="Without one the bot watches and does nothing."
        />
      )}
    </Panel>
  )
}

/** What a silent bot means for the money. It may have traded since its last sign of life. */
function silenceWords({ mode, state }: BotStatus): string {
  if (state === "off") return "Its program is not running, so nothing trades."
  if (mode === "paper")
    return "It was trading with paper money, so nothing real is at stake."
  return `Waiting orders expire within seconds, but whatever it holds stays open until the result. Look at your ${mode === "demo" ? "demo account" : "account on Kalshi"}.`
}

function Status({
  status,
  armedUntil,
}: {
  status: BotStatus
  armedUntil: number
}) {
  const now = useClock()
  const { mode, state, stopReason, note, heartbeatTs, limits } = status
  const silence = now === null ? 0 : now - heartbeatTs
  const offline = silence > SILENCE_MS
  const { word, dot } = STATE_WORDS[state]
  // A bot that was switched off is allowed to be silent.
  const trouble = state === "halted" || (offline && state !== "off")
  const mayTrade = !offline && (state === "starting" || state === "running")
  return (
    <section
      aria-label="Bot status"
      className={cn(
        "grid gap-7 rounded-3xl border bg-card p-5 md:p-7",
        trouble && "border-down-mark/50"
      )}
    >
      <div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <Badge
            variant="outline"
            className={cn(
              "h-6 px-2.5",
              mode === "live" && "border-warn bg-warn-wash text-warn"
            )}
          >
            {MODE_WORDS[mode]}
          </Badge>
          {now !== null && (
            <span className="text-ui text-muted-foreground tabular-nums">
              Last heard {ago(silence)}
            </span>
          )}
          {mayTrade && now !== null && armedUntil > now && (
            <span className="text-ui text-muted-foreground tabular-nums">
              May trade until {dayOfYear(armedUntil)}, {timeOfDay(armedUntil)}
            </span>
          )}
        </div>
        <p className="mt-5 flex items-center gap-4 text-[clamp(2.25rem,8vw,3.5rem)] leading-none font-bold tracking-[-0.035em]">
          <FeedDot
            state={!offline ? dot : trouble ? "down" : "connecting"}
            className="size-4 border-[3px]"
          />
          {offline ? "Offline" : word}
        </p>
        <div className="mt-5 grid max-w-[62ch] gap-2 text-soft">
          {stopReason ? (
            <ReasonText about="stop" reason={stopReason} />
          ) : (
            <p>{offline ? `The last thing it said was “${word}”.` : note}</p>
          )}
          {offline && <p>{silenceWords(status)}</p>}
        </div>
      </div>
      <StatRow className="border-t pt-6">
        <StatTile
          label="Today"
          value={signedDollars(status.pnlToday)}
          direction={directionOf(status.pnlToday)}
          note={`Stops for the day after losing ${dollars(limits.maxDailyLoss)}`}
        />
        <StatTile
          label="This run"
          value={signedDollars(status.pnlTotal)}
          direction={directionOf(status.pnlTotal)}
          note={`Fees ${dollars(status.feesTotal)}`}
        />
        <StatTile
          label="At risk"
          value={dollars(status.atRisk)}
          note={`Of ${dollars(limits.maxOpenLoss)} allowed`}
        />
        <StatTile label="Cash" value={dollars(status.cash)} />
      </StatRow>
    </section>
  )
}

function Open({ status: { positions, openOrders } }: { status: BotStatus }) {
  const held = new Map(positions.map(({ ticker, qty }) => [ticker, qty]))
  return (
    <>
      <Panel title="Holding">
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
      </Panel>
      <Panel
        title="Waiting orders"
        description="Each expires within seconds unless the bot renews it"
      >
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
      </Panel>
    </>
  )
}

/** An offer of YES closes when YES is held, a bid for it when NO is held. */
const closes = ({ book }: Pick<Order, "book">, held: Qty): boolean =>
  book === "ask" ? held > 0 : held < 0

function orderLine(order: Order, held: Qty): string {
  const { verb, side, price } = tradeWords(
    order.book,
    order.price,
    closes(order, held)
  )
  return `${verb} ${sideWord(side)} at ${cents(price)}`
}

const ORDER_WORDS: Record<OrderStatus, string> = {
  pending: "Sending",
  resting: "Waiting",
  filled: "Filled",
  canceled: "Canceled",
  rejected: "Refused by Kalshi",
  unknown: "No answer",
}

function eventLine(event: BotEvent): { title: string; detail: string } {
  switch (event.type) {
    case "state":
      return { title: STATE_WORDS[event.state].word, detail: event.note }
    case "order": {
      const { order } = event
      return {
        title: `${ORDER_WORDS[order.status]}: ${order.book === "bid" ? "bid for" : "offer of"} YES at ${cents(order.price)}`,
        detail: `${contracts(order.qty)} of ${tickerName(order.ticker)}. ${order.error ?? order.reason}`,
      }
    }
    case "fill": {
      const { ticker, qty, price, fee } = event.fill
      return {
        title: `Traded ${contracts(qty)} of ${tickerName(ticker)}`,
        detail: `YES price ${cents(price)}, fee ${dollars(fee)}`,
      }
    }
    case "refused":
      return {
        title: "Order held back by a limit",
        detail: `${tickerName(event.ticker)}. ${event.reason}`,
      }
    case "settled":
      return { title: "Settled", detail: tickerName(event.ticker) }
  }
}

function Log({ events }: { events: readonly BotEvent[] }) {
  return (
    <Panel title="What happened" description="Newest first">
      {events.length === 0 ? (
        <EmptyState
          size="small"
          title="Nothing yet"
          description="Every order, fill and refusal is written down here."
        />
      ) : (
        <ol className="divide-y border-y">
          {events.map((event, i) => {
            const { title, detail } = eventLine(event)
            return (
              <li
                key={`${event.ts}-${event.type}-${i}`}
                className="grid grid-cols-[4.75rem_1fr_auto] items-baseline gap-x-3 py-2.5 text-ui"
              >
                <time
                  dateTime={new Date(event.ts).toISOString()}
                  className="text-muted-foreground tabular-nums"
                >
                  {timeOfDay(event.ts)}
                </time>
                <div className="min-w-0">
                  <p className="font-medium">{title}</p>
                  <p className="text-muted-foreground">{detail}</p>
                </div>
                {event.type === "settled" && (
                  <p
                    className={cn(
                      "flex items-baseline gap-1.5 figure font-medium",
                      DIRECTION_TEXT[directionOf(event.pnl)]
                    )}
                  >
                    <DirectionMark direction={directionOf(event.pnl)} />
                    {signedDollars(event.pnl)}
                  </p>
                )}
              </li>
            )
          })}
        </ol>
      )}
    </Panel>
  )
}

function Limits({ limits }: { limits: RiskLimits }) {
  const rows: [name: string, value: string][] = [
    [
      "Contracts in one order",
      limits.maxOrderContracts.toLocaleString("en-US"),
    ],
    ["Loss on one contract", dollars(limits.maxMarketLoss)],
    ["Loss on everything open", dollars(limits.maxOpenLoss)],
    ["Loss in a day", dollars(limits.maxDailyLoss)],
    ["Loss in the whole run", dollars(limits.maxTotalLoss)],
    ["Fall from the best point", dollars(limits.maxDrawdown)],
    ["Waiting orders", limits.maxOpenOrders.toLocaleString("en-US")],
    ["Orders a minute", limits.maxOrdersPerMinute.toLocaleString("en-US")],
    ["Oldest price to act on", delay(limits.maxQuoteAgeMs)],
    ["Stops buying before the close", delay(limits.minSecondsToClose * 1000)],
  ]
  return (
    <dl className="divide-y rounded-2xl border bg-card px-4 text-ui">
      {rows.map(([name, value]) => (
        <div
          key={name}
          className="flex items-baseline justify-between gap-4 py-2.5"
        >
          <dt className="text-muted-foreground">{name}</dt>
          <dd className="figure font-medium">{value}</dd>
        </div>
      ))}
    </dl>
  )
}

export function BotHeader() {
  return (
    <PageHeader
      title="Bot"
      description="Trades by itself, inside limits it cannot change."
    />
  )
}

export function BotSkeleton() {
  return (
    <div role="status" aria-label="Loading the bot" className="grid gap-10">
      <Skeleton className="h-72 rounded-3xl" />
      <div className={COLUMNS}>
        <Skeleton className="h-72 rounded-2xl" />
        <RowsSkeleton rows={9} />
      </div>
    </div>
  )
}
