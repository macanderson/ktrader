/**
 * A stand-in exchange, a clock that only runs when told to and a store, for
 * tests of one shift at a time. `relay.ts` runs many shifts on a bad line.
 */
import { generateKeyPairSync } from "node:crypto"

import { createRandom } from "@ktrader/core/testing/random"
import { memoryStore } from "@ktrader/db/blob"
import type { DocumentStore } from "@ktrader/db/blob"
import { FAIR_WEATHER, ShakyKalshi } from "@ktrader/kalshi/testing/shaky-kalshi"
import type { Weather } from "@ktrader/kalshi/testing/shaky-kalshi"
import { StepClock } from "@ktrader/kalshi/testing/step-clock"

import { HOUR, readLine, SECOND } from "../../format"
import type { Line } from "../../format"
import { listParts } from "../packer"
import { unpackPart } from "../parts"
import type { Part } from "../parts"
import { Shift } from "../shift"
import type { ShiftOptions } from "../shift"

export const FAMILY = "KXBTCD"
export const TICKERS = [60_000, 60_250].map(
  (strike) => `${FAMILY}-27JAN0513-T${strike}`
)
/** Never used: the line is made up. */
const KEY = {
  keyId: "stage",
  privateKey: generateKeyPairSync("ed25519").privateKey,
}

export interface Stage {
  clock: StepClock
  kalshi: ShakyKalshi
  store: DocumentStore
  /** What the shift logged, as "level text". */
  log: string[]
  /** Starts a shift now. It records for `lifeMs` unless `options` say otherwise. */
  shift: (lifeMs: number, options?: Partial<ShiftOptions>) => Shift
  /** Lets the clock run until `ts`, and lets the store and Kalshi's lists answer on the way. */
  run: (ts: number) => Promise<void>
  /** A shift's stored parts of one stream, in order. Throws when one cannot be read. */
  parts: (shift: string, stream?: string) => Promise<Part[]>
  /** The recorded lines in those parts. */
  lines: (shift: string, stream?: string) => Promise<Line[]>
}

const drain = (): Promise<void> =>
  new Promise((resolve) => {
    setImmediate(resolve)
  })

export function stage(
  start: number,
  weather: Partial<Weather> = {},
  store: DocumentStore = memoryStore()
): Stage {
  const clock = new StepClock(start)
  const random = createRandom(11)
  const kalshi = new ShakyKalshi({
    clock,
    random: () => random.uniform(),
    tickers: TICKERS,
    weather: { ...FAIR_WEATHER, ...weather },
    habits: { again: "joins", booksOnAdd: true, bookFirst: true },
  })
  const rows = TICKERS.map((ticker) => ({
    ticker,
    open_time: new Date(start - HOUR).toISOString(),
    close_time: new Date(start + 30 * HOUR).toISOString(),
    status: "active",
  }))
  const log: string[] = []
  const names = createRandom(5)
  const made: Stage = {
    clock,
    kalshi,
    store,
    log,
    shift: (lifeMs, options = {}) =>
      new Shift({
        credentials: KEY,
        socketUrl: "wss://shaky.test",
        rest: { list: () => Promise.resolve(rows) },
        store,
        clock: {
          now: clock.now,
          every: clock.timers.every,
          after: clock.timers.after,
        },
        random: () => names.uniform(),
        log: (level, text) => {
          log.push(`${level} ${text}`)
        },
        families: [FAMILY],
        coins: ["BTC"],
        indexIds: { BTC: "BRTI" },
        verifyMs: 0,
        listMs: 300 * SECOND,
        endTs: clock.now() + lifeMs,
        lastWriteTs: clock.now() + lifeMs + 20 * SECOND,
        dial: kalshi.dial,
        timers: clock.timers,
        // No real exchange is ever dialled in a test.
        spotExchanges: () => [],
        ...options,
      }),
    async run(ts) {
      while (clock.now() < ts) {
        clock.runUntil(Math.min(ts, clock.now() + 100))
        await drain()
      }
      for (let i = 0; i < 5; i++) await drain()
    },
    async parts(shift, stream = FAMILY) {
      const found: Part[] = []
      const hours = (await listParts(store)).get(stream)
      for (const hour of [...(hours?.keys() ?? [])].sort())
        for (const name of [
          ...(hours?.get(hour)?.get(shift)?.values() ?? []),
        ].sort((a, b) => a.n - b.n)) {
          const body = (await store.read(name.name))?.body
          const part = body && unpackPart(body, name)
          if (!part) throw new Error(`The part ${name.name} cannot be read.`)
          found.push(part)
        }
      return found
    },
    async lines(shift, stream = FAMILY) {
      return (await made.parts(shift, stream)).flatMap((part) =>
        part.lines.map(readLine)
      )
    },
  }
  return made
}
