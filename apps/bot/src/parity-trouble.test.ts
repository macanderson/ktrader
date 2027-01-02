/**
 * What each kind of trouble costs the bot, in orders that the backtest sends and the
 * bot does not. The rule buys every minute, and the markets are made up. The counts
 * are pinned: when one goes up, the bot has become worse at that trouble.
 */
import { sumsOf } from "@ktrader/core/records/turn-counts"
import { STRATEGY_VERSIONS } from "@ktrader/core/strategy/catalog"
import { journalStore } from "@ktrader/db"
import type { JournalFiles } from "@ktrader/db"
import { afterEach, describe, expect, it, vi } from "vitest"

import type { BotRun } from "./testing/replay-bot"
import { linesOf, runBoth, TEN_CONTRACTS } from "./testing/replay-compare"
import type { Both } from "./testing/replay-compare"
import { feedOf } from "./testing/replay-feed"
import type { Arrival } from "./testing/replay-feed"
import { madeUpDays, MINUTE, SECOND } from "./testing/replay-markets"
import type { Days } from "./testing/replay-markets"
import {
  indexSilent,
  pricesLate,
  pricesRepeated,
  slowStore,
  storeAway,
} from "./testing/replay-trouble"

// The journal waits with this one between two tries. Here it waits by the timers of the test, too.
vi.mock("node:timers/promises", () => ({
  setTimeout: (ms: number) =>
    new Promise<void>((done) => {
      setTimeout(done, ms)
    }),
}))

const RULE = STRATEGY_VERSIONS.find(({ id }) => id === "learned-odds@2")?.rule
const LONG = 240_000

const morning = madeUpDays({ seed: 1, windows: 12 })
/** One window in which the backtest buys in nine of its minutes, 6 and 7 among them. */
const one: Days = { ...morning, traded: morning.traded.slice(3, 4) }
const opensAt = one.traded[0]?.openTs ?? 0

const run = (
  days: Days,
  pace: Partial<BotRun> = {},
  trouble: (feed: readonly Arrival[]) => Arrival[] = (feed) => [...feed]
): Promise<Both> => {
  if (!RULE) throw new Error("The every-minute rule is not in the catalog.")
  return runBoth(
    days,
    RULE,
    TEN_CONTRACTS,
    { between: "line" },
    { arrivals: trouble(feedOf(days.traded, { between: "line" })), ...pace }
  )
}

/** What the trouble did to the orders of the backtest. */
function costOf({ backtest, bot }: Both) {
  const turnOf = ({ ticker, ts }: { ticker: string; ts: number }): string =>
    `${ticker} ${ts}`
  const [tested, sent] = [
    new Set(backtest.orders.map(turnOf)),
    new Set(bot.orders.map(turnOf)),
  ]
  // A turn is bought in once and never twice, whatever happens.
  expect(sent.size).toBe(bot.orders.length)
  const lines = new Set(linesOf(backtest.orders))
  return {
    lost: [...tested].filter((turn) => !sent.has(turn)).length,
    /** Orders in turns in which the backtest buys nothing. */
    more: [...sent].filter((turn) => !tested.has(turn)).length,
    /** Orders of the same turn at another price. */
    otherPrice: bot.orders.filter(
      (order) =>
        tested.has(turnOf(order)) && !lines.has(linesOf([order])[0] ?? "")
    ).length,
    unfilled: bot.orders.filter(({ filledQty }) => filledQty === 0).length,
  }
}

/** A disk that is always fast. */
function memoryDisk(): JournalFiles {
  const files = new Map<string, string>()
  return {
    read: (name) => Promise.resolve(files.get(name) ?? null),
    write: (name, text) => Promise.resolve(void files.set(name, text)),
    list: (folder) =>
      Promise.resolve(
        [...files.keys()].flatMap((name) =>
          name.startsWith(`${folder}/`) ? [name.slice(folder.length + 1)] : []
        )
      ),
    remove: (name) => Promise.resolve(void files.delete(name)),
  }
}

const NOTHING = { lost: 0, more: 0, otherPrice: 0, unfilled: 0 }

it(
  "sends all 84 orders without trouble",
  async () => {
    const both = await run(morning)
    expect(both.backtest.orders).toHaveLength(84)
    expect(costOf(both)).toEqual(NOTHING)
  },
  LONG
)

