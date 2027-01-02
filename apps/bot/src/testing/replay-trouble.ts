/** What can go wrong on the way to the bot, one kind at a time. Each takes what the hub sends and gives it back with the trouble in it. */
import type { LiveEvent } from "@ktrader/core"
import type { DocumentStore } from "@ktrader/db"

import { inOrder } from "./replay-feed"
import type { Arrival } from "./replay-feed"
import { MINUTE } from "./replay-markets"

const isPrice = ({ type }: LiveEvent): boolean =>
  type === "quotes" || type === "book"

/** Every price arrives `ms` after the moment it is from. */
export const pricesLate = (feed: readonly Arrival[], ms: number): Arrival[] =>
  inOrder(
    feed.map((one) => (isPrice(one.event) ? { ...one, at: one.at + ms } : one))
  )

/** Every price arrives twice: on time, and once more `ms` later, when newer ones are there already. */
export const pricesRepeated = (
  feed: readonly Arrival[],
  ms: number
): Arrival[] =>
  inOrder([
    ...feed,
    ...feed
      .filter(({ event }) => isPrice(event))
      .map((one) => ({ ...one, at: one.at + ms })),
  ])

/** The index says nothing for `ms`, starting `from` after every full minute. A negative `from` is before it. */
export const indexSilent = (
  feed: readonly Arrival[],
  from: number,
  ms: number
): Arrival[] =>
  feed.filter(({ at, event }) => {
    if (event.type !== "index") return true
    const into = (((at - from) % MINUTE) + MINUTE) % MINUTE
    return into >= ms
  })

/** From `from` until `to` the store says nothing, and each request ends in an error after `timeoutMs`, as at the real one (`TIMEOUT_MS` in `packages/db/src/store-parts.ts`). The timers are the test's own. */
export function storeAway(
  store: DocumentStore,
  now: () => number,
  { from, to, timeoutMs }: { from: number; to: number; timeoutMs: number }
): DocumentStore {
  const answers = async (): Promise<void> => {
    if (now() < from || now() >= to) return
    await new Promise((done) => {
      setTimeout(done, timeoutMs)
    })
    throw new Error("The store did not answer.")
  }
  return {
    kind: store.kind,
    read: async (name) => (await answers(), store.read(name)),
    list: async (prefix, next) => (await answers(), store.list(prefix, next)),
    write: async (name, body) => (await answers(), store.write(name, body)),
    compareAndSwap: async (name, body, expected) => (
      await answers(),
      store.compareAndSwap(name, body, expected)
    ),
    remove: async (names) => (await answers(), store.remove(names)),
  }
}

/** Every read from the store takes `readMs` and every write `writeMs`. The timers are the test's own. */
export function slowStore(
  store: DocumentStore,
  { readMs = 0, writeMs = 0 }: { readMs?: number; writeMs?: number }
): DocumentStore {
  const wait = async (ms: number): Promise<void> => {
    if (ms > 0)
      await new Promise((done) => {
        setTimeout(done, ms)
      })
  }
  return {
    kind: store.kind,
    async read(name) {
      await wait(readMs)
      return store.read(name)
    },
    async list(prefix, next) {
      await wait(readMs)
      return store.list(prefix, next)
    },
    async write(name, body) {
      await wait(writeMs)
      return store.write(name, body)
    },
    async compareAndSwap(name, body, expected) {
      await wait(writeMs)
      return store.compareAndSwap(name, body, expected)
    },
    async remove(names) {
      await wait(writeMs)
      return store.remove(names)
    },
  }
}
