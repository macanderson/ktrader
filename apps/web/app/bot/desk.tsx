"use client"

import { usePathname, useRouter, useSearchParams } from "next/navigation"
import * as React from "react"

import { botsPositions } from "@ktrader/core/bot"
import { EVERY_CONTRACT } from "@ktrader/kalshi/contract-choice"
import { createClock, useNow } from "@ktrader/ui/hooks/use-now"

import { PeriodReportPanel } from "@/components/bot/period-report"
import { WatchPanel } from "@/components/bot/watch"
import { BotView } from "@/components/views/bot"
import type { RunLedger } from "@/app/bots/api"
import { usePicks } from "@/app/strategies/use-picks"
import { askForChange } from "@/components/bots/change"
import { useContractChoice } from "@/components/contract-choice"
import { useLater } from "@/lib/fresh"
import { ownerFetch } from "@/lib/owner/leave"

import type { BotReading } from "./api"
import { useBuyAlert } from "./buy-alert"
import { createApi } from "./client"
import { LiveLog } from "./live-log"
import { withBot } from "./side"
import { createDesk, type Reply } from "./store"
import { runAddress, type Tab, tabAddress, tabOf } from "./tabs"
import { useMarks } from "./use-marks"
import { readingProblems } from "./words"

/** This device's clock as it is, which is the one that `heardAt` was read from. `useClock` is put right by the server's, so the two differ on a device whose clock is wrong. */
const device = createClock()

/**
 * The Bot page once the server has read the documents of a bot
 * for the first time. From here on the page asks again by itself while somebody
 * looks at it, always about that bot: the other one gets a desk of its own.
 */
export function Desk({
  initial,
  ledger: first,
}: {
  initial: BotReading
  /** What its newest run made. It comes after the rest of the page. */
  ledger: Promise<Reply<RunLedger>>
}) {
  const [desk] = React.useState(() =>
    createDesk({
      initial,
      api: createApi(ownerFetch, initial.bot),
      isSeen: () => document.visibilityState === "visible",
      onSeen(listener) {
        document.addEventListener("visibilitychange", listener)
        return () => document.removeEventListener("visibilitychange", listener)
      },
    })
  )
  const state = React.useSyncExternalStore(desk.subscribe, desk.get, desk.get)
  const query = useSearchParams()
  const tab = tabOf(query.get("tab"))
  const [choice, setChoice] = useContractChoice()
  // The history tab alone is narrowed: what trades now, and the alert of a buy, are about every contract.
  // Before `start`, so that a page that opens with a choice asks for it at once.
  React.useEffect(
    () => desk.choose(tab === "history" ? choice : EVERY_CONTRACT),
    [desk, tab, choice]
  )
  // A page that comes back gets a newer one with the way there.
  React.useEffect(() => desk.take(initial), [desk, initial])
  React.useEffect(() => desk.start(), [desk])
  const ledger = useLater(withBot("/api/bots/run", initial.bot), first)
  const clock = useNow(device)
  const { reading, heardAt } = state
  // Only the tab of what trades now shows them, and only for a bot that holds something.
  const marks = useMarks(
    initial.bot,
    tab === "live" && botsPositions(reading.status).some(({ qty }) => qty !== 0)
  )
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
  const router = useRouter()
  const path = usePathname()
  // Strategies are picked on the settings tab, and beside a new version.
  const { scores, gone } = usePicks(
    tab === "setup" || reading.release?.ready != null
  )
  // `useSearchParams` follows these, so the address is the one place that says what is shown.
  const goTo = (address: string): void =>
    window.history.replaceState(null, "", address)
  const showTab = (next: Tab): void =>
    goTo(tabAddress(path, window.location.search, next))
  const showRun = (run: string | null): void =>
    goTo(runAddress(path, window.location.search, run))
  const problems = [
    ...readingProblems(reading),
    state.readingProblem,
    // Without any history the panels say so themselves.
    state.history === null ? null : state.historyProblem,
    ledger.value === null ? null : ledger.problem,
  ].filter((problem): problem is string => problem !== null)
  return (
    <BotView
      data={{
        reading,
        history: state.history,
        historyProblem: state.historyProblem,
        check: state.check,
        ledger: ledger.value,
        ledgerProblem: ledger.problem,
        scores,
        gone,
      }}
      now={now}
      tab={tab}
      onTab={showTab}
      askedRun={query.get("run")}
      onAskedRun={showRun}
      choice={choice}
      onChoice={setChoice}
      busy={state.busy}
      problems={problems}
      liveLog={<LiveLog bot={initial.bot} />}
      report={<PeriodReportPanel bot={initial.bot} now={now} />}
      watch={<WatchPanel bot={initial.bot} />}
      marks={marks.value}
      handlers={{
        onCommand: desk.send,
        onCheck: (from) => void desk.checkLog(from),
        onRun: (runId) => void desk.showRun(runId),
        onOlder: () => void desk.showOlder(),
        onOwnPrice: desk.ownPrice,
        onDeleteRun: async (runId) => {
          const deleted = await desk.deleteRun(runId)
          if (deleted.ok) ledger.again()
          return deleted
        },
        onList: async (change) => {
          const changed = await askForChange(change)
          if (!changed.ok) return changed
          if (change.kind === "put_away") router.push("/bots")
          // The name stands in the heading and in the switch, which the server wrote.
          else router.refresh()
          ledger.again()
          return changed
        },
      }}
    />
  )
}
