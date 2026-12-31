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
import { CoinStrip } from "@/components/shell/coin-strip"
import { isPractice, worstFeed } from "@/lib/feeds"
import { useDesk, useLiveState, useProblem } from "@/lib/live"
import { PROBLEM_WORDS } from "@/lib/live/problem-words"

/**
 * What to know on every page: is the data alive, what both accounts are worth, and in a
 * line of its own each main coin with its prediction (`CoinStrip`). A page
 * about a contract type with live odds has its price up here too, and Bitcoin's 15-minute
 * contract its clock and its call: `barOf` says which. Each part reads only what it shows,
 * so a new price does not draw the clock again.
 *
 * On a phone, a tablet and a small laptop the call has a line of its own, with the accounts.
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
  const { hasPrice, hasCall, hasTotals } = barOf(path ?? pathname)
  const line = hasCall
    ? "max-xl:order-last max-xl:h-10 max-xl:basis-full max-xl:border-t max-xl:border-border/60"
    : "max-sm:gap-x-2"
  return (
    <header className="sticky top-0 z-30 border-b bg-background pt-[env(safe-area-inset-top)]">
      <div className="flex flex-wrap items-center gap-x-2.5 pr-[max(1rem,env(safe-area-inset-right))] pl-4 text-xs sm:gap-x-6 md:px-6 xl:flex-nowrap">
        <div className="flex h-12 min-w-0 flex-1 basis-0 items-center gap-x-2.5 sm:gap-x-6 xl:flex-none xl:basis-auto">
          <Link
            href="/"
            aria-label="ktrader, back to Home"
            className="-ml-2 grid size-11 shrink-0 place-items-center md:hidden"
          >
            <BrandMark className="h-6" />
          </Link>
          <FeedStatus isShort={hasTotals && !hasCall} />
          {hasPrice && <BitcoinPrice />}
        </div>
        {(hasCall || hasTotals) &&
          (accounts ? (
            <CallAndTotalsRow
              accounts={accounts}
              hasCall={hasCall}
              className={line}
            />
          ) : (
            <CallAndTotals hasCall={hasCall} className={line} />
          ))}
        <div className="flex h-12 shrink-0 items-center gap-x-2.5 sm:gap-x-6 xl:ml-auto">
          {hasCall && <TimeLeftInWindow />}
          <TimeOfDay />
          <AgentPanel />
          {account}
        </div>
      </div>
      <CoinStrip hasBitcoin={!hasPrice} />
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

/** `isShort` leaves the word to screen readers on a phone, where the accounts are on the same line. */
function FeedStatus({ isShort }: { isShort: boolean }) {
  const state = useLiveState()
  const feeds = useDesk((desk) => desk.feeds) ?? []
  const mode = useDesk((desk) => desk.mode)
  const worst = worstFeed(feeds)
  if (!worst)
    return (
      <p className="flex items-center gap-2 whitespace-nowrap text-muted-foreground">
        <FeedDot state={state === "off" ? "down" : "connecting"} />
        <span className={cn(isShort && "max-sm:sr-only")}>
          {state === "off" ? "Not connected" : "Connecting"}
        </span>
      </p>
    )
  return (
    <>
      <p className="flex min-w-0 items-center gap-2 whitespace-nowrap min-[120rem]:hidden">
        <FeedDot state={worst.state} className="shrink-0" />
        <span
          className={cn("truncate font-medium", isShort && "max-sm:sr-only")}
        >
          {feedWord(feeds, mode, worst)}
        </span>
        {worst.delayMs !== null && (
          <span className="hidden text-muted-foreground tabular-nums sm:inline">
            {delay(worst.delayMs)}
          </span>
        )}
      </p>
      <ul className="hidden items-center gap-6 min-[120rem]:flex">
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
