/**
 * Lists the series whose contracts could form groups and whose rules nobody has read for the
 * scanner yet, the most traded first. That is what to add to `families.ts` next.
 *
 *   pnpm --filter gap-scan survey [how many]
 */
import { setTimeout as sleep } from "node:timers/promises"

import { KalshiRest } from "@ktrader/kalshi/rest"

import { readOpen, readSeries } from "../listing"
import { linesFrom } from "../rules/lines"

const most = Number(process.argv[2] ?? 40)
const rest = new KalshiRest()
const series = await readSeries(rest)
const { events } = await readOpen(rest, series, async () => sleep(500))
const all = new Map<
  string,
  { volume: number; books: number; lines: number; example: string }
>()
for (const { line, volume } of linesFrom(events).lines) {
  const [first] = line.contracts
  if (line.rules.inside.certainty !== "unconfirmed" || !first) continue
  const of = all.get(first.series) ?? {
    volume: 0,
    books: 0,
    lines: 0,
    example: line.rules.id,
  }
  of.volume += volume
  of.books += line.contracts.length
  of.lines++
  all.set(first.series, of)
}
const rows = [...all].sort(([, a], [, b]) => b.volume - a.volume)
for (const [name, { volume, books, lines, example }] of rows.slice(0, most))
  process.stdout.write(
    `${name} (terms ${series.get(name)?.terms ?? "unknown"}): ${String(Math.round(volume))} contracts in a day, ${String(books)} books on ${String(lines)} lines. ${example}\n`
  )
