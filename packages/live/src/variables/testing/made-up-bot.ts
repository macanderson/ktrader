/**
 * The bot's side of the parity tests: messages to the socket that a bot has, what it hears of them, and the table that it
 * would write. The lab's side is `fillSecondTable` over `rowsOf` in `../made-up-hour.ts`.
 */
import { generateKeyPairSync } from "node:crypto"

import type { MarketEvent } from "@ktrader/core/variables/events"
import type { DayTally } from "@ktrader/core/variables/past"
import { createSeconds } from "@ktrader/core/variables/seconds"
import type { SecondsOptions } from "@ktrader/core/variables/seconds"
import type { FactsFeed } from "@ktrader/kalshi/facts-feed"
import { KalshiSocket } from "@ktrader/kalshi/socket"
import type { SocketEvent } from "@ktrader/kalshi/socket"
import { ScriptLine } from "@ktrader/kalshi/testing/script-line"
import { StepClock } from "@ktrader/kalshi/testing/step-clock"
import { closeOf } from "@ktrader/kalshi/tickers"

import type { Step } from "../made-up-hour"
import { toTableRow } from "../second-table"
import type { TableRow } from "../second-table"

/**
 * The socket calls `lose` where the line broke, and does not pass on yet which facts are gone. Here that is done for it:
 * the event `gap` at the moment of the call. Take this away once the socket sends it.
 */
const tellingGaps = (
  feed: FactsFeed,
  hear: (event: MarketEvent) => void,
  now: () => number
): FactsFeed => ({
  hear: (message, seenTs) => feed.hear(message, seenTs),
  lose(series) {
    const tickers = feed.lose(series)
    if (tickers.length > 0)
      hear({ type: "gap", stream: "facts", tickers, seenTs: now() })
    return tickers
  },
  get held() {
    return feed.held
  },
  get untimed() {
    return feed.untimed
  },
})

/** Plays the messages to the socket that a bot has, at the moments they came. */
export function playToBot(
  steps: readonly Step[],
  {
    follow,
    series = "KXTEST15M",
    index = "TESTI",
    isHeard = true,
    factsFeed,
  }: {
    /** The markets whose books and trades it asks for. */
    follow: readonly string[]
    series?: string
    index?: string
    isHeard?: boolean
    factsFeed?: FactsFeed
  }
) {
  const clock = new StepClock((steps[0]?.at ?? 0) - 1_000)
  const line = new ScriptLine()
  const heard: MarketEvent[] = []
  const events: SocketEvent[] = []
  const hear = (event: MarketEvent): void => void heard.push(event)
  const socket = new KalshiSocket({
    // Never used to sign anything: a scripted line needs no signature.
    credentials: {
      keyId: "script",
      privateKey: generateKeyPairSync("ed25519").privateKey,
    },
    url: "wss://script.test",
    now: clock.now,
    timers: clock.timers,
    random: () => 1,
    dial: line.dial,
    timing: { silenceMs: 1e9, retryMs: 10, longestRetryMs: 40 },
    index,
    series: [series],
    onEvent: (event) => events.push(event),
    ...(isHeard && { onMarketEvent: hear }),
    factsFeed: factsFeed && tellingGaps(factsFeed, hear, clock.now),
  })
  socket.follow({ books: follow, trades: follow })
  socket.start()
  const sids = new Map<string, number>()
  let answered = 0
  for (const step of steps) {
    clock.runUntil(step.at)
    switch (step.type) {
      case "connected":
        line.open()
        break
      case "disconnected":
        line.drop()
        break
      case "subscribed":
        for (const { id, cmd, params } of line.sent.slice(answered)) {
          if (cmd !== "subscribe") continue
          const [channel] = (params as { channels: string[] }).channels
          sids.set(channel ?? "", Number(id))
          line.hear({ id, type: "subscribed", msg: { channel, sid: id } })
        }
        answered = line.sent.length
        break
      case "message": {
        const { channel, kind, seq, msg, sentTs, isOwn } = step
        if (isOwn) break
        const sid = sids.get(channel)
        line.hear({ type: kind, sid, seq, msg, sending_ts_ms: sentTs })
        break
      }
    }
  }
  // Stopping is a gap, too, and the hour goes on after its last message.
  const told = { heard: [...heard], events: [...events] }
  socket.stop()
  return told
}

/** The table that a bot would write, with what it heard. Its tallies can come late, and it can name its columns. */
export function tableOfBot(
  heard: readonly MarketEvent[],
  tallies: readonly DayTally[],
  until: number,
  {
    registry,
    late = -Infinity,
    only,
  }: { late?: number } & Pick<SecondsOptions, "registry" | "only">
) {
  let isThere = late === -Infinity
  const seconds = createSeconds({
    registry,
    closeOf,
    tallies: (asset) =>
      isThere ? tallies.filter((one) => one.asset === asset) : [],
    only,
    // As a bot does: it reads none of its own.
    makesTallies: false,
  })
  const rows = [
    ...heard.flatMap((event) => {
      if (isThere || event.seenTs < late) return seconds.hear(event)
      isThere = true
      return [...seconds.renewPast(late), ...seconds.hear(event)]
    }),
    ...seconds.advance(until + 1),
  ].map((row) => toTableRow(row, seconds.columns, registry.id))
  return {
    rows,
    columns: [...seconds.columns.market, ...seconds.columns.index],
  }
}

export const sorted = (rows: readonly TableRow[]): string[] =>
  rows.map((row) => JSON.stringify([row.recv_ns, row.ticker, row])).sort()
