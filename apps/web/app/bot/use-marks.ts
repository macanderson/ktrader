"use client"

import * as React from "react"

import { ownerFetch } from "@/lib/owner/leave"
import { createPoll, pageSeen, type PollState } from "@/lib/poll"

import { PATHS } from "./api"
import { askServer } from "./client"
import { MARKS_EVERY_MS, type PositionMarks } from "./marks"
import { withBot } from "./side"

const NOTHING: PollState<PositionMarks> = { value: null, problem: null }

/**
 * What the server reads of the markets that a bot holds, asked for again every few seconds
 * while `isOn` and somebody looks at the page. Nothing is asked while nothing is open: the
 * answer would say nothing, and Kalshi and Kraken are asked for every answer.
 */
export function useMarks(bot: string, isOn: boolean): PollState<PositionMarks> {
  const [poll] = React.useState(() =>
    createPoll<PositionMarks>({
      ask: () => askServer(ownerFetch, withBot(PATHS.marks, bot), {}),
      everyMs: MARKS_EVERY_MS,
      ...pageSeen,
    })
  )
  React.useEffect(() => (isOn ? poll.start() : undefined), [poll, isOn])
  const state = React.useSyncExternalStore(poll.subscribe, poll.get, poll.get)
  // What was read before the last position closed is about contracts that are gone.
  return isOn ? state : NOTHING
}
