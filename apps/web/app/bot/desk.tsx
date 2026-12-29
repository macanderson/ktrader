"use client"

import * as React from "react"

import { useClock } from "@/components/live-provider"
import { BotView } from "@/components/views/bot"
import { ownerFetch } from "@/lib/owner/leave"

import type { BotReading } from "./api"
import { createApi } from "./client"
import { LiveLog } from "./live-log"
import { createDesk } from "./store"
import { readingProblems } from "./words"

/**
 * The Bot page once the server has read the documents of one of the two bots
 * for the first time. From here on the page asks again by itself while somebody
 * looks at it, always about that bot: the other one gets a desk of its own.
 */
export function Desk({ initial }: { initial: BotReading }) {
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
  React.useEffect(() => desk.start(), [desk])
  const clock = useClock()
  const { reading, heardAt } = state
  // The server's clock at the reading, plus the time that has passed here since it arrived.
  const now =
    heardAt === null || clock === null
      ? reading.now
      : reading.now + Math.max(0, clock - heardAt)
  const problems = [
    ...readingProblems(reading),
    state.readingProblem,
    // Without any history the panels say so themselves.
    state.history === null ? null : state.historyProblem,
  ].filter((problem): problem is string => problem !== null)
  return (
    <BotView
      data={{
        reading,
        history: state.history,
        historyProblem: state.historyProblem,
        check: state.check,
        playbook: null,
      }}
      now={now}
      busy={state.busy}
      problems={problems}
      liveLog={<LiveLog side={initial.side} />}
      handlers={{
        onCommand: desk.send,
        onCheck: () => void desk.checkLog(),
        onRun: (runId) => void desk.showRun(runId),
        onOlder: () => void desk.showOlder(),
      }}
    />
  )
}
