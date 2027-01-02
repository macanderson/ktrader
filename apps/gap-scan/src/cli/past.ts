/**
 * Checks the declared list against contracts that were settled already: puts them on their lines
 * as the scanner does and adds up what every group really paid. One that paid less than its
 * floor shows that the list is wrong, and by how much.
 *
 *   pnpm --filter gap-scan past [--from 2026-11-27] [--to 2026-12-05] [--series KXWTI,KXWTIW]
 *
 * It reads public lists only, and nothing that closed from 6 December 2026 on: those weeks are
 * kept for tests. Bitcoin's 15 minutes are never read.
 */
import { setTimeout as sleep } from "node:timers/promises"

import { KalshiRest } from "@ktrader/kalshi/rest"
import {
  optional,
  readPrice,
  readRows,
  readText,
  type Row,
} from "@ktrader/kalshi/wire"

import { marketFrom, readSeries } from "../listing"
import { checkPast, type PastEvent } from "../past"
import { FAMILIES } from "../rules/families"
import { MARGIN } from "../rules/margin"

const LAST_DAY = "2026-12-05"
const DAY = 86_400_000

const flag = (name: string): string | undefined => {
  const at = process.argv.indexOf(`--${name}`)
  return at === -1 ? undefined : process.argv[at + 1]
}

async function main(): Promise<void> {
  const from = Date.parse(flag("from") ?? "2026-11-27")
  const to = Date.parse(flag("to") ?? LAST_DAY) + DAY
  if (to > Date.parse(LAST_DAY) + DAY)
    throw new Error(`Nothing after ${LAST_DAY} may be read here.`)
  const only = flag("series")?.split(",")
  // One family after the other, so that only its contracts are in memory.
  const asked = [
    ...FAMILIES.map(({ series }) => series),
    [...MARGIN.winners, ...MARGIN.spreads],
  ].map((all) => all.filter((series) => only?.includes(series) ?? true))
  const rest = new KalshiRest()
  const facts = await readSeries(rest)
  const cutoff = await rest.read("/historical/cutoff")
  const settledTs = Date.parse(readText(cutoff, "market_settled_ts"))
  for (const family of asked) {
    const events: PastEvent[] = []
    for (const series of family) {
      const fact = facts.get(series)
      if (!fact) continue
      const found = await settled(rest, series, from, to, from < settledTs)
      events.push(...eventsOf(found, { series, ...fact }, from, to))
    }
    const { families, wrong } = checkPast(events)
    for (const [name, counts] of Object.entries(families))
      process.stdout.write(`${name} ${JSON.stringify(counts)}\n`)
    for (const one of wrong.slice(0, 20)) process.stdout.write(`  ${one}\n`)
  }
}

function eventsOf(
  rows: readonly Row[],
  facts: Pick<PastEvent, "series" | "terms" | "fees">,
  from: number,
  to: number
): PastEvent[] {
  const events = new Map<string, PastEvent>()
  for (const row of rows) {
    const market = marketFrom(row)
    const paid = optional(readPrice, row, "settlement_value_dollars")
    if (market === null || paid === null) continue
    if (market.closeTs < from || market.closeTs >= to) continue
    const ticker = readText(row, "event_ticker")
    const event: PastEvent = events.get(ticker) ?? {
      ticker,
      ...facts,
      isExclusive: false,
      markets: [],
      paid: new Map(),
    }
    event.markets.push(market)
    event.paid.set(market.ticker, paid)
    events.set(ticker, event)
  }
  return [...events.values()]
}

/** A busy series has tens of thousands, so the pages are read with a pause between them. */
async function settled(
  rest: KalshiRest,
  series: string,
  from: number,
  to: number,
  isOld: boolean
): Promise<Row[]> {
  const found: Row[] = []
  for (const path of isOld ? ["/historical/markets", "/markets"] : ["/markets"])
    for (let cursor: string | null = null; ;) {
      const body: Row = await rest.read(path, {
        query: {
          series_ticker: series,
          limit: 1_000,
          cursor,
          ...(path === "/markets" && {
            status: "settled",
            min_close_ts: Math.floor(from / 1_000),
            max_close_ts: Math.floor(to / 1_000) - 1,
          }),
        },
      })
      const page = readRows(body, "markets")
      found.push(...page)
      cursor = optional(readText, body, "cursor")
      const oldest = Math.min(
        ...page.map((row) => Date.parse(String(row.close_time)))
      )
      // The archive is in order of time, the newest first.
      const isPast = path !== "/markets" && oldest < from
      if (cursor === null || cursor === "" || page.length === 0 || isPast) break
      await sleep(300)
    }
  return found
}

await main()
