"use client"

import {
  type ContractChoice,
  EVERY_CONTRACT,
} from "@ktrader/kalshi/contract-choice"
import { Skeleton } from "@ktrader/ui/components/skeleton"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { Segmented } from "@ktrader/ui/kit/segmented"
import { BotIcon, ChevronLeftIcon } from "lucide-react"
import Link from "next/link"
import { ClearOrders } from "@/app/bot/actions"
import { PickAccount } from "@/app/bot/pick-account"
import { NewVersion, VersionPanel } from "@/app/bot/release-notice"
import { type Tab, TABS } from "@/app/bot/tabs"
import { Problems } from "@/components/held-back"
import { MoreLink } from "@/components/more-link"
import { PageHeader } from "@/components/page-header"
import { RowsSkeleton } from "@/components/rows-skeleton"
import type { PositionMarks } from "@/app/bot/marks"
import type { BotBusy, BotData, BotHandlers } from "@/components/bot/data"
import { ContractChoiceBar } from "@/components/contract-choice"
import { HistoryTab } from "@/components/bot/history"
import { LiveViewProvider } from "@/components/bot/live-view"
import { OpenTrades } from "@/components/bot/open-trades"
import {
  BuyAlertSwitch,
  Limits,
  MeasuredEdge,
  PaperRun,
  Settings,
  Stops,
  Strategy,
} from "@/components/bot/settings"
import { Status } from "@/components/bot/status"
import { RunTab } from "@/components/bot/run-view"
import { Traded } from "@/components/bot/traded"
import { OnTheList } from "@/components/bots/manage"

const COLUMNS =
  "grid gap-x-10 gap-y-10 xl:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]"

const NOT_BUSY: BotBusy = { check: false, older: false, run: false }

/** One bot: what its run made against the tests, what it does right now, what is over, and its settings. */
export function BotView({
  data,
  now,
  tab = "run",
  onTab,
  askedRun = null,
  onAskedRun,
  choice = EVERY_CONTRACT,
  onChoice,
  handlers,
  busy = NOT_BUSY,
  problems = [],
  empty,
  setup,
  liveLog,
  report,
  watch,
  marks = null,
}: {
  data: BotData | null
  /** The moment the page is looked at, by the clock of the server that read the status. */
  now: number
  /** The part of the page that is open. */
  tab?: Tab
  onTab?: (tab: Tab) => void
  /** The run that the address names. Null for the newest. */
  askedRun?: string | null
  onAskedRun?: (run: string | null) => void
  /** The contracts that the run and the history are narrowed to. */
  choice?: ContractChoice
  onChoice?: (choice: ContractChoice) => void
  handlers?: BotHandlers
  busy?: BotBusy
  /** What could not be read just now. */
  problems?: readonly string[]
  /** What to say when there is nothing to show. */
  empty?: { title: string; description: string; action?: React.ReactNode }
  setup?: React.ReactNode
  /** The bot's live log. It reads itself again while it is open. */
  liveLog?: React.ReactNode
  /** What the trades made between two days. */
  report?: React.ReactNode
  /** How the signs of the watch stand. */
  watch?: React.ReactNode
  /** What the server read of the markets that the bot holds: both sides, the book and the coin. */
  marks?: PositionMarks | null
}) {
  if (!data || !handlers || !onTab || !onAskedRun)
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
  const { reading, history } = data
  const { side } = reading
  const failed = history === null ? data.historyProblem : null
  const { onCommand } = handlers
  const told = { reading, now, onCommand }
  /** What the bot has traded or is set to trade, whatever is chosen. */
  const tickers = [
    ...(data.ledger?.series ?? []),
    ...(history?.record?.state === "ready"
      ? (history.record.series ?? [])
      : []),
  ]
  return (
    <LiveViewProvider reading={reading} history={history} now={now}>
      <div className="grid gap-4 md:gap-6">
        <Problems problems={problems} />
        <NewVersion {...told} scores={data.scores} />
        <Status {...told} />
        <Segmented
          label="Show"
          segments={[...TABS]}
          value={tab}
          onChange={onTab}
          className="w-full sm:w-fit sm:min-w-96"
        />
        {onChoice && (tab === "run" || tab === "history") && (
          <ContractChoiceBar
            tickers={tickers}
            choice={choice}
            onChange={onChoice}
          />
        )}
        {/* Only the open part is on the page, so nobody scrolls past the others. */}
        {tab === "run" && (
          <div className="grid gap-10">
            <RunTab
              bot={reading.bot}
              asked={askedRun}
              onAsked={onAskedRun}
              ledger={data.ledger}
              failed={data.ledgerProblem}
              onDelete={handlers.onDeleteRun}
              choice={choice}
            />
            {watch}
          </div>
        )}
        {tab === "live" && (
          <div className="grid gap-9">
            <OpenTrades
              now={now}
              isKnown={reading.status !== null}
              marks={marks}
              record={history?.record ?? null}
              failed={failed}
              clearOrders={<ClearOrders {...told} />}
              onHistory={() => onTab("history")}
            />
            <Traded
              now={now}
              commit={reading.commit}
              onOwnPrice={handlers.onOwnPrice}
            />
          </div>
        )}
        {tab === "history" && (
          <HistoryTab
            data={data}
            choice={choice}
            failed={failed}
            now={now}
            busy={busy}
            handlers={handlers}
            liveLog={liveLog}
            report={report}
          />
        )}
        {tab === "setup" && (
          <div className="grid gap-10">
            {side === "paper" && <PaperRun reading={reading} />}
            <PickAccount reading={reading} onCommand={onCommand} />
            <Settings {...told} />
            <BuyAlertSwitch />
            <div className={COLUMNS}>
              <div className="grid min-w-0 content-start gap-10">
                <Strategy
                  reading={reading}
                  gone={data.gone}
                  scores={data.scores}
                  onCommand={onCommand}
                />
                <MeasuredEdge reading={reading} />
              </div>
              <div className="grid min-w-0 content-start gap-10">
                {data.ledger && (
                  <OnTheList bot={data.ledger.bot} onChange={handlers.onList} />
                )}
                <Stops reading={reading} now={now} />
                <Limits {...told} />
                <VersionPanel {...told} />
              </div>
            </div>
          </div>
        )}
      </div>
    </LiveViewProvider>
  )
}

export function BotHeader({
  name = "Bot",
  action,
}: {
  /** What the bot is called on the list. */
  name?: string
  /** The switch to another bot. */
  action?: React.ReactNode
}) {
  return (
    <>
      <p className="mb-1">
        <Link
          href="/bots"
          className="inline-flex min-h-6 items-center gap-0.5 text-ui font-medium text-soft touch-target hover:text-foreground"
        >
          <ChevronLeftIcon aria-hidden="true" className="-ml-1 size-4" />
          All bots
        </Link>
      </p>
      <PageHeader title={name} action={action} />
    </>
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
