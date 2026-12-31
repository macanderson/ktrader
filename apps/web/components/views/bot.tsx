"use client"

import { Skeleton } from "@ktrader/ui/components/skeleton"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { Segmented } from "@ktrader/ui/kit/segmented"
import { BotIcon } from "lucide-react"
import { ClearOrders } from "@/app/bot/actions"
import { PickAccount } from "@/app/bot/pick-account"
import { NewVersion, VersionPanel } from "@/app/bot/release-notice"
import { type Tab, TABS } from "@/app/bot/tabs"
import { Problems } from "@/components/held-back"
import { MoreLink } from "@/components/more-link"
import { PageHeader } from "@/components/page-header"
import { RowsSkeleton } from "@/components/rows-skeleton"
import type { BotBusy, BotData, BotHandlers } from "@/components/bot/data"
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
import { ClassVerdicts, Traded } from "@/components/bot/traded"

const COLUMNS =
  "grid gap-x-10 gap-y-10 xl:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]"

const NOT_BUSY: BotBusy = { check: false, older: false, run: false }

/** What the bot is doing, with whose money, and how much it may still lose. */
export function BotView({
  data,
  now,
  tab = "live",
  onTab,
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
  /** The part of the page that is open. */
  tab?: Tab
  onTab?: (tab: Tab) => void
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
  if (!data || !handlers || !onTab)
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
  const { reading, history, trading } = data
  const { side } = reading
  const failed = history === null ? data.historyProblem : null
  const { onCommand } = handlers
  const told = { reading, now, onCommand }
  return (
    <LiveViewProvider reading={reading} history={history} now={now}>
      <div className="grid gap-4 md:gap-6">
        <Problems problems={problems} />
        <NewVersion {...told} scores={trading?.scores ?? null} />
        <Status
          {...told}
          edge={<ClassVerdicts side={side} trading={trading} />}
        />
        <Segmented
          label="Show"
          segments={[...TABS]}
          value={tab}
          onChange={onTab}
          className="w-full sm:w-fit sm:min-w-80"
        />
        {/* Only the open part is on the page, so nobody scrolls past the others. */}
        {tab === "live" && (
          <div className="grid gap-9">
            <OpenTrades
              now={now}
              isKnown={reading.status !== null}
              record={history?.record ?? null}
              failed={failed}
              clearOrders={<ClearOrders {...told} />}
              onHistory={() => onTab("history")}
            />
            <Traded
              side={side}
              trading={trading}
              now={now}
              commit={reading.commit}
              onOwnPrice={handlers.onOwnPrice}
            />
          </div>
        )}
        {tab === "history" && (
          <HistoryTab
            data={data}
            failed={failed}
            now={now}
            busy={busy}
            handlers={handlers}
            liveLog={liveLog}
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
                <MeasuredEdge reading={reading} />
                <Strategy
                  reading={reading}
                  gone={trading?.gone ?? []}
                  scores={trading?.scores ?? null}
                  onCommand={onCommand}
                />
              </div>
              <div className="grid min-w-0 content-start gap-10">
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
  action,
}: {
  /** The switch between the two bots. */
  action?: React.ReactNode
}) {
  return <PageHeader title="Bot" action={action} />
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
