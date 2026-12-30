"use client"

import * as React from "react"

import type { BotSide } from "@/app/bot/side"
import type { Reply } from "@/app/bot/store"
import type { StrategyResult } from "@/app/strategies/load"
import { ownerFetch } from "@/lib/owner/leave"
import { createPoll, pageSeen, type PollState } from "@/lib/poll"

/** A trade gets its result every quarter of an hour at most. */
const AGAIN_MS = 5 * 60_000

/** Null when nothing is known about the strategy. */
export type Found = { result: StrategyResult | null }

const addressOf = (which: { bot: BotSide } | { hash: string }): string =>
  `/api/strategies/results?${new URLSearchParams(which).toString()}`

/** Asks for the results of one strategy. Never rejects. */
export async function askForResult(
  send: typeof fetch,
  which: { bot: BotSide } | { hash: string }
): Promise<Reply<Found>> {
  try {
    const response = await send(addressOf(which), { cache: "no-store" })
    const answer = (await response.json()) as Found | { error?: string }
    if (response.ok && "result" in answer) return { ok: true, value: answer }
    return {
      ok: false,
      refusal: {
        reason: "unreachable",
        error:
          ("error" in answer && answer.error) ||
          `The server could not answer (${response.status}). Try again in a moment.`,
      },
    }
  } catch {
    return { ok: false, refusal: "offline" }
  }
}

/**
 * The results of one strategy, read again every few minutes while somebody looks, when
 * `changed` changes, and when `again` is called. What was read stays until then.
 */
export function useStrategyResult(
  which: { bot: BotSide } | { hash: string },
  changed?: unknown
): PollState<Found> & { again: () => void } {
  const [state, setState] = React.useState<PollState<Found>>({
    value: null,
    problem: null,
  })
  const [turn, again] = React.useReducer((count: number) => count + 1, 0)
  const bot = "bot" in which ? which.bot : null
  const hash = "hash" in which ? which.hash : null
  React.useEffect(() => {
    const asked = bot !== null ? { bot } : hash !== null ? { hash } : undefined
    if (asked === undefined) return
    const poll = createPoll({
      ask: () => askForResult(ownerFetch, asked),
      everyMs: AGAIN_MS,
      ...pageSeen,
    })
    const forget = poll.subscribe(() => {
      const { value, problem } = poll.get()
      setState((before) => ({ value: value ?? before.value, problem }))
    })
    const stop = poll.start()
    return () => {
      stop()
      forget()
    }
  }, [bot, hash, changed, turn])
  return { ...state, again }
}
