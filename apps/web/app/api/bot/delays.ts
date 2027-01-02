/** The seconds from the index to each order of a bot, by the day, and how long the bot needs to react: what `bot_delays` answers with. */
import { type DelayDay, delayDays } from "@ktrader/core/records/order-delay"
import type { EngineSpeed } from "@ktrader/core/records/engine-speed"
import { type Reaction, reactionOf } from "@ktrader/core/records/reaction"
import { newYorkDay } from "@ktrader/core/time"
import {
  can,
  readBotStatus,
  readFrames,
  readSignals,
  withoutRuns,
} from "@ktrader/db"
import type { SignalEntry } from "@ktrader/core"

import { logError } from "@/server/log"

import {
  type Answer,
  type BotTools,
  no,
  NOT_ALLOWED,
  readDeleted,
  yes,
} from "./service"

const DAY_MS = 86_400_000
/** Lines read at once: five files of the log. */
const PAGE = 1_000
/** A log is read back this far at most, so that an answer always comes. */
export const MOST_READ = 40_000
/** The reaction time goes by the newest days alone. Its samples are a file an hour. */
const REACTION_DAYS = 7

export interface Delays {
  days: DelayDay[]
  reaction: Reaction & { sinceTs: number }
  /** By its last whole minute. Left out by a bot that does not measure it. */
  engine: EngineSpeed | undefined
  /** False when the log goes further back than was read. Then the oldest day shown can lack orders, and days before it are missing. */
  isWhole: boolean
}

/** The newest `days` days in New York, today included. */
export async function readDelays(
  tools: Pick<BotTools, "openDb" | "store" | "viewer">,
  days: number,
  now: number
): Promise<Answer<Delays>> {
  const { store, viewer } = tools
  const sinceTs = now - Math.min(days, REACTION_DAYS) * DAY_MS
  if (!can(viewer, "practice_bot")) return NOT_ALLOWED
  // By the date and not by hours: a day in New York can have 23 or 25 of them.
  const today = Date.parse(newYorkDay(now))
  const firstDay = new Date(today - (days - 1) * DAY_MS)
    .toISOString()
    .slice(0, 10)
  try {
    const [status, deleted, frames] = await Promise.all([
      readBotStatus(store, viewer),
      readDeleted(tools),
      readFrames(store, viewer, { fromTs: sinceTs, toTs: now }),
    ])
    const end = status?.signals?.seq ?? 0
    const last = Math.max(1, end - MOST_READ + 1)
    let entries: SignalEntry[] = []
    let from = end + 1
    let isWhole = end === 0
    while (!isWhole && from > last) {
      const to = from - 1
      from = Math.max(last, from - PAGE)
      const page = await readSignals(store, viewer, from, to)
      entries = [...page, ...entries]
      const [oldest] = page
      isWhole =
        from === 1 ||
        (oldest !== undefined && newYorkDay(oldest.line.ts) < firstDay)
    }
    const kept = withoutRuns(
      entries,
      deleted.map(({ runId }) => runId)
    )
    const timed = kept.flatMap(({ line }) =>
      line.kind === "order" && line.times && line.times.sentTs >= sinceTs
        ? [line.times]
        : []
    )
    return yes({
      reaction: { ...reactionOf(frames, timed), sinceTs },
      engine: status?.engineSpeed,
      days: delayDays(kept).filter(({ day }) => day >= firstDay),
      isWhole,
    })
  } catch (error) {
    logError("reading how long a bot's orders took", error)
    return no(
      503,
      "unreachable",
      "The signal log cannot be read right now. Try again in a minute."
    )
  }
}
