"use client"

import type { Desk, FeedHealth } from "@ktrader/core"
import { currentWindow, nextWindow } from "@ktrader/kalshi/tickers"
import { BrandMark } from "@ktrader/ui/kit/brand"
import { Countdown } from "@ktrader/ui/kit/countdown"
import {
  DIRECTION_TEXT,
  directionOf,
  DirectionMark,
} from "@ktrader/ui/kit/direction"
import { FeedBadge, FeedDot } from "@ktrader/ui/kit/feed-badge"
import {
  bitcoin,
  delay,
  signedBitcoin,
  timeWithSeconds,
} from "@ktrader/ui/lib/format"
import { cn } from "@ktrader/ui/lib/utils"
import { FEED_WORDS } from "@ktrader/ui/lib/words"
import { TimerIcon } from "lucide-react"
import Link from "next/link"
import { usePathname } from "next/navigation"

import type { Accounts } from "@/app/bot/api"
import { AgentPanel } from "@/components/agent/panel"
import { useClock } from "@/components/live-provider"
import { barOf } from "@/components/shell/bar"
import {
  CallAndTotals,
  CallAndTotalsRow,
} from "@/components/shell/call-and-totals"
import { isPractice, worstFeed } from "@/lib/feeds"
import { useDesk, useLiveState, useProblem } from "@/lib/live"
import { PROBLEM_WORDS } from "@/lib/live/problem-words"

const SECOND_LINE = "order-last min-h-11 basis-full border-t border-border/60"
/** What is in the bar fits on one line from this width on. */
const ONE_LINE_FROM_XL = {
  row: "xl:flex-nowrap",
  start: "xl:flex-none xl:basis-auto",
  end: "xl:ml-auto",
  line: cn(SECOND_LINE, "xl:order-none xl:min-h-0 xl:basis-auto xl:border-t-0"),
}
/** With the price, the clock and the rule in it, it takes a wider screen. Once every feed is named, the parts move closer. */
const ONE_LINE_FROM_2XL: typeof ONE_LINE_FROM_XL = {
  row: "2xl:flex-nowrap min-[120rem]:gap-x-4",
  start: "2xl:flex-none 2xl:basis-auto min-[120rem]:gap-x-4",
  end: "2xl:ml-auto min-[120rem]:gap-x-4",
  line: cn(
    SECOND_LINE,
    "2xl:order-none 2xl:min-h-0 2xl:basis-auto 2xl:border-t-0"
  ),
}

/**
 * What to know on every page: is the data alive, what both accounts are worth, and Bitcoin's
 * 15-minute contract with its prediction, which opens the list of all open markets
 * (`MarketChip`). A page about a contract type with live odds has its price up here too, and
 * that of Bitcoin's 15-minute contract the clock and what the bot's rule would do: `barOf` says
 * which. Each part reads only what it shows, so a new price does not draw the clock again.
 *
 * On a narrow screen the chip and the accounts have a line of their own.
 */
export function StatusBar({
  path,
  account,
  accounts,
}: {
  /** The page that the bar is for. Left out, the one that is open. */
  path?: string
  account?: React.ReactNode
  /** Fixed totals, for a sample. Left out, the bar asks the server for them. */
  accounts?: Accounts
}) {
  const pathname = usePathname()
  const { hasPrice, hasCall } = barOf(path ?? pathname)
  const { row, start, end, line } = hasCall
    ? ONE_LINE_FROM_2XL
    : ONE_LINE_FROM_XL
  return (
    <header className="sticky top-0 z-30 border-b bg-background pt-[env(safe-area-inset-top)]">
      <div
        className={cn(
          "flex flex-wrap items-center gap-x-2.5 pr-[max(1rem,env(safe-area-inset-right))] pl-4 text-xs sm:gap-x-6 md:px-6",
          row
        )}
      >
        <div
          className={cn(
            "flex h-12 min-w-0 flex-1 basis-0 items-center gap-x-2.5 sm:gap-x-6",
            start
          )}
        >
          <Link
            href="/"
            aria-label="ktrader, back to Home"
            className="-ml-2 grid size-11 shrink-0 place-items-center md:hidden"
          >
            <BrandMark className="h-6" />
          </Link>
          {/* On a phone the price stands below the word: side by side, one of them was cut off. */}
          <div className="flex min-w-0 flex-col sm:contents">
            <FeedStatus />
            {hasPrice && <BitcoinPrice />}
          </div>
        </div>
        {accounts ? (
          <CallAndTotalsRow
            accounts={accounts}
            hasCall={hasCall}
            className={line}
          />
        ) : (
          <CallAndTotals hasCall={hasCall} className={line} />
        )}
        <div
          className={cn(
            "flex h-12 shrink-0 items-center gap-x-2.5 sm:gap-x-6",
            end
          )}
        >
          {hasCall && <TimeLeftInWindow />}
          <TimeOfDay />
          <AgentPanel />
          {account}
        </div>
      </div>
      <Notice />
    </header>
  )
}

