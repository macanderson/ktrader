"use client"

import * as React from "react"

import type { BotSide } from "@/app/bot/side"
import type { Reply } from "@/app/bot/store"
import type { StrategyResult } from "@/app/strategies/load"
import { ownerFetch } from "@/lib/owner/leave"
import { createPoll, pageSeen, type PollState } from "@/lib/poll"

/** A trade gets its result every quarter of an hour at most. */
const AGAIN_MS = 5 * 60_000

/** One entry for each strategy that was asked for. Null when nothing is known about it. */
export type Found = { results: (StrategyResult | null)[] }

const addressOf = (which: { bot: BotSide } | { hash: string }): string =>
  `/api/strategies/results?${new URLSearchParams(which).toString()}`

/** Asks for the results of one strategy, or of every strategy that a bot trades. Never rejects. */
export async function askForResults(
  send: typeof fetch,
  which: { bot: BotSide } | { hash: string }
): Promise<Reply<Found>> {
  try {
    const response = await send(addressOf(which), { cache: "no-store" })
    const answer = (await response.json()) as Found | { error?: string }
    if (response.ok && "results" in answer) return { ok: true, value: answer }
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

/** The last answers, and the address that they belong to. */
export interface Kept extends PollState<Found> {
  of: string | null
}

/** What was read stays while the same strategy is asked for again. The answer about another one never does. */
export const keep = (
  before: Kept,
  of: string,
  { value, problem }: PollState<Found>
): Kept => ({
  of,
  value: value ?? (before.of === of ? before.value : null),
  problem,
})

/** What may be shown for this address: nothing yet while the answers are about another strategy. */
export const shownFor = (kept: Kept, of: string): PollState<Found> =>
  kept.of === of
    ? { value: kept.value, problem: kept.problem }
    : { value: null, problem: null }

/**
 * The results of one strategy, or of every strategy that a bot trades, read again every
 * few minutes while somebody looks, when `changed` changes, and when `again` is called.
 * What was read stays until then.
 */
export function useStrategyResults(
  which: { bot: BotSide } | { hash: string },
  changed?: unknown
): PollState<Found> & { again: () => void } {
  const [kept, setKept] = React.useState<Kept>({
    of: null,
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
      ask: () => askForResults(ownerFetch, asked),
      everyMs: AGAIN_MS,
      ...pageSeen,
    })
    const forget = poll.subscribe(() => {
      const read = poll.get()
      setKept((before) => keep(before, addressOf(asked), read))
    })
    const stop = poll.start()
    return () => {
      stop()
      forget()
    }
  }, [bot, hash, changed, turn])
  return { ...shownFor(kept, addressOf(which)), again }
}