describe("prices", () => {
  it.each([
    [1, { ...NOTHING, otherPrice: 2 }],
    [3, { ...NOTHING, lost: 1, more: 6, otherPrice: 27 }],
  ])(
    "that arrive %i s late cost what the price moved in that time",
    async (seconds, cost) => {
      const both = await run(morning, {}, (feed) =>
        pricesLate(feed, seconds * SECOND)
      )
      expect(costOf(both)).toEqual(cost)
    },
    LONG
  )

  it(
    "that arrive later than the oldest price allowed cost every order, and the bot says so",
    async () => {
      const both = await run(
        morning,
        { limits: { maxQuoteAgeMs: 2 * SECOND } },
        (feed) => pricesLate(feed, 3 * SECOND)
      )
      expect(costOf(both)).toEqual({ ...NOTHING, lost: 84 })
      // The 13 turns of each window. In 72 of them the backtest buys nothing, and the bot cannot know that.
      // Too early and too late is a turn at any price.
      const windows = 12
      expect(both.bot.counts).toEqual({
        early: windows,
        old_price: windows * 13,
        late: windows,
      })
    },
    LONG
  )

  it(
    "that come again out of order cost nothing",
    async () => {
      const both = await run(morning, {}, (feed) => pricesRepeated(feed, 1_500))
      expect(costOf(both)).toEqual(NOTHING)
    },
    LONG
  )
})

describe("an index that is silent for 3 seconds", () => {
  it.each([
    ["before every full minute", -3_000, NOTHING],
    // The turn waits until the index is back, 2 seconds here, and buys at the price of then.
    [
      "around every full minute",
      -1_500,
      { ...NOTHING, more: 2, otherPrice: 21 },
    ],
    ["after every full minute", 0, NOTHING],
  ])(
    "costs no order %s",
    async (_when, from, cost) => {
      const both = await run(morning, {}, (feed) =>
        indexSilent(feed, from, 3 * SECOND)
      )
      expect(costOf(both)).toEqual(cost)
    },
    LONG
  )
})

describe("a slow store", () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  const withStore = (
    trouble:
      | Parameters<typeof slowStore>[1]
      | { from: number; to: number; timeoutMs: number },
    hasJournal = false
  ) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    return run(one, {
      storeOf: (store, now) => {
        const remote =
          "from" in trouble
            ? storeAway(store, now, trouble)
            : slowStore(store, trouble)
        return hasJournal
          ? journalStore({
              ...{ remote, now, monotonic: now },
              ...{ folder: "", files: memoryDisk() },
            })
          : remote
      },
      passTime: async (ms) => {
        await vi.advanceTimersByTimeAsync(ms)
      },
    })
  }

  it(
    "whose reads take 2 s costs nothing",
    async () => {
      expect(costOf(await withStore({ readMs: 2_000 }))).toEqual(NOTHING)
    },
    LONG
  )

  // An order leaves once the books are saved and the signal is in the log. The one waits for the other.
  it(
    "whose writes take 1 s costs nothing, and an order leaves 2 s later",
    async () => {
      const both = await withStore({ writeMs: 1_000 })
      expect(costOf(both)).toEqual(NOTHING)
      const waits = both.bot.orders.map(({ sentTs, ts }) => sentTs - ts)
      expect(Math.min(...waits)).toBeGreaterThanOrEqual(2_000)
      expect(Math.max(...waits)).toBeLessThan(2_500)
      // The page says both saves together.
      const { waited } = both.bot.trader.status?.speed?.day ?? {}
      expect(waited).toMatchObject({ count: 9, middleMs: 2_000 })
    },
    LONG
  )

  it(
    "whose writes take 2 s costs all nine orders without a journal: each one expires before it is there, and the bot counts that as the fault of its saves",
    async () => {
      const both = await withStore({ writeMs: 2_000 })
      expect(costOf(both)).toEqual({ ...NOTHING, unfilled: 9 })
      expect(both.bot.counts).toMatchObject({ too_late: 9, lost_to_saves: 9 })
    },
    LONG
  )

  // As on the server: an order waits for the computer's own disk.
  it(
    "whose writes take 2 s costs nothing with a journal, and no order waits",
    async () => {
      const both = await withStore({ writeMs: 2_000 }, true)
      expect(costOf(both)).toEqual(NOTHING)
      const waits = both.bot.orders.map(({ sentTs, ts }) => sentTs - ts)
      expect(Math.max(...waits)).toBeLessThan(500)
      expect(both.bot.counts).not.toHaveProperty("lost_to_saves")
    },
    LONG
  )

  // From half a minute before minute 5 of the window on. With a journal the looks go on, so the bot knows
  // what it wanted to buy. Without one a look waits 10 seconds for each save, and a turn can pass meanwhile.
  it.each([
    ["30 s, without a journal,", 30, false, { lost: 1, saves: 0, unseen: 1 }],
    ["150 s, without a journal,", 150, false, { lost: 3, saves: 0, unseen: 3 }],
    ["30 s, with a journal,", 30, true, { lost: 1, saves: 1, unseen: 0 }],
    ["150 s, with a journal,", 150, true, { lost: 3, saves: 2, unseen: 1 }],
  ])(
    "that is away for %s costs the orders of that time, and each turn is counted",
    async (_which, seconds, hasJournal, { lost, saves, unseen }) => {
      const from = opensAt + 4.5 * MINUTE
      const to = from + seconds * SECOND
      const both = await withStore({ from, to, timeoutMs: 10_000 }, hasJournal)
      expect(costOf(both)).toEqual({ ...NOTHING, lost })
      const { counts } = both.bot
      expect(counts.lost_to_saves ?? 0).toBe(saves)
      expect(counts.not_sent ?? 0).toBe(saves)
      expect(counts.not_seen ?? 0).toBe(unseen)
      // No turn of the window is missing in the counts.
      expect(sumsOf(counts).looks).toBe(15)
    },
    LONG
  )
})

