/**
 * One made-up stretch of bad weather between our socket and Kalshi, from a seed.
 * The real `KalshiSocket` follows a few markets on a `ShakyKalshi` while the line
 * drops, loses, repeats and holds back messages and answers come late, twice or
 * never. Then the weather clears and the exchange comes to rest.
 *
 * The rule that must hold: an order book that the socket hands out as current is
 * one the exchange really had, and once all is quiet it is the one the exchange
 * has now. When the socket cannot be sure it has to hand out nothing. On the way
 * no trade and no index reading may be passed on twice.
 */
import { generateKeyPairSync } from "node:crypto"

import type { Book, BookLevel, Price, Qty } from "@ktrader/core"
import { createRandom } from "@ktrader/core/testing/random"

import type { Timing } from "../connection"
import { KalshiSocket } from "../socket"
import type { SocketEvent } from "../socket"
import { NOON } from "./markets"
import { bookMark, ShakyKalshi } from "./shaky-kalshi"
import type { Habits, Weather } from "./shaky-kalshi"
import { StepClock } from "./step-clock"

/** Hourly contracts, which count as open all the time. */
const TICKERS = [60_000, 60_250, 60_500].map(
  (strike) => `KXBTCD-27JAN0513-T${strike}`
)
/** Never used: the line is made up. */
const KEY = {
  keyId: "storm",
  privateKey: generateKeyPairSync("ed25519").privateKey,
}

const SECOND = 1_000
/** Five times as fast as the real thing, so that more goes wrong in a short run. */
const QUICK: Timing = {
  silenceMs: 5 * SECOND,
  answerMs: SECOND,
  retryMs: 100,
  longestRetryMs: 6 * SECOND,
  refusedMs: 12 * SECOND,
  spacingMs: 50,
  stableMs: 6 * SECOND,
  tickMs: 50,
}
/** The real answer time, which decides how long Kalshi may stall. */
const ANSWER = 5 * SECOND

export interface StormResult {
  seed: number
  /** What broke the rule, or null when it held. */
  problem: string | null
  /** How many times a book was checked against the exchange. */
  checks: number
  /** How many lines the socket opened. */
  connections: number
  /** Everything that happened, when asked for. */
  notes: string[]
}

/** Thrown at the first broken rule, to end the run there. */
class Broken extends Error {}

