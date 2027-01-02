/**
 * Keeps the bot of a member to the strategies that the super user shared with them, while it
 * trades. The web app refuses to start any other one. This is the second lock, and the one
 * that counts when sharing ends under a bot that runs: from then on nothing new is opened,
 * and what is held is handled by the strategy's own rule until it is gone.
 *
 * It fails shut: as long as nobody can say what is shared, nothing is opened.
 */
import type { Rule } from "@ktrader/core"
import { bodyHash } from "@ktrader/core/strategy/catalog"
import type { Clock } from "@ktrader/live/clock"

import type { Log } from "./log"
import { reasonOf, sentence } from "./log"

/** Between two looks at what is shared. */
export const SHARES_MS = 10_000
/** An answer that is older than this counts for nothing. */
export const SHARES_STALE_MS = 60_000

const UNKNOWN =
  "It cannot be read which strategies are shared with this user right now, so nothing is opened."
const ENDED =
  "This strategy is not shared with this user any more, so nothing is opened. What is held stays with its rule."

export interface SharedOnly {
  /** Why nothing may be opened with this rule, or null. */
  problem(rule: Rule, now: number): string | null
  /** The first look, and the ones after it. */
  start(): Promise<void>
  stop(): void
}

/**
 * @param read The `bodyHash` of every rule that is shared with the user now. None for a user
 * whose account is closed.
 */
export function createSharedOnly({
  clock,
  read,
  log,
}: {
  clock: Clock
  read: () => Promise<readonly string[]>
  log: Log
}): SharedOnly {
  let known: { hashes: ReadonlySet<string>; ts: number } | null = null
  let isReading = false
  let isBroken = false
  let stop = (): void => undefined
  const look = async (): Promise<void> => {
    if (isReading) return
    isReading = true
    // By the time when it was asked: an answer that took long says how things were then.
    const ts = clock.now()
    try {
      known = { hashes: new Set(await read()), ts }
      if (isBroken) log("info", "It can be read again what is shared.", EVENT)
      isBroken = false
    } catch (error) {
      if (!isBroken)
        log("warn", `${UNKNOWN} ${sentence(reasonOf(error))}`, EVENT)
      isBroken = true
    } finally {
      isReading = false
    }
  }
  return {
    problem(rule, now) {
      if (known === null || now - known.ts > SHARES_STALE_MS) return UNKNOWN
      return known.hashes.has(bodyHash(rule)) ? null : ENDED
    },
    async start() {
      await look()
      stop = clock.every(SHARES_MS, () => void look())
    },
    stop: () => {
      stop()
    },
  }
}

const EVENT = { event: "shared_strategies" } as const
