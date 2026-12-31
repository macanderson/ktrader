"use client"

import { usePathname, useSearchParams } from "next/navigation"
import * as React from "react"

import { createClock, useNow } from "@ktrader/ui/hooks/use-now"

import { BotView } from "@/components/views/bot"
import { ownerFetch } from "@/lib/owner/leave"

import type { Trading } from "@/app/trading/model"

import type { BotReading } from "./api"
import { useBuyAlert } from "./buy-alert"
import { createApi } from "./client"
import { LiveLog } from "./live-log"
import { createDesk } from "./store"
import { type Tab, tabAddress, tabOf } from "./tabs"
import { useTrading } from "./use-trading"
import { readingProblems } from "./words"

/** This device's clock as it is, which is the one that `heardAt` was read from. `useClock` is put right by the server's, so the two differ on a device whose clock is wrong. */
const device = createClock()

/**
 * The Bot page once the server has read the documents of one of the two bots
 * for the first time. From here on the page asks again by itself while somebody
 * looks at it, always about that bot: the other one gets a desk of its own.
 */
export function Desk({
  initial,
  trading: first,
}: {
  initial: BotReading
  /** What the bots trade against their tests. It comes after the rest of the page. */
  trading: Promise<Trading>
}) {
  const [desk] = React.useState(() =>
    createDesk({
      initial,
      api: createApi(ownerFetch, initial.side),
      isSeen: () => document.visibilityState === "visible",
      onSeen(listener) {
        document.addEventListener("visibilitychange", listener)
        return () => document.removeEventListener("visibilitychange", listener)
      },
    })
  )
  const state = React.useSyncExternalStore(desk.subscribe, desk.get, desk.get)
  // A page that comes back gets a newer one with the way there.
  React.useEffect(() => desk.take(initial), [desk, initial])
  React.useEffect(() => desk.start(), [desk])
  const { trading, problem: tradingProblem } = useTrading(first)
  const clock = useNow(device)
  const { reading, heardAt } = state
  // The server's clock at the reading, plus the time that has passed here since it arrived.
  const now =
    heardAt === null || clock === null
      ? reading.now
      : reading.now + Math.max(0, clock - heardAt)
  useBuyAlert({
    reading,
    history: state.history,
    hasLooked: state.history !== null || state.historyProblem !== null,
    now,
    watch: desk.watch,
  })
  const path = usePathname()
  const tab = tabOf(useSearchParams().get("tab"))
  const showTab = (next: Tab): void =>
    window.history.replaceState(
      null,
      "",
      tabAddress(path, window.location.search, next)
    )
  const problems = [
    ...readingProblems(reading),
    state.readingProblem,
    // Without any history the panels say so themselves.
    state.history === null ? null : state.historyProblem,
    tradingProblem,
  ].filter((problem): problem is string => problem !== null)
  return (
    <BotView
      data={{
        reading,
        history: state.history,
        historyProblem: state.historyProblem,
        check: state.check,
        trading,
      }}
      now={now}
      tab={tab}
      onTab={showTab}
      busy={state.busy}
      problems={problems}
      liveLog={<LiveLog side={initial.side} />}
      handlers={{
        onCommand: desk.send,
        onCheck: (from) => void desk.checkLog(from),
        onRun: (runId) => void desk.showRun(runId),
        onOlder: () => void desk.showOlder(),
        onOwnPrice: desk.ownPrice,
        onDeleteRun: desk.deleteRun,
      }}
    />
  )
}