describe("a restart in the middle of a window", () => {
  // Seconds after minute 6 of the window. The turn of minute 6 is over by the second one.
  const moments = [-2, 1, 20, 50]

  it.each([0, 2_000])(
    "costs nothing when the old process hands over and the new one is there after %i ms",
    async (downMs) => {
      for (const second of moments) {
        const at = opensAt + 6 * MINUTE + second * SECOND
        const both = await run(one, {
          restart: { at, kind: "handover", downMs },
        })
        expect(costOf(both)).toEqual(NOTHING)
      }
    },
    LONG
  )

  // As on the server, where the service starts the next one two seconds later.
  it(
    "costs nothing when the old process crashes and the next one starts in its place",
    async () => {
      for (const second of moments) {
        const at = opensAt + 6 * MINUTE + second * SECOND
        const both = await run(one, {
          restart: { at, kind: "crash", downMs: 2_000, isSamePlace: true },
        })
        expect(costOf(both)).toEqual(NOTHING)
      }
    },
    LONG
  )

  // The lease of a process that is gone holds for up to 90 seconds, and nobody trades until it ends. `TIMING` in trader.ts says why it is no shorter.
  it(
    "costs one order when the old process crashes and the next one starts in another place, at any moment of the minute",
    async () => {
      for (const second of moments) {
        const at = opensAt + 6 * MINUTE + second * SECOND
        const both = await run(one, {
          restart: { at, kind: "crash", downMs: 1_000 },
        })
        expect(costOf(both)).toEqual({ ...NOTHING, lost: 1 })
      }
    },
    LONG
  )
})

describe("a clock that is wrong", () => {
  // "The clock of the bot's computer" in start.test.ts shows the same of the whole process.
  it.each([-2_000, -1_000, 1_000, 2_000])(
    "by %i ms costs nothing at all once a message of Kalshi has told the time",
    async (clockAheadMs) => {
      const pace = { clockAheadMs, clockMeasuredMs: 40 }
      expect(costOf(await run(morning, pace))).toEqual(NOTHING)
    },
    LONG
  )
})

describe("a clock that is wrong while nobody tells the time, as without a key", () => {
  it.each([
    ["ahead", 1_000, 2],
    ["behind", -1_000, 6],
  ])(
    "by 1 s %s costs nothing but another price here and there",
    async (_way, clockAheadMs, otherPrice) => {
      const { lost, more, unfilled, ...rest } = costOf(
        await run(morning, { clockAheadMs })
      )
      expect({ lost, more, unfilled }).toEqual({
        lost: 0,
        more: 0,
        unfilled: 0,
      })
      expect(rest.otherPrice).toBe(otherPrice)
    },
    LONG
  )

  // The odds count as unknown once the index is 2 seconds old, and a price from the future is refused.
  it.each([
    // The 13 turns of the window. In 4 of them the backtest buys nothing, and the bot cannot know that.
    ["ahead", 2_000, { no_odds: 13 }],
    // `checkOrder` refuses it, as it does over a limit.
    ["behind", -2_000, { limit: 9 }],
  ])(
    "by 2 s %s costs every order, and the count of the looks says so",
    async (_way, clockAheadMs, why) => {
      const both = await run(one, { clockAheadMs })
      expect(costOf(both)).toEqual({ ...NOTHING, lost: 9 })
      expect(both.bot.counts).toMatchObject(why)
    },
    LONG
  )
})

it(
  "buys once when it looks twice in the same millisecond",
  async () => {
    expect(costOf(await run(morning, { looksTwice: true }))).toEqual(NOTHING)
  },
  LONG
)
