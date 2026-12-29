"use client"

import type { ActivityLine } from "@ktrader/core"
import { Badge } from "@ktrader/ui/components/badge"
import { Button } from "@ktrader/ui/components/button"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { Panel } from "@ktrader/ui/kit/panel"
import { Segmented } from "@ktrader/ui/kit/segmented"
import { dayOfYear, timeWithSeconds } from "@ktrader/ui/lib/format"
import * as React from "react"

import { RowsSkeleton } from "@/components/views/now"
import { ownerFetch } from "@/lib/owner/leave"
import { tickerName } from "@/lib/records"

import { createFeed, linesFor, type Shown } from "./activity-feed"
import type { BotActivity } from "./api"
import { readActivity } from "./client"
import type { BotSide } from "./side"

const FILTERS: { value: Shown; label: string }[] = [
  { value: "all", label: "All" },
  { value: "minute", label: "Decisions" },
  { value: "order", label: "Orders" },
  { value: "trouble", label: "Problems" },
]

/** What the bot sees and decides, as it happens. It asks the server only while it is open. */
export function LiveLog({ side }: { side: BotSide }) {
  const [isOpen, setIsOpen] = React.useState(true)
  return (
    <Panel
      title="Live log"
      description="What the bot sees every minute, why it buys or passes, and its own messages, newest first"
      action={
        <Button
          variant="outline"
          aria-expanded={isOpen}
          onClick={() => {
            setIsOpen(!isOpen)
          }}
          className="touch-target"
        >
          {isOpen ? "Hide" : "Show"}
        </Button>
      }
    >
      {isOpen && <Feed side={side} />}
    </Panel>
  )
}

function Feed({ side }: { side: BotSide }) {
  const [feed] = React.useState(() =>
    createFeed({
      ask: () => readActivity(ownerFetch, side),
      isSeen: () => document.visibilityState === "visible",
      onSeen(listener) {
        document.addEventListener("visibilitychange", listener)
        return () => document.removeEventListener("visibilitychange", listener)
      },
    })
  )
  const { activity, problem } = React.useSyncExternalStore(
    feed.subscribe,
    feed.get,
    feed.get
  )
  React.useEffect(() => feed.start(), [feed])
  return <LogLines activity={activity} problem={problem} />
}

/** The lines themselves. `activity` is null until they have been read. */
export function LogLines({
  activity,
  problem,
}: {
  activity: BotActivity | null
  problem: string | null
}) {
  const [shown, setShown] = React.useState<Shown>("all")
  const lines = activity ? linesFor(activity.lines, shown) : []
  return (
    <>
      <Segmented
        label="Lines to show"
        segments={FILTERS}
        value={shown}
        onChange={setShown}
        className="mb-4"
      />
      {activity !== null && problem !== null && (
        <p role="alert" className="mb-3 text-ui text-warn">
          The newest lines could not be read. {problem}
        </p>
      )}
      <div
        role="group"
        aria-label="Lines of the live log"
        tabIndex={0}
        className="max-h-[36rem] overflow-y-auto lg:h-[30rem] lg:max-h-none"
      >
        {activity === null ? (
          problem === null ? (
            <div role="status" aria-label="Loading the live log">
              <RowsSkeleton rows={6} />
            </div>
          ) : (
            <EmptyState
              size="small"
              title="The live log could not be read"
              description={problem}
            />
          )
        ) : lines.length === 0 ? (
          <EmptyState size="small" {...nothingWords(activity)} />
        ) : (
          <ol className="divide-y border-y">
            {lines.map((line) => (
              <Line key={line.id} line={line} now={activity.now} />
            ))}
          </ol>
        )}
      </div>
    </>
  )
}

function nothingWords({ state, lines }: BotActivity): {
  title: string
  description: string
} {
  if (state === "damaged")
    return {
      title: "The live log is damaged",
      description:
        "Its file cannot be read. The bot starts a new one with its next line.",
    }
  return lines.length > 0
    ? {
        title: "No such line",
        description: "None of the newest lines is of this kind.",
      }
    : {
        title: "No lines yet",
        description:
          "The bot writes here from its next start on, once it runs a version that has a live log.",
      }
}

const LEVEL_WORDS = { warn: "Warning", error: "Error" } as const

function Line({ line, now }: { line: ActivityLine; now: number }) {
  const { ts, level, ticker, text } = line
  const day = dayOfYear(ts)
  return (
    <li className="grid grid-cols-[5.75rem_minmax(0,1fr)] items-baseline gap-x-3 py-2.5 text-ui">
      <time
        dateTime={new Date(ts).toISOString()}
        className="text-muted-foreground tabular-nums"
      >
        {timeWithSeconds(ts)}
        {day !== dayOfYear(now) && <span className="block text-xs">{day}</span>}
      </time>
      <div className="min-w-0 break-words">
        {(level !== "info" || ticker !== null) && (
          <p className="flex flex-wrap items-center gap-x-2 text-muted-foreground tabular-nums">
            {level !== "info" && (
              <Badge
                variant="outline"
                className={
                  level === "error"
                    ? "border-down-mark/50 text-down"
                    : "border-warn text-warn"
                }
              >
                {LEVEL_WORDS[level]}
              </Badge>
            )}
            {ticker !== null && tickerName(ticker)}
          </p>
        )}
        <p className="tabular-nums">{text}</p>
      </div>
    </li>
  )
}
