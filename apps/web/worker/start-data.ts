/** Loads what only the server can give, and loads it again once it has grown old. */
import type { FeedHealth } from "@ktrader/core"
import type { EngineInputs } from "@ktrader/core/live/engine"
import type { StartData } from "../lib/live/start"

const SECOND = 1_000
const MINUTE = 60 * SECOND

/** The calendar and what was learned change slowly. */
const REFRESH_MS = 15 * MINUTE
/** The server reads Bitcoin's history anew once a minute, so asking more often is no use. */
const LACKING_MS = MINUTE
/** Pauses while something is missing, longer each time. */
const WAITS_MS = [2 * SECOND, 5 * SECOND, 15 * SECOND, MINUTE]
const TIMEOUT_MS = 20 * SECOND

/** Right after an answer the odds need a moment to come back. */
const SETTLE_MS = 2 * SECOND

/** What to say while a part is missing. */
const PARTS = [
  {
    part: "closes",
    id: "history",
    label: "Bitcoin history",
    note: "A whole day of prices could not be loaded, and without it there are no odds.",
  },
  {
    part: "events",
    id: "calendar",
    label: "Calendar",
    note: "The calendar could not be loaded, so nothing warns you before a scheduled event.",
  },
  {
    part: "learned",
    id: "learned",
    label: "What was learned",
    note: "What was learned so far could not be loaded. Until then the odds follow Kalshi's prices.",
  },
  {
    part: "nightly",
    id: "nightly",
    label: "Nightly numbers",
    note: "The nightly numbers could not be loaded. Until then this page has no odds for a strategy that goes by them.",
  },
] as const

export type Fetch = (
  url: string,
  init: { signal: AbortSignal }
) => Promise<Pick<Response, "ok" | "json"> & { status?: number }>

/** What the server answers once the owner's session has ended. */
export const SIGNED_OUT_STATUS = 401

export interface StartLoaderOptions {
  url: string
  onData(inputs: Partial<EngineInputs>): void
  /** Called when the server says that the owner's session has ended. */
  onSignedOut?(): void
  /** The browser's own unless given. */
  fetch?: Fetch
}

export interface StartLoader {
  /** Loads if it is time to. While the odds lack Bitcoin's history that is every minute. */
  check(lacksHistory: boolean): void
  /** One line for every part that is still missing after we asked. */
  trouble(): FeedHealth[]
}

export function createStartLoader({
  url,
  onData,
  onSignedOut,
  fetch = (input, init) => globalThis.fetch(input, init),
}: StartLoaderOptions): StartLoader {
  const missing = new Set<string>(PARTS.map(({ part }) => part))
  let isLacking = false
  let isLoading = false
  let triedTs: number | null = null
  /** Time of the first answer. */
  let answeredTs = Infinity
  /** Tries in a row that left something missing. */
  let failures = 0

  async function load(): Promise<void> {
    isLoading = true
    triedTs = Date.now()
    let isAnswered = false
    try {
      const signal = AbortSignal.timeout(TIMEOUT_MS)
      const response = await fetch(url, { signal })
      if (response.ok) {
        const inputs = toInputs(await response.json())
        onData(inputs)
        for (const part of Object.keys(inputs)) missing.delete(part)
        answeredTs = Math.min(answeredTs, Date.now())
        isAnswered = true
      } else if (response.status === SIGNED_OUT_STATUS) onSignedOut?.()
    } catch {
      // No connection, too slow or unreadable: the same as no answer.
    }
    failures = isAnswered && missing.size === 0 ? 0 : failures + 1
    isLoading = false
  }

  function pause(): number {
    if (failures > 0) return WAITS_MS[failures - 1] ?? MINUTE
    return isLacking ? LACKING_MS : REFRESH_MS
  }

  /** Prices can arrive and still be too few: one exchange only goes back half a day. */
  const isTooShort = (): boolean =>
    isLacking && Date.now() - answeredTs > SETTLE_MS

  const isMissing = (part: string): boolean =>
    (failures > 0 && missing.has(part)) || (part === "closes" && isTooShort())

  return {
    check(lacksHistory) {
      isLacking = lacksHistory
      const isDue = triedTs === null || Date.now() - triedTs >= pause()
      if (isDue && !isLoading) void load()
    },
    trouble: () =>
      PARTS.filter(({ part }) => isMissing(part)).map(
        ({ id, label, note }) => ({
          id,
          label,
          state: "down",
          lastTs: null,
          delayMs: null,
          note: `${note} Trying again.`,
        })
      ),
  }
}

/** Keeps the parts that arrived. */
function toInputs(answer: unknown): Partial<EngineInputs> {
  const { closes, learned, nightly, events } = Object(answer) as StartData
  const inputs: Partial<EngineInputs> = {}
  if (closes && closes.length > 0) inputs.closes = closes
  if (learned) inputs.learned = learned
  if (nightly) inputs.nightly = nightly
  if (events) inputs.events = events
  return inputs
}
