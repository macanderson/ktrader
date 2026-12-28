/**
 * The trades of a finished contract, read over as many runs as it takes.
 *
 * Kalshi lists the newest trades first, and a busy contract has more pages than
 * one run may ask for. So a run that has to stop keeps what it has read, and the
 * next one goes on from the oldest trade in there. The name of a part says which
 * time it covers, so finding the place to go on from takes one list request.
 */
import type { MarketSpec, Print, Side } from "@ktrader/core"
import type { DocumentStore } from "@ktrader/db"
import { jsonDocument } from "@ktrader/db"
import {
  isBoolean,
  isId,
  isInteger,
  isMoment,
  isPrice,
  listOf,
  oneOf,
} from "@ktrader/db/check"
import type { Check } from "@ktrader/db/check"
import type { KalshiRest } from "@ktrader/kalshi/rest"

const PREFIX = "jobs/tapes/"

/** Every trade from `fromTs` to `toTs`. Others at exactly `fromTs` can be missing. */
export interface TapePart {
  name: string
  fromTs: number
  toTs: number
}

/** What is kept of unfinished tapes, by contract. */
export type TapeParts = ReadonlyMap<string, readonly TapePart[]>

/** Id, time, price, quantity, taker, block. Without the names of the fields it takes half the space. */
type SavedPrint = [string, number, number, number, Side, boolean]

const isSide = oneOf<Side>({ yes: true, no: true })
const isSavedPrint: Check<SavedPrint> = (value): value is SavedPrint =>
  Array.isArray(value) &&
  value.length === 6 &&
  isId(value[0]) &&
  isMoment(value[1]) &&
  isPrice(value[2]) &&
  isInteger(value[3]) &&
  isSide(value[4]) &&
  isBoolean(value[5])
const isPart = listOf(isSavedPrint)

const documentOf = (name: string) =>
  jsonDocument<SavedPrint[]>(name, (saved) => (isPart(saved) ? saved : null))

/** "jobs/tapes/<ticker>/<toTs>-<fromTs>.json" */
const nameOf = (ticker: string, toTs: number, fromTs: number): string =>
  `${PREFIX}${ticker}/${toTs}-${fromTs}.json`

export async function listTapeParts(store: DocumentStore): Promise<TapeParts> {
  const parts = new Map<string, TapePart[]>()
  let next: string | null = null
  do {
    const page = await store.list(PREFIX, next)
    for (const { name } of page.documents) {
      const found = /^(.+)\/(\d+)-(\d+)\.json$/.exec(name.slice(PREFIX.length))
      if (!found) continue
      const [, ticker = "", toTs, fromTs] = found
      const part = { name, toTs: Number(toTs), fromTs: Number(fromTs) }
      parts.set(ticker, [...(parts.get(ticker) ?? []), part])
    }
    next = page.next
  } while (next !== null)
  return parts
}

/** The parts that follow on from each other without a gap, newest first. */
function unbroken(parts: readonly TapePart[], closeTs: number): TapePart[] {
  const chain: TapePart[] = []
  for (let toTs = closeTs; ;) {
    // Two runs at the same time can start at the same place. The longer part wins.
    const longest = parts
      .filter((part) => part.toTs === toTs && part.fromTs < toTs)
      .sort((a, b) => a.fromTs - b.fromTs)[0]
    if (!longest) return chain
    chain.push(longest)
    toTs = longest.fromTs
  }
}

export interface TapeRequest {
  store: DocumentStore
  rest: Pick<KalshiRest, "trades">
  spec: MarketSpec
  /** What earlier runs have kept of this contract. */
  parts: readonly TapePart[]
  /** Stops the reading. What has arrived by then is kept for the next run. */
  signal: AbortSignal
}

/**
 * Every trade of a finished contract, oldest first. Null when there was no time
 * for all of them: the next run goes on from here.
 */
export async function readTape(request: TapeRequest): Promise<Print[] | null> {
  const { store, rest, spec, signal } = request
  const { ticker, openTs, closeTs } = spec
  const kept = unbroken(request.parts, closeTs)
  const toTs = kept.at(-1)?.fromTs ?? closeTs
  const arrived: Print[] = []
  let older: Print[]
  try {
    older = await rest.trades(
      ticker,
      {
        fromTs: openTs,
        toTs,
        onPage(prints) {
          for (const print of prints) arrived.push(print)
        },
      },
      signal
    )
  } catch (error) {
    await keep(store, ticker, toTs, arrived)
    if (signal.aborted) return null
    throw error
  }

  const newer = await Promise.all(
    kept.map(async ({ name }) => {
      const { value } = await documentOf(name).load(store)
      // Without this part the chain ends before it, so the next run reads it again.
      if (value === null) await store.remove([name])
      return value
    })
  )
  // Where two parts meet, both can hold the same trades.
  const tape = new Map(older.map((print) => [print.id, print]))
  for (const part of newer) {
    if (part === null) return null
    for (const [id, ts, price, qty, taker, block] of part)
      tape.set(id, { id, ticker, ts, price, qty, taker, block })
  }
  return [...tape.values()].sort((a, b) => a.ts - b.ts)
}

async function keep(
  store: DocumentStore,
  ticker: string,
  toTs: number,
  prints: readonly Print[]
): Promise<void> {
  const fromTs = prints.reduce((first, { ts }) => Math.min(first, ts), toTs)
  // Nothing older than what is there already: the next run would start at the same place.
  if (fromTs === toTs) return
  await documentOf(nameOf(ticker, toTs, fromTs)).save(
    store,
    prints.map(({ id, ts, price, qty, taker, block }) => [
      id,
      ts,
      price,
      qty,
      taker,
      block,
    ])
  )
}

/** Removes what was kept of contracts that nobody waits for any more. */
export async function forgetTapes(
  store: DocumentStore,
  isWaiting: (ticker: string) => boolean
): Promise<void> {
  const names = [...(await listTapeParts(store))].flatMap(([ticker, some]) =>
    isWaiting(ticker) ? [] : some.map(({ name }) => name)
  )
  if (names.length > 0) await store.remove(names)
}