export function runStorm(seed: number, keepNotes = false): StormResult {
  const theirs = createRandom(seed)
  const ours = createRandom(seed ^ 0x5bd1e995)
  const random = (): number => theirs.uniform()
  const chance = (p: number): boolean => random() < p
  const below = (n: number): number => Math.floor(random() * n)
  const some = (most: number): number => (chance(0.5) ? 0 : random() * most)

  const isQuick = chance(0.5)
  const answerMs = isQuick ? QUICK.answerMs : ANSWER
  const weather: Weather = {
    lost: some(0.03),
    repeated: some(0.03),
    late: some(0.03),
    lateMs: 1 + below(3 * SECOND),
    ignored: some(0.15),
    stalled: some(0.25),
    stallMs: 1 + below(2 * answerMs),
    refused: some(0.4),
    cutsPerMinute: some(6),
    endsPerMinute: some(6),
    unsaid: some(0.5),
    blackoutsPerMinute: some(3),
    blackoutMs: 1 + below(4 * SECOND),
  }
  const habits: Habits = {
    again:
      (["joins", "opens another", "is refused"] as const)[below(3)] ?? "joins",
    booksOnAdd: chance(0.5),
    bookFirst: chance(0.5),
  }

  const clock = new StepClock(NOON + 60 * SECOND)
  const notes: string[] = []
  const note = keepNotes
    ? (line: string): void => {
        notes.push(`${clock.now() - NOON} ${line}`)
      }
    : undefined
  note?.(`weather ${JSON.stringify(weather)}`)
  note?.(`${JSON.stringify(habits)} ${isQuick ? "quick" : "real"} timing`)
  const prints = new Set<string>()
  let indexTs = 0
  let checks = 0
  const check = (book: Book, where: string): void => {
    checks += 1
    if (kalshi.had(book.ticker, mark(book))) return
    throw new Broken(
      `${where} is a book of ${book.ticker} that Kalshi never had: ${show(book)}`
    )
  }
  const kalshi = new ShakyKalshi({
    clock,
    random,
    tickers: TICKERS,
    weather,
    habits,
    // A book only changes when a message about its market arrives.
    onHeard: (ticker) => {
      const book = ticker === null ? null : socket.book(ticker)
      if (book) check(book, "The socket's answer")
    },
    note,
  })
  const socket = new KalshiSocket({
    credentials: KEY,
    url: "wss://shaky.test",
    now: clock.now,
    random: () => ours.uniform(),
    dial: kalshi.dial,
    timers: clock.timers,
    timing: isQuick ? QUICK : {},
    onEvent: (event: SocketEvent) => {
      if (event.type === "book") check(event.book, "An event")
      else if (event.type === "prints")
        for (const { id } of event.prints) {
          if (prints.has(id)) throw new Broken(`${id} was passed on twice.`)
          prints.add(id)
        }
      else if (event.type === "index") {
        const { ts } = event.tick
        if (ts <= indexTs)
          throw new Broken(`The index of ${ts} came after that of ${indexTs}.`)
        indexTs = ts
      }
    },
  })

  let followed: string[] = []
  const follow = (tickers: string[]): void => {
    followed = tickers
    note?.(`follow ${tickers.join(" ")}`)
    socket.follow({ books: tickers, trades: tickers })
  }
  let isChanging = true
  const changeMind = (): void => {
    if (!isChanging) return
    const next = TICKERS.filter(() => chance(0.6))
    if (chance(0.05)) {
      note?.("stop and start again")
      socket.stop()
      clock.at(clock.now() + below(500), () => {
        socket.start()
      })
    }
    if (chance(0.3)) {
      // Away and back at once, as when the list of markets is read twice.
      const [first] = followed
      follow(followed.filter((ticker) => ticker !== first))
      const before = followed
      clock.at(clock.now() + below(400), () => {
        if (isChanging && followed === before) follow(next)
      })
    } else follow(next)
    clock.at(clock.now() + 200 + below(isQuick ? 3_000 : 8_000), changeMind)
  }

  /** Whether the list of markets stays as it is once the weather clears, so that no command of ours shows what went wrong last. */
  const settlesEarly = chance(0.5)
  const stormMs = (isQuick ? 20 : 45) * SECOND
  const start = clock.now()
  let problem: string | null = null
  try {
    follow(TICKERS.filter(() => chance(0.7)))
    socket.start()
    clock.at(start + below(2_000), changeMind)
    clock.runUntil(start + stormMs)
    kalshi.calm()
    if (settlesEarly) isChanging = false
    // Long enough for held-back messages to arrive and for a hole to show at the next message.
    clock.runUntil(start + stormMs + 5 * SECOND)
    isChanging = false
    if (followed.length === 0) follow(TICKERS)
    kalshi.rest()
    // Long enough for the longest pause between two attempts.
    clock.runUntil(clock.now() + (isQuick ? 20 : 75) * SECOND)
    for (const ticker of followed) {
      const book = socket.book(ticker)
      if (book === null)
        throw new Broken(`In the end there is no book of ${ticker}.`)
      if (!kalshi.has(ticker, mark(book))) {
        const { bid, ask } = kalshi.truth(ticker)
        const truth = `${levels(bid)} | ${levels(ask)}`
        throw new Broken(
          `In the end the book of ${ticker} is ${show(book)} and Kalshi's is ${truth}`
        )
      }
    }
    const { problem: complaint } = socket.status()
    if (complaint !== null)
      throw new Broken(`In the end the socket is not live: ${complaint}`)
  } catch (error) {
    if (!(error instanceof Broken)) throw error
    problem = error.message
  }
  socket.stop()
  return { seed, problem, checks, connections: kalshi.connections, notes }
}

const pairs = (side: readonly BookLevel[]): [Price, Qty][] =>
  side.map(({ price, qty }) => [price, qty])

const mark = ({ bids, asks }: Book): number =>
  bookMark(pairs(bids), pairs(asks))

const levels = (side: readonly (readonly [Price, Qty])[]): string =>
  side.map(([price, qty]) => `${price}x${qty}`).join(" ")

const show = ({ bids, asks }: Book): string =>
  `${levels(pairs(bids))} | ${levels(pairs(asks))}`
