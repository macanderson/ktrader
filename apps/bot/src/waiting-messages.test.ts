/**
 * Kalshi's messages wait there for some seconds before they leave, while its answers to our
 * pings go past them. The computer's clock is right all the time. The bot may neither take the
 * wait for a difference between the clocks nor an old price for a new one, on the line that it
 * has and on every later one. `connection.ts` in packages/kalshi and `clock.ts` do that together.
 */
import { generateKeyPairSync } from "node:crypto"

import { quoteAge } from "@ktrader/core"
import type { Quote } from "@ktrader/core"
import type { Dial } from "@ktrader/kalshi/connection"
import { KalshiSocket } from "@ktrader/kalshi/socket"
import { StepClock } from "@ktrader/kalshi/testing/step-clock"
import { describe, expect, it } from "vitest"

import { kalshiClock } from "./clock"

const NOON = Date.UTC(2026, 11, 1, 12)
const MARKET = "KXBTC15M-26DEC010715-15"
const BOOKS = "orderbook_delta"
const KEY = generateKeyPairSync("ed25519").privateKey
/** From Kalshi to the bot, and from the bot to Kalshi and back. */
const [HERE_MS, ROUND_MS] = [30, 60]

interface Trouble {
  /** How long a message waits at Kalshi before it leaves. */
  waitsMs: number
  /** How far Kalshi's own clock is ahead of the true time. */
  aheadMs: number
  /** All lines get their messages out of one queue, so a new one begins with those from before it was dialed. */
  isShared: boolean
}

/** `lines` sockets of one process, as the hub has one for each coin, and one clock for all of them. */
function bot(lines: number, changes: Partial<Trouble> = {}) {
  const time = new StepClock(NOON)
  const clock = kalshiClock({ ...time.timers, now: time.now })
  const kalshi: Trouble = {
    waitsMs: 0,
    aheadMs: 0,
    isShared: false,
    ...changes,
  }
  let dialed = 0

  /** Kalshi's end of a line with one order book, which changes five times a second. */
  const dial: Dial = (events) => {
    dialed += 1
    const dialedTs = time.now()
    let isUp = false
    let sid = 0
    let seq = 0
    /** Messages leave in the order in which they were written. */
    let leavesTs = 0
    const say = (message: object, writtenTs = time.now()): void => {
      leavesTs = Math.max(leavesTs, writtenTs + kalshi.waitsMs)
      const sending_ts_ms = writtenTs + kalshi.aheadMs
      time.at(leavesTs + HERE_MS, () => {
        if (isUp)
          events.onMessage(JSON.stringify({ ...message, sending_ts_ms }))
      })
    }
    const sayBook = (type: string, msg: object, extra: object = {}): void => {
      seq += 1
      const from = kalshi.isShared ? time.now() - kalshi.waitsMs : time.now()
      say(
        { ...extra, type, sid, seq, msg: { market_ticker: MARKET, ...msg } },
        from
      )
    }
    const sayWhole = (extra: object = {}): void => {
      const sides = {
        yes_dollars_fp: [["0.4500", "10.00"]],
        no_dollars_fp: [["0.5300", "10.00"]],
      }
      sayBook("orderbook_snapshot", sides, extra)
    }
    const stop = time.timers.every(200, () => {
      const level = { price_dollars: "0.4500", delta_fp: "1.00", side: "yes" }
      if (isUp && sid !== 0) sayBook(BOOKS, level)
    })
    time.at(dialedTs + 80, () => {
      isUp = true
      events.onOpen()
    })
    return {
      send: (text) => {
        const { id, cmd, params } = JSON.parse(text) as {
          id: number
          cmd: string
          params: { channels?: [string]; action?: string }
        }
        time.at(time.now() + HERE_MS, () => {
          const channel = params.channels?.[0]
          if (cmd === "subscribe")
            say({ id, type: "subscribed", msg: { channel, sid: id } })
          if (channel === BOOKS) {
            sid = id
            sayWhole()
          } else if (params.action === "get_snapshot") sayWhole({ id })
        })
      },
      ping: (text) => {
        time.at(time.now() + ROUND_MS, () => {
          if (isUp) events.onPong(text)
        })
      },
      cut: () => {
        isUp = false
        stop()
        events.onClose(null)
      },
    }
  }

  const prices: (Quote | null)[] = []
  const sockets = Array.from({ length: lines }, (_, n) => {
    prices.push(null)
    const socket = new KalshiSocket({
      credentials: { keyId: "script", privateKey: KEY },
      onEvent: (event) => {
        if (event.type === "quotes") prices[n] = event.quotes.at(-1) ?? null
      },
      now: () => clock.now(),
      measure: clock.measure,
      random: () => 0.5,
      dial,
      timers: time.timers,
    })
    socket.follow({ books: [MARKET] })
    socket.start()
    return socket
  })

  return {
    kalshi,
    /** Kalshi's answers over REST say that the computer's clock is right. */
    witness: () => clock.measure.witness(-400, 700),
    dialed: () => dialed,
    offMs: () => clock.now() - time.now(),
    /** How old the bot takes its youngest price for. */
    ageMs: () =>
      Math.min(
        ...prices.map((price) =>
          price ? quoteAge(price, clock.now()) : Infinity
        )
      ),
    isLive: () => sockets.some((socket) => socket.status().isLive),
    /** Lets time pass, and looks ten times a second. */
    run: (seconds: number, look: () => void = () => undefined): void => {
      for (let n = 0; n < seconds * 10; n++) {
        time.runUntil(time.now() + 100)
        look()
      }
    },
  }
}

