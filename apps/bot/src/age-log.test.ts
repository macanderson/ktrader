/** The counting of one thread: its records and what ends it, alone and in the bot's process. */
import { memoryStore, readEventAges } from "@ktrader/db"
import { openOrders } from "@ktrader/core/risk/order-machine"
import type { DocumentStore } from "@ktrader/db"
import type { MarketEvent } from "@ktrader/core/variables/events"
import { afterEach, describe, expect, it, vi } from "vitest"

import { ThreadAges } from "./age-log"
import { Crew } from "./crew"
import { EventAges } from "./event-ages"
import { runBot } from "./start"
import { OWNER } from "./testing/bench"
import { processWith, START } from "./testing/bot-process"

const HOUR = 3_600_000
const T = Date.UTC(2030, 0, 2)
const ALL = { fromTs: 0, toTs: Date.UTC(2040, 0, 1) }

const change = (seenTs: number): MarketEvent => ({
  ...{ type: "change", ticker: "KXS-30JAN020100-00", side: "bid" },
  ...{ price: 5_000, delta: 100, ts: seenTs - 400, seenTs },
})

function thread(store: DocumentStore = memoryStore()) {
  const clock = { now: T }
  const told: string[] = []
  const ages = new ThreadAges({
    ...{ store, viewer: OWNER, now: () => clock.now },
    tell: (problem) => told.push(problem),
  })
  return { ages, clock, told, records: () => readEventAges(store, OWNER, ALL) }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe("the ages of a thread", () => {
  it("saves the record of an hour by the timer, without another event", async () => {
    const one = thread()
    one.ages.begin({ side: "paper" }, "paper-1")
    one.clock.now = T + 1_000
    one.ages.hear(change(T + 1_000))
    one.clock.now = T + HOUR + 301_000
    await one.ages.flush(one.clock.now)
    const [record] = await one.records()
    expect(record).toMatchObject({ watcher: "paper-1", hourTs: T })
    expect(record?.rows.map(({ stream, events }) => [stream, events])).toEqual([
      ["book", 1],
      ["trades", 0],
    ])
  })

  it("saves the open hour at the end", async () => {
    const one = thread()
    one.ages.begin({ side: "paper" }, "paper-1")
    one.ages.hear(change(T + 1_000))
    one.clock.now = T + 60_000
    await one.ages.close()
    expect((await one.records())[0]?.rows[0]?.watched).toBe(59)
  })

  it.each([["real"], ["paper", "real"], ["real", "paper"]] as const)(
    "counts nothing with a bot with real money: %s %s",
    async (...sides) => {
      const one = thread()
      for (const side of sides) one.ages.begin({ side }, "paper-1")
      one.ages.hear(change(T + 1_000))
      one.clock.now = T + 2 * HOUR
      await one.ages.flush(one.clock.now)
      await one.ages.close()
      expect(await one.records()).toEqual([])
    }
  )

  it.each(["hear", "advance", "stop"] as const)(
    "says a fault of %s once, and counts no more",
    async (method) => {
      const broken = vi
        .spyOn(EventAges.prototype, method)
        .mockImplementation(() => {
          throw new Error("broken")
        })
      const one = thread()
      one.ages.begin({ side: "paper" }, "paper-1")
      one.ages.hear(change(T + 1_000))
      one.ages.hear(change(T + 2_000))
      await one.ages.flush(T + 3_000)
      await one.ages.flush(T + 4_000)
      await one.ages.close()
      one.ages.begin({ side: "paper" }, "paper-1")
      one.ages.hear(change(T + 5_000))
      expect(one.told).toEqual([
        "The ages of prices and trades are not counted any more: broken.",
      ])
      expect(broken).toHaveBeenCalledTimes(1)
    }
  )
})

/** The process of one thread, which runs the bots of one side, as `threads.ts` deals them out. */
const threadOf = (side: "paper" | "real") =>
  processWith(
    {},
    {},
    {
      runProcess: (env, clients) =>
        runBot(env, clients, {
          crew: new Crew(),
          holder: "holder",
          startedTs: START,
          isFirst: true,
          runs: (bot) => bot.side === side,
        }),
    }
  )

const saved = (bot: ReturnType<typeof threadOf>) =>
  readEventAges(bot.store, OWNER, ALL)

describe("the ages in the bot's process", () => {
  async function heard(side: "paper" | "real") {
    const bot = threadOf(side)
    await bot.arm()
    await bot.run(10_000)
    bot.tellChange()
    return bot
  }
  const stop = async (bot: ReturnType<typeof threadOf>) => {
    bot.signals.emit("SIGTERM")
    await bot.run(10_000)
    await bot.ended
  }

  it("counts what a thread with bots on paper hears, and saves it at the end", async () => {
    const bot = await heard("paper")
    await stop(bot)
    const [record] = await saved(bot)
    expect(record?.watcher).toBe("paper-1")
    expect(record?.rows).toContainEqual(
      expect.objectContaining({ stream: "book", events: 1 })
    )
  })

  it("saves an hour that is over while the bot goes on", async () => {
    const bot = await heard("paper")
    await bot.wait(HOUR + 400_000)
    expect((await saved(bot)).length).toBeGreaterThan(0)
    await stop(bot)
  })

  it("counts nothing in a thread with a bot with real money", async () => {
    const bot = await heard("real")
    await bot.wait(HOUR + 400_000)
    await stop(bot)
    expect(await saved(bot)).toEqual([])
  })

  /** What the bot's orders came to. */
  const orders = async (bot: ReturnType<typeof threadOf>) =>
    openOrders((await bot.state())?.ledger ?? {}).map(
      ({ ticker, status, price, qty }) => ({ ticker, status, price, qty })
    )

  it("goes on as before when the counting throws, and says it once", async () => {
    const well = await heard("paper")
    well.tellChange()
    await well.run(10_000)
    const broken = vi
      .spyOn(EventAges.prototype, "hear")
      .mockImplementation(() => {
        throw new Error("broken")
      })
    const bot = await heard("paper")
    bot.tellChange()
    await bot.run(10_000)
    expect(broken).toHaveBeenCalledTimes(1)
    const said = bot.events().filter((event) => event === "ages_stopped")
    expect(said).toHaveLength(1)
    expect(await orders(bot)).not.toEqual([])
    expect(await orders(bot)).toEqual(await orders(well))
    expect(bot.code).toBeNull()
    await Promise.all([stop(bot), stop(well)])
    expect(bot.code).toBe(0)
  })
})
