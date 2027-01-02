/**
 * What the scanner takes of its machine: replays recorded messages of the tape (`apps/tape`)
 * through the books of what is open now and prints messages, processor time and memory. It never
 * prints a gap: how many there are is for the registered experiment to count.
 *
 *   sort -m -n -k1,1 <(zstd -dc a.tsv.zst) <(zstd -dc b.tsv.zst) | pnpm --filter gap-scan load
 *
 * Take files that begin at a full hour: that is when the tape holds every book in full. A line is
 * parsed only when its contract is one that the scanner would watch, so nothing sealed is read.
 */
import { createInterface } from "node:readline"
import { setTimeout as sleep } from "node:timers/promises"

import { GapScanner } from "@ktrader/core/gap-scan/scanner"
import { KalshiRest } from "@ktrader/kalshi/rest"
import { asRow } from "@ktrader/kalshi/wire"

import { chooseLines } from "../choose"
import { readLimits } from "../config"
import { readBook } from "../feed"
import { readOpen, readSeries } from "../listing"
import { linesFrom } from "../rules/lines"

const TICK_MS = 50
const nothing = (): void => undefined

const rest = new KalshiRest()
const { events } = await readOpen(rest, await readSeries(rest), async () =>
  sleep(200)
)
const { lines, books } = chooseLines(
  linesFrom(events).lines,
  readLimits(process.env)
)
const scanner = new GapScanner("load", {
  onOpen: nothing,
  onClose: nothing,
  onTry: nothing,
  onPaid: nothing,
  onIgnored: nothing,
  onDoubt: nothing,
})
const wanted = new Set(
  lines.flatMap(({ line }) => line.contracts.map(({ ticker }) => ticker))
)

let now = 0
let firstTs: number | null = null
let tickedTs = 0
let all = 0
let handled = 0
let busiest = 0
let second = { at: 0, count: 0 }
let used = process.cpuUsage()
let toldAt = 0
for await (const text of createInterface({ input: process.stdin })) {
  const tab = text.indexOf("\t")
  const ticker = /"market_ticker":"([^"]+)"/.exec(text)?.[1]
  all++
  if (ticker === undefined || !wanted.has(ticker)) continue
  // The time of the tape is in nanoseconds, which a number cannot hold whole.
  now = Math.max(now, Number(text.slice(0, tab - 6)))
  if (firstTs === null) {
    firstTs = tickedTs = now
    scanner.setLines(
      lines.map(({ line }) => line),
      now
    )
    used = process.cpuUsage()
  }
  scanner.proven(now)
  const row = asRow(JSON.parse(text.slice(tab + 1)), "line")
  const type = String(row.type)
  if (type !== "orderbook_snapshot" && type !== "orderbook_delta") continue
  handled++
  const at = Math.floor(now / 1_000)
  if (at !== second.at) second = { at, count: 0 }
  busiest = Math.max(busiest, ++second.count)
  readBook(
    { type, msg: row.msg },
    {
      onBook: (name, bids, asks) => {
        scanner.snapshot(name, bids, asks, now)
      },
      onChange: (name, side, price, delta, ts) => {
        // One that was never sent whole in this piece of tape is not known, as after a break.
        scanner.change(name, side, price, delta, Math.min(ts ?? now, now), now)
      },
    }
  )
  if (now - tickedTs >= TICK_MS) {
    tickedTs = now
    scanner.tick(now)
  }
  if (at - toldAt >= 10) {
    const { user, system } = process.cpuUsage(used)
    const ms = (user + system) / 1_000
    process.stdout.write(
      `${new Date(now).toISOString()} ${String(scanner.bookCount)} books, ${String(handled)} of ${String(all)} messages, ${ms.toFixed(0)} ms of processor, ${String(Math.round(process.memoryUsage.rss() / 1_048_576))} MB\n`
    )
    toldAt = at
  }
}
const { user, system } = process.cpuUsage(used)
const seconds = Math.max(1, (now - (firstTs ?? now)) / 1_000)
process.stdout.write(
  `${String(books)} books wanted on ${String(lines.length)} lines, ${String(scanner.bookCount)} in the tape. ${String(Math.round(handled / seconds))} messages a second, ${String(busiest)} in the busiest. ${(((user + system) / 1_000_000 / seconds) * 100).toFixed(1)}% of one processor, which includes unpacking ${String(all)} lines. ${String(Math.round(process.memoryUsage.rss() / 1_048_576))} MB.\n`
)