function TimeLeftInWindow() {
  const now = useClock()
  const listed = useDesk(({ current }) => current?.spec.closeTs ?? null)
  // On a phone the words after the clock make room for the price.
  const hasPrice = useDesk(({ index }) => index !== null) ?? false
  // The timetable is known without a feed. During the weekly maintenance nothing is open.
  const closeTs =
    listed ?? (now === null ? null : (currentWindow(now)?.closeTs ?? null))
  const until = closeTs ?? (now === null ? null : nextWindow(now).openTs)
  if (until === null) return null
  return (
    <p className="flex items-center gap-1.5 whitespace-nowrap text-muted-foreground">
      {hasPrice && (
        <TimerIcon aria-hidden="true" className="size-3.5 sm:hidden" />
      )}
      <Countdown
        until={until}
        now={now}
        className="text-base display text-foreground"
      />
      <span className={cn(hasPrice && "max-sm:sr-only")}>
        {closeTs === null ? "to open" : "to close"}
      </span>
    </p>
  )
}

function TimeOfDay() {
  const now = useClock()
  return (
    <p className="hidden figure whitespace-nowrap text-muted-foreground lg:block xl:hidden 2xl:block">
      {now === null ? "" : `${timeWithSeconds(now)} ET`}
    </p>
  )
}

/** One line under the bar for what has to be known before reading any number. */
function Notice() {
  const problem = useProblem()
  const practice = useDesk(({ feeds }) => isPractice(feeds)) ?? false
  if (problem) {
    const { title, detail } = PROBLEM_WORDS[problem]
    return (
      <p role="alert" className="bg-warn-wash px-4 py-1.5 text-xs md:px-6">
        <strong className="font-semibold">{title}.</strong> {detail}
      </p>
    )
  }
  if (!practice) return null
  return (
    <p className="bg-warn-wash px-4 py-1.5 text-xs md:px-6">
      <strong className="font-semibold">Practice mode.</strong> Every price and
      result here is made up.
    </p>
  )
}

function FeedStatus() {
  const state = useLiveState()
  const feeds = useDesk((desk) => desk.feeds) ?? []
  const mode = useDesk((desk) => desk.mode)
  const worst = worstFeed(feeds)
  if (!worst)
    return (
      <p className="flex items-center gap-2 whitespace-nowrap text-muted-foreground">
        <FeedDot state={state === "off" ? "down" : "connecting"} />
        {state === "off" ? "Not connected" : "Connecting"}
      </p>
    )
  return (
    <>
      <p className="flex min-w-0 items-center gap-2 whitespace-nowrap min-[120rem]:hidden">
        <FeedDot state={worst.state} className="shrink-0" />
        <span className="truncate font-medium">
          {feedWord(feeds, mode, worst)}
        </span>
        {worst.delayMs !== null && (
          <span className="hidden text-muted-foreground tabular-nums sm:inline">
            {delay(worst.delayMs)}
          </span>
        )}
      </p>
      <ul className="hidden items-center gap-4 min-[120rem]:flex">
        {feeds.map((feed) => (
          <li key={feed.id}>
            <FeedBadge feed={feed} />
          </li>
        ))}
      </ul>
    </>
  )
}

function feedWord(
  feeds: readonly FeedHealth[],
  mode: Desk["mode"],
  { state }: FeedHealth
): string {
  if (state !== "live") return FEED_WORDS[state]
  if (isPractice(feeds)) return "Practice data"
  return mode === "poll" ? "Every few seconds" : FEED_WORDS.live
}

function BitcoinPrice() {
  const index = useDesk((desk) => desk.index)
  if (!index)
    return (
      <p className="hidden whitespace-nowrap text-muted-foreground sm:block">
        No Bitcoin price yet
      </p>
    )
  const move = index.change1h
  return (
    <p className="flex items-baseline gap-2 whitespace-nowrap">
      <span className="sr-only sm:not-sr-only sm:text-muted-foreground">
        {index.source === "official" ? "Bitcoin index" : "Bitcoin, estimate"}
      </span>
      <span className="text-base display">{bitcoin(index.value)}</span>
      {move !== null && (
        <span
          className={cn(
            "hidden items-baseline gap-1 tabular-nums md:flex",
            DIRECTION_TEXT[directionOf(move)]
          )}
        >
          <DirectionMark direction={directionOf(move)} className="size-2" />
          {signedBitcoin(move)}
          <span className="text-muted-foreground"> in 1 h</span>
        </span>
      )}
    </p>
  )
}