describe("messages that wait at Kalshi", () => {
  it.each(
    [1, 3].flatMap((lines) =>
      [5_000, 20_000].flatMap((waitsMs) =>
        [false, true].map((isShared) => ({ lines, waitsMs, isShared }))
      )
    )
  )(
    "neither move the bot's clock nor pass for new: $waitsMs ms on $lines lines, one queue for all of them: $isShared",
    ({ lines, waitsMs, isShared }) => {
      const { kalshi, dialed, offMs, ageMs, isLive, run } = bot(lines, {
        isShared,
      })
      run(60)
      expect(offMs()).toBe(0)
      expect(ageMs()).toBeLessThan(1_000)
      kalshi.waitsMs = waitsMs
      // Until the first of them is here, the line looks like a quiet one.
      run(waitsMs / 1_000 + 1, () => {
        expect(offMs()).toBe(0)
      })
      run(100, () => {
        expect(offMs()).toBe(0)
        expect(ageMs()).toBeGreaterThan(waitsMs - 500)
      })
      expect(isLive()).toBe(false)
      // A line on which all of them wait is given up now and then: the next one may be better.
      expect(dialed()).toBeGreaterThan(lines)
      kalshi.waitsMs = 0
      run(30, () => {
        expect(offMs()).toBe(0)
      })
      expect(ageMs()).toBeLessThan(1_000)
      expect(isLive()).toBe(true)
    }
  )

  it.each(
    [1, 3].flatMap((lines) =>
      [6_500, 8_000, 20_000].flatMap((waitsMs) =>
        [false, true].map((isShared) => ({ lines, waitsMs, isShared }))
      )
    )
  )(
    "do neither when they wait from the start and REST backs the computer's clock: $waitsMs ms on $lines lines, one queue for all of them: $isShared",
    ({ lines, waitsMs, isShared }) => {
      const { kalshi, witness, offMs, ageMs, isLive, run } = bot(lines, {
        waitsMs,
        isShared,
      })
      witness()
      // Until three of them agree, nobody knows. The first look of the bot waits for that.
      run(waitsMs / 1_000 + 2, () => {
        expect(offMs()).toBe(0)
      })
      run(700, () => {
        expect(offMs()).toBe(0)
        expect(ageMs()).toBeGreaterThan(waitsMs - 500)
      })
      expect(isLive()).toBe(false)
      kalshi.waitsMs = 0
      // The line that began late is given up once more, after a pause that has grown long.
      run(60, () => {
        // `APART_BACK_MS`: a rest of the wait this small is taken for the clocks.
        expect(Math.abs(offMs())).toBeLessThanOrEqual(250)
      })
      expect(ageMs()).toBeLessThan(1_000)
      expect(isLive()).toBe(true)
    }
  )
})
