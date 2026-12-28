"use client"

import type { Desk, FeedHealth } from "@ktrader/core"
import { currentWindow, nextWindow } from "@ktrader/kalshi/tickers"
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

import { type Live, useClock, useLive } from "@/components/live-provider"
import { BrandMark } from "@/components/shell/brand"
import { isPractice, worstFeed } from "@/lib/feeds"

/** The three things to know on every page: is the data alive, where is Bitcoin, how long is left. */
export function StatusBar() {
  const live = useLive()
  const now = useClock()
  const desk = live.state === "ready" ? live.desk : null
  // The timetable is known without a feed. During the weekly maintenance nothing is open.
  const open = desk?.current?.spec ?? (now === null ? null : currentWindow(now))
  const until = open?.closeTs ?? (now === null ? null : nextWindow(now).openTs)
  // On a phone the words after the clock make room for the price.
  const hasPrice = desk?.index != null
  return (
    <header className="sticky top-0 z-30 border-b bg-background pt-[env(safe-area-inset-top)]">
      <div className="flex h-12 items-center gap-x-4 pr-[max(1rem,env(safe-area-inset-right))] pl-4 text-xs sm:gap-x-6 md:h-11 md:px-6">
        <Link
          href="/"
          aria-label="ktrader, back to Now"
          className="-ml-2 grid size-11 shrink-0 place-items-center md:hidden"
        >
          <BrandMark className="size-6" />
        </Link>
        <FeedStatus live={live} />
        <BitcoinPrice live={live} />
        {until !== null && (
          <p className="ml-auto flex items-center gap-1.5 whitespace-nowrap text-muted-foreground">
            {hasPrice && (
              <TimerIcon aria-hidden="true" className="size-3.5 sm:hidden" />
            )}
            <Countdown
              until={until}
              now={now}
              className="text-sm font-semibold text-foreground"
            />
            <span className={cn(hasPrice && "max-sm:sr-only")}>
              {open ? "to close" : "to open"}
            </span>
          </p>
        )}
        <p className="hidden figure whitespace-nowrap text-muted-foreground lg:block">
          {now === null ? "" : `${timeWithSeconds(now)} ET`}
        </p>
      </div>
      {desk && isPractice(desk.feeds) && (
        <p className="bg-warn-wash px-4 py-1.5 text-xs md:px-6">
          <strong className="font-semibold">Practice mode.</strong> Every price
          and result here is made up.
        </p>
      )}
    </header>
  )
}

function FeedStatus({ live }: { live: Live }) {
  const feeds = live.state === "ready" ? live.desk.feeds : []
  const worst = worstFeed(feeds)
  if (live.state !== "ready" || !worst)
    return (
      <p className="flex items-center gap-2 whitespace-nowrap text-muted-foreground">
        <FeedDot state={live.state === "off" ? "down" : "connecting"} />
        {live.state === "off" ? "Not connected" : "Connecting"}
      </p>
    )
  return (
    <>
      <p className="flex min-w-0 items-center gap-2 whitespace-nowrap xl:hidden">
        <FeedDot state={worst.state} className="shrink-0" />
        <span className="truncate font-medium">
          {feedWord(live.desk, worst)}
        </span>
        {worst.delayMs !== null && (
          <span className="hidden text-muted-foreground tabular-nums sm:inline">
            {delay(worst.delayMs)}
          </span>
        )}
      </p>
      <ul className="hidden items-center gap-6 xl:flex">
        {feeds.map((feed) => (
          <li key={feed.id}>
            <FeedBadge feed={feed} />
          </li>
        ))}
      </ul>
    </>
  )
}

function feedWord({ feeds, mode }: Desk, { state }: FeedHealth): string {
  if (state !== "live") return FEED_WORDS[state]
  if (isPractice(feeds)) return "Practice data"
  return mode === "poll" ? "Every few seconds" : FEED_WORDS.live
}

function BitcoinPrice({ live }: { live: Live }) {
  const index = live.state === "ready" ? live.desk.index : null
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
      <span className="text-sm font-semibold tabular-nums">
        {bitcoin(index.value)}
      </span>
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
