/** The bot's process from its start to its end, with a made-up environment and stand-ins for everything outside it. */
import { generateKeyPairSync } from "node:crypto"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { CONTRACT, DEFAULT_MONEY, DOLLAR } from "@ktrader/core"
import type { Pace } from "@ktrader/core/rule"
import { openPositions } from "@ktrader/core/risk/account"
import { openOrders } from "@ktrader/core/risk/order-machine"
import type { BotOwner, DocumentStore } from "@ktrader/db"
import {
  activityOf,
  changeBotControl,
  memoryStore,
  openDocuments,
  readBotState,
  readBotStatus,
  readSignals,
  stopBot,
} from "@ktrader/db"
import { DEMO_HOSTS } from "@ktrader/kalshi/hosts"
import { leaveNightlyTrust, leaveNights } from "@ktrader/live/testing/nights"
import { afterEach, describe, expect, it, vi } from "vitest"

import type { Env } from "./config"
import type { FiveTimes } from "./order-times"
import { EXIT, findTradeKey } from "./start"
import { Trader } from "./trader"
import type { BotClients } from "./start"
import { OPEN, OWNER, ruleWith } from "./testing/bench"
import {
  BITCOIN,
  ETHER,
  LOOK_MS,
  onEther,
  processWith,
  settle,
  sharedStore,
  START,
  TICKER,
  tickerOf,
} from "./testing/bot-process"
import type { Started } from "./testing/bot-process"
import { leaveLearning } from "./testing/learning"

const { privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
})

/** Somebody with a tenant of their own. */
const MEMBER: BotOwner = {
  userId: "user-b",
  role: "member",
  accountId: "tenant-b",
}

/** Armed on paper, with an order that waits in the book. */
async function trading(env: Env): Promise<Started> {
  const bot = processWith(env)
  await bot.arm()
  await bot.run(10_000)
  const state = await bot.state()
  expect(openOrders(state?.ledger ?? {})).toMatchObject([
    { ticker: TICKER, status: "resting" },
  ])
  return bot
}

/** It went the clean way: nothing waits, the lease is free and nothing listens any more. */
async function expectCleanEnd(bot: Started): Promise<void> {
  expect(bot.code).toBe(EXIT.done)
  const state = await bot.state()
  expect(openOrders(state?.ledger ?? {})).toEqual([])
  expect(state?.lease.leaseUntil).toBeLessThanOrEqual(bot.now())
  expect(bot.hub.isRunning).toBe(false)
  expect(bot.hub.listeners.size).toBe(0)
  expect(bot.events()).toContain("lease_released")
  // The page can read why it went: the last lines are saved before the process ends.
  const { value } = await activityOf(OWNER).load(bot.store)
  expect(value?.lines.map(({ text }) => text)).toContain(
    "The lease is given up. This shift has ended."
  )
}

const folders: string[] = []
/** A folder on the real disk for the journal of one test. */
async function journalFolder(): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), "bot-start-"))
  folders.push(folder)
  return folder
}
afterEach(async () => {
  // The processes of a test are never stopped, so one can still be writing there.
  await settle()
  for (const folder of folders.splice(0))
    await rm(folder, { recursive: true, force: true })
})

/** Waits for work on the real disk. The made-up time stands still, unless `meanwhile` moves it. */
const until = async (
  check: () => boolean,
  meanwhile: () => Promise<void> = () => Promise.resolve()
): Promise<void> => {
  for (let i = 0; i < 4_000 && !check(); i++) {
    await meanwhile()
    await new Promise((done) => setTimeout(done, 1))
  }
  expect(check()).toBe(true)
}

describe("the start", () => {
  it("trades on paper with the prices of the real exchange", async () => {
    // An older version read its paper money from the environment. Only the Bot page sets it now.
    const bot = await trading({ BOT_PAPER_CASH: "250" })
    expect(bot.code).toBeNull()
    expect(bot.hub.isRunning).toBe(true)
    expect(bot.hubs).toHaveLength(1)
    // Without hosts of its own the hub reads the real exchange.
    expect(bot.hubs[0]).toMatchObject({ credentials: null })
    expect(bot.hubs[0]?.hosts).toBeUndefined()
    expect(bot.events()).toEqual(
      expect.arrayContaining(["bot_started", "lease_taken", "run_started"])
    )
    expect(bot.lines.every(({ botId }) => botId === OWNER.userId)).toBe(true)
    const state = await bot.state()
    expect(state).toMatchObject({
      mode: "paper",
      account: { start: DEFAULT_MONEY.bankroll },
    })
    expect(await readBotStatus(bot.store, OWNER)).toMatchObject({
      state: "running",
      mode: "paper",
    })
    // No database is named, so none is asked for.
    expect(bot.seen.databases).toBe(0)
  })

  it("goes on with the run and the account of a version that read its paper money from the environment", async () => {
    const store = sharedStore()
    const env = { BOT_PAPER_CASH: "250" }
    const older = processWith(env, {}, { store })
    // The account that such a version opened: $250 in the books, and settings that never asked for it.
    await older.arm({
      money: {
        ...DEFAULT_MONEY,
        bankroll: 250 * DOLLAR,
        openedTs: older.now(),
      },
    })
    await older.run(10_000)
    await changeBotControl(store, OWNER, older.now(), () => ({
      money: DEFAULT_MONEY,
    }))
    older.signals.emit("SIGTERM")
    await older.run(5_000)
    await expectCleanEnd(older)
    const left = await older.state()
    expect(left).toMatchObject({ account: { start: 250 * DOLLAR } })

    const bot = processWith(env, {}, { store })
    await bot.run(30_000)
    expect(bot.events()).toContain("lease_taken")
    expect(bot.events()).not.toContain("run_started")
    expect(await bot.state()).toMatchObject({
      account: { start: 250 * DOLLAR },
      run: { id: left?.run?.id, endedTs: null },
    })
  })

  it("keeps a bot for real money ready next to the paper one", async () => {
    const bot = await trading({})
    const real = { ...OWNER, side: "real" } as const
    // It waits for its own start, and says that it has no key.
    expect(await readBotStatus(bot.store, real)).toMatchObject({
      state: "off",
      mode: "live",
      problem:
        "Real money needs a Kalshi key that may trade. Set KALSHI_API_KEY_ID and KALSHI_PRIVATE_KEY in the bot's environment.",
    })
    expect((await readBotStatus(bot.store, OWNER))?.problem).toBeNull()
    const texts = async (owner: BotOwner): Promise<string[]> => {
      const { value } = await activityOf(owner).load(bot.store)
      return value?.lines.map(({ text }) => text) ?? []
    }
    await bot.run(16_000)
    expect((await texts(OWNER)).join()).not.toContain("Real money needs")
    expect((await texts(real)).join()).toContain("Real money needs")
    // Both hand over when the process is told to stop.
    bot.signals.emit("SIGTERM")
    await bot.run(5_000)
    await expectCleanEnd(bot)
    const { saved } = await readBotState(bot.store, real)
    expect(saved?.lease.leaseUntil).toBeLessThanOrEqual(bot.now())
  })

  it("has no bot for real money on the demo exchange", async () => {
    const bot = processWith({ BOT_ALLOW_DEMO: "true" })
    await bot.run(3_000)
    const real = { ...OWNER, side: "real" } as const
    expect(await readBotStatus(bot.store, real)).toBeNull()
  })

  it("has no key for real money for another tenant, whatever keys the process was given", async () => {
    const keys = Object.fromEntries(
      ["KALSHI", "KALSHI_TRADE", "KALSHI_DEMO"].flatMap((name) => [
        [`${name}_API_KEY_ID`, "the owner's"],
        [`${name}_PRIVATE_KEY`, privateKey],
      ])
    )
    expect((await findTradeKey(keys, OWNER)).credentials).not.toBeNull()
    expect((await findTradeKey(keys, MEMBER)).credentials).toBeNull()
  })

  it("leaves a bot of another tenant alone, also one that is armed", async () => {
    const store = sharedStore()
    const bot = processWith({}, {}, { store })
    await bot.arm()
    // What the owner's bot was told stands in the folder of the other tenant, and only there.
    const { documents } = await store.list("bot/owner/", null)
    for (const { name } of documents) {
      const saved = await store.read(name)
      if (!saved) throw new Error(`${name} is gone.`)
      await store.write(
        name.replace("bot/owner/", "bot/tenant-b/"),
        new TextDecoder().decode(saved.body)
      )
    }
    await store.remove(documents.map(({ name }) => name))
    const before = (await store.list("bot/tenant-b/", null)).documents
    expect(before.length).toBeGreaterThan(0)
    await bot.run(10_000)
    expect(bot.events()).not.toContain("run_started")
    expect(await readBotStatus(store, MEMBER)).toBeNull()
    expect((await store.list("bot/tenant-b/", null)).documents).toEqual(before)
  })

  it("trades real money with the key that reads the prices, unless there is one of its own", async () => {
    const read = { KALSHI_API_KEY_ID: "one", KALSHI_PRIVATE_KEY: privateKey }
    const own = {
      KALSHI_TRADE_API_KEY_ID: "two",
      KALSHI_TRADE_PRIVATE_KEY: privateKey,
    }
    expect(await findTradeKey(read, OWNER)).toMatchObject({
      credentials: { keyId: "one" },
    })
    expect(await findTradeKey({ ...read, ...own }, OWNER)).toMatchObject({
      credentials: { keyId: "two" },
    })
    const broken = { ...read, KALSHI_TRADE_API_KEY_ID: "two" }
    const answer = await findTradeKey(broken, OWNER)
    expect(answer).toMatchObject({ credentials: null })
    expect(JSON.stringify(answer)).toContain("KALSHI_TRADE_PRIVATE_KEY")
  })

  it("follows Bitcoin's 15-minute contracts alone until something names more", async () => {
    const coins: (string | undefined)[] = []
    const bot = processWith(
      {},
      {
        readMinutes(_now, coin) {
          coins.push(coin?.id)
          return Promise.resolve({ closes: [], statuses: [] })
        },
      }
    )
    await bot.run(61_000)
    // One hub, for the series that a plan of one rule trades.
    expect(bot.hubs.map(({ of }) => of?.series)).toEqual(["KXBTC15M"])
    // It spends from the allowance of requests that every hub of this key shares.
    expect(bot.hubs[0]?.budget).toBeDefined()
    // Only that coin's last hours are read, at the start and a minute later.
    expect(coins).toEqual(["BTC", "BTC"])
    // Bitcoin is traded with and without its official index, so the bot has nothing to say about that.
    expect(JSON.stringify(bot.lines)).not.toContain("official index")

    // A run of one rule is on Bitcoin's series, so it opens no other hub.
    await bot.arm()
    await bot.run(10_000)
    expect((await bot.state())?.run?.endedTs).toBeNull()
    expect(bot.hubs.map(({ of }) => of?.series)).toEqual(["KXBTC15M"])
    expect(JSON.stringify(bot.lines)).not.toContain("cannot follow")
  })

  it("sells what a stopped run holds on another coin, also when an order still waits there", async () => {
    /** Buys one contract at the price on offer, and offers it 20 cents higher. */
    const rule = ruleWith({ exit: { target: 20, targetStyle: "wait" } })
    const bot = processWith({})
    await bot.arm({ plan: onEther(rule), flattenOnStop: true })
    await bot.run(10_000)
    const ticker = tickerOf(ETHER)
    const held = await bot.state()
    expect(openPositions(held!.account)).toMatchObject([
      { ticker, qty: CONTRACT },
    ])
    expect(openOrders(held!.ledger)).toMatchObject([
      { ticker, status: "resting" },
    ])
    expect(bot.followed()).toEqual([BITCOIN, ETHER])

    // The look that ends the run cancels the order. The sale can only go in a later one.
    await bot.arm({ enabled: false, plan: onEther(rule), flattenOnStop: true })
    await bot.run(15_000)
    const sold = await bot.state()
    expect(sold?.run?.endedTs).not.toBeNull()
    expect(openPositions(sold!.account)).toEqual([])
    expect(openOrders(sold!.ledger)).toEqual([])
    // Nothing is held there any more and nothing waits, so nobody needs that coin's prices.
    expect(bot.followed()).toEqual([BITCOIN])
  })

  it("looks at once when a price arrives of what a stopped run still holds", async () => {
    const looks = vi.spyOn(Trader.prototype, "look")
    const plan = onEther(ruleWith())
    const bot = processWith({})
    await bot.arm({ plan })
    await bot.run(10_000)
    await bot.arm({ enabled: false, plan })
    await bot.run(15_000)
    const held = await bot.state()
    expect(held?.run?.endedTs).not.toBeNull()
    expect(openPositions(held!.account)).toMatchObject([
      { ticker: tickerOf(ETHER) },
    ])
    // Between two looks, so that only the price can start the next one.
    await bot.wait(100)
    await new Promise((done) => setTimeout(done, 50))
    const ts = bot.now()
    const before = looks.mock.calls.length
    bot.tellPrices(ETHER)
    await until(() => looks.mock.calls.length > before)
    expect(bot.now()).toBe(ts)
    looks.mockRestore()
  })

  it("opens nothing on a coin whose official index is away, and still sells what it holds there", async () => {
    const plan = onEther(ruleWith())
    const bot = processWith({})
    bot.index.isAway = true
    await bot.arm({ plan, flattenOnStop: true })
    await bot.run(10_000)
    const before = await bot.state()
    expect(before?.run?.endedTs).toBeNull()
    expect(bot.followed()).toEqual([BITCOIN, ETHER])
    expect(before?.ledger).toEqual({})
    // The index comes, and the bot buys.
    bot.index.isAway = false
    await bot.run(5_000)
    const held = await bot.state()
    expect(openPositions(held!.account)).toMatchObject([
      { ticker: tickerOf(ETHER), qty: CONTRACT },
    ])
    // It goes away again, and five seconds later the desk says so. Then the owner stops the bot.
    bot.index.isAway = true
    await bot.run(10_000)
    await bot.arm({ enabled: false, plan, flattenOnStop: true })
    await bot.run(15_000)
    const sold = await bot.state()
    expect(sold?.run?.endedTs).not.toBeNull()
    expect(openPositions(sold!.account)).toEqual([])
  })

  it("reads no last hours of a series that only a package prices", async () => {
    const asked = new Set<string | undefined>()
    const bot = processWith(
      {},
      {
        readMinutes(_now, coin) {
          asked.add(coin?.id)
          return Promise.resolve({ closes: [], statuses: [] })
        },
      }
    )
    const markets = [{ series: "KXUSDJPY15M", share: 1 }]
    const leg = { id: "yen", rule: ruleWith({}), markets }
    await bot.arm({ plan: { kind: "set", legs: [leg] } })
    await bot.run(120_000)
    expect(bot.followed()).toEqual([BITCOIN, "KXUSDJPY15M"])
    expect(asked).toEqual(new Set(["BTC"]))
  })

  it("reads Bitcoin's last hours at the start and every minute", async () => {
    const bot = processWith({})
    await bot.settle()
    expect(bot.seen.minutes).toBe(1)
    await bot.run(120_000)
    expect(bot.seen.minutes).toBe(3)
  })

  it("starts although its inputs cannot be read, and says so", async () => {
    const bot = processWith(
      {},
      { readMinutes: () => Promise.reject(new Error("No answer")) }
    )
    await bot.run(1_000)
    expect(bot.code).toBeNull()
    expect(bot.events()).toContain("inputs_failed")
    expect(bot.events()).toContain("lease_taken")
  })

  it("says when a coin's last hours came too short for odds because a source failed", async () => {
    const failed = {
      id: "bitstamp-history",
      label: "Bitstamp price history",
      okTs: null,
      error: "No answer",
    }
    let minutes = 0
    const bot = processWith(
      {},
      {
        readMinutes: (now) =>
          Promise.resolve({
            closes: Array.from({ length: minutes }, (_, i) => ({
              ts: now - (minutes - 1 - i) * 60_000,
              close: 60_000 + (i % 2),
            })),
            statuses: [failed],
          }),
      }
    )
    const told = (): [string, string][] =>
      bot.lines.flatMap(({ event, message }) =>
        message.startsWith("Bitcoin's last hours") ? [[event, message]] : []
      )
    await bot.run(1_000)
    expect(told()).toEqual([
      ["inputs_failed", expect.stringContaining("Bitstamp price history")],
    ])
    // A day of minutes is enough, whatever one source says.
    minutes = 1_500
    await bot.run(120_000)
    expect(told().map(([event]) => event)).toEqual([
      "inputs_failed",
      "inputs_read",
    ])
  })

  it("goes by the news dates it has read while the calendar cannot be read, and says so", async () => {
    const store = sharedStore()
    const write = async (body: string): Promise<void> => {
      await store.write("news/latest.json", new TextEncoder().encode(body))
    }
    const calendar = (events: unknown[]): Promise<void> =>
      write(JSON.stringify({ ts: START, events, items: [], sources: [] }))
    await calendar([
      {
        id: "cpi",
        ts: START,
        title: "Consumer Price Index",
        source: "BLS",
        url: null,
        impact: 3,
        topic: "inflation",
        quietFrom: START - 60_000,
        quietTo: START + 3_600_000,
        exact: true,
      },
    ])
    const bot = processWith({}, {}, { store })
    const told = (): string[] =>
      bot.lines.flatMap(({ event, message }) =>
        message.startsWith("The news calendar") ? [event] : []
      )
    await bot.settle()
    const rule = ruleWith({ filters: { skipNews: true } })
    await bot.arm({
      plan: { kind: "rule", rule, counted: false, checksum: null },
    })
    await bot.run(10_000)
    expect((await bot.state())?.ledger).toEqual({})
    expect(told()).toEqual([])

    await write("not a calendar")
    await bot.run(70_000)
    expect((await bot.state())?.ledger).toEqual({})
    expect(told()).toEqual(["inputs_failed"])

    // A calendar that can be read counts again, also one with no dates.
    await calendar([])
    await bot.run(70_000)
    expect((await bot.state())?.ledger).not.toEqual({})
    expect(told()).toEqual(["inputs_failed", "inputs_read"])
  })

  it("says when the learning of what it trades has stopped, and trades on", async () => {
    const bot = await trading({})
    await leaveLearning(bot.store, bot.now())
    await bot.run(60_000)
    const told = (): string[] =>
      bot.lines.flatMap(({ message }) =>
        message.startsWith("What the app has learned") ? [message] : []
      )
    const before = told().length
    await leaveLearning(bot.store, bot.now() - 40 * 3_600_000)
    await bot.run(60_000)
    expect(told().slice(before)).toEqual([
      expect.stringContaining("Nothing new was learned about KXBTC15M since"),
    ])
    expect(await readBotStatus(bot.store, OWNER)).toMatchObject({
      state: "running",
      problem: null,
    })
    await leaveLearning(bot.store, bot.now())
    await bot.run(60_000)
    expect(told().at(-1)).toBe("What the app has learned can be read again.")
  })

  it("hands over the nightly numbers as soon as there are any, and until then buys nothing by them", async () => {
    // The engine needs a day of minutes before it has odds at all. They stay one percent below the strike.
    const closes = Array.from({ length: 1_500 }, (_, i) => ({
      ts: START - (1_500 - i) * 60_000,
      close: i % 2 === 0 ? 2_970 : 2_971.5,
    }))
    const bot = processWith(
      {},
      { readMinutes: () => Promise.resolve({ closes, statuses: [] }) }
    )
    bot.index.price = 2_970
    const rule = ruleWith({
      entry: {
        kind: "edge",
        minEdge: 5,
        odds: "blended",
        numbers: "nightly",
      },
    })
    const told = (): string[] =>
      bot.lines.flatMap(({ message }) =>
        message.startsWith("The nightly numbers") ? [message] : []
      )
    const seen = async () => ({
      held: openPositions((await bot.state())!.account),
      status: await readBotStatus(bot.store, OWNER),
    })
    await bot.arm({ plan: onEther(rule) })
    await bot.run(60_000)
    const before = await seen()
    expect(before.held).toEqual([])
    expect(before.status).toMatchObject({
      state: "running",
      nights: { [ETHER]: null },
      problem: expect.stringContaining(
        "There are no nightly numbers for Ethereum yet"
      ) as string,
    })
    expect(told()).toEqual([
      expect.stringContaining("There are no nightly numbers for Ethereum yet"),
    ])

    const midnight = Date.UTC(2026, 11, 28)
    await leaveNights(bot.store, "ETH", [midnight])
    const through = bot.now()
    await leaveNightlyTrust(bot.store, ETHER, through)
    await leaveLearning(bot.store, through - 60_000, undefined, ETHER)
    await bot.run(70_000)
    // The coin would have to rise by a percent, and our odds say that it hardly does.
    const after = await seen()
    expect(after.held).toMatchObject([
      { ticker: tickerOf(ETHER), qty: -CONTRACT },
    ])
    expect(after.status).toMatchObject({
      nights: { [ETHER]: midnight },
      problem: null,
    })
    expect(told().slice(1)).toEqual(["The nightly numbers can be read again."])
    const signals = (await readSignals(bot.store, OWNER)).flatMap(({ line }) =>
      line.kind === "signal" ? [line] : []
    )
    expect(signals).toMatchObject([{ nightTs: midnight, through }])
  })

  it("reads the demo exchange with the demo's key when that is allowed", async () => {
    const bot = processWith({
      NODE_ENV: "production",
      BOT_ALLOW_DEMO: "true",
      KALSHI_API_KEY_ID: "the-real-one",
      KALSHI_PRIVATE_KEY: "not used",
      KALSHI_DEMO_API_KEY_ID: "the-demo-one",
      KALSHI_DEMO_PRIVATE_KEY: privateKey,
    })
    await bot.settle()
    expect(bot.hubs).toMatchObject([
      { hosts: DEMO_HOSTS, credentials: { keyId: "the-demo-one" } },
    ])
    expect(JSON.stringify(bot.lines)).not.toContain("PRIVATE KEY-----")
  })

  describe("the question which official indexes Kalshi sends", () => {
    const KEY = { KALSHI_API_KEY_ID: "one", KALSHI_PRIVATE_KEY: privateKey }
    const told = (bot: Started): string[] =>
      bot.lines.flatMap(({ message }) =>
        message.includes("official index") ? [message] : []
      )

    it("is asked once, after the start, and its answer is in the log and in the status of both bots", async () => {
      const asked: unknown[] = []
      const bot = processWith(KEY, {
        askIndexList(options) {
          asked.push(options)
          return Promise.resolve(["ETHUSD_RTI", "BRTI"])
        },
      })
      await bot.run(9_000)
      expect(asked).toEqual([])
      expect(await readBotStatus(bot.store, OWNER)).toMatchObject({
        indexes: null,
      })
      await bot.run(60_000)
      // The key that reads the prices, at the real exchange, and once for the process.
      expect(asked).toMatchObject([{ credentials: { keyId: "one" } }])
      expect(asked).not.toMatchObject([{ url: expect.anything() as unknown }])
      const words = told(bot)
      expect(words).toEqual([
        expect.stringMatching(
          /^Kalshi sends the official index of: Bitcoin and Ethereum\. /
        ),
      ])
      for (const owner of [OWNER, { ...OWNER, side: "real" } as const])
        expect(await readBotStatus(bot.store, owner)).toMatchObject({
          indexes: words[0],
        })
    })

    it("changes nothing when Kalshi does not say", async () => {
      const bot = processWith(KEY, {
        askIndexList: () => Promise.resolve(null),
      })
      await bot.arm()
      await bot.run(15_000)
      expect(told(bot)).toEqual([
        "Kalshi did not say which official indexes it sends to this key. The bot sees for itself which ones arrive.",
      ])
      expect(await readBotStatus(bot.store, OWNER)).toMatchObject({
        indexes: null,
        state: "running",
        problem: null,
      })
      expect(bot.events()).not.toContain("unhandled")
    })

    it("goes to the demo exchange with the demo's key, and to nobody without a key", async () => {
      const asked: unknown[] = []
      const askIndexList: BotClients["askIndexList"] = (options) => {
        asked.push(options)
        return Promise.resolve(null)
      }
      const demo = {
        BOT_ALLOW_DEMO: "true",
        KALSHI_DEMO_API_KEY_ID: "the-demo-one",
        KALSHI_DEMO_PRIVATE_KEY: privateKey,
      }
      await processWith(demo, { askIndexList }).run(15_000)
      expect(asked).toMatchObject([
        { credentials: { keyId: "the-demo-one" }, url: DEMO_HOSTS.socket },
      ])
      const bot = processWith({}, { askIndexList })
      await bot.run(15_000)
      expect(asked).toHaveLength(1)
      expect(told(bot)).toEqual([])
    })
  })

  it("asks for the database when the environment names one", async () => {
    const bot = await trading({ DATABASE_URL: "postgres://made-up" })
    expect(bot.seen.databases).toBeGreaterThan(0)
  })
})

describe("the clock of the bot's computer", () => {
  /** It reads prices. The one for real money is none, or the bot would really call Kalshi. */
  const KEY = {
    KALSHI_API_KEY_ID: "one",
    KALSHI_PRIVATE_KEY: privateKey,
    KALSHI_TRADE_API_KEY_ID: "one",
    KALSHI_TRADE_PRIVATE_KEY: "none",
  }
  const [MINUTE, HOUR] = [60_000, 3_600_000]
  /** Buys one contract in every minute that it may. */
  const BUYS = ruleWith({
    every: 60,
    maxEntries: 13,
    filters: { secondsLeft: { min: 120, max: 840 } },
  })
  const start = (bot: Started) =>
    bot.arm({
      plan: { kind: "rule", rule: BUYS, counted: false, checksum: null },
    })
  /** In which minutes since the open of the market the bot bought, by the dates that it wrote down. */
  const minutes = async (bot: Started): Promise<number[]> =>
    (await readSignals(bot.store, OWNER)).flatMap(({ line }) =>
      line.kind === "signal" ? [Math.floor((line.ts - OPEN) / MINUTE)] : []
    )
  /** How many contracts it holds: what it wanted was also sent and filled. */
  const held = async (bot: Started): Promise<number> =>
    (openPositions((await bot.state())!.account)[0]?.qty ?? 0) / CONTRACT
  const status = (bot: Started) => readBotStatus(bot.store, OWNER)
  /** With a key, on a computer whose clock is wrong. */
  const wrongFrom = (
    made: Parameters<typeof processWith>[2],
    changes: Partial<BotClients> = {}
  ) =>
    processWith(
      KEY,
      { askIndexList: () => Promise.resolve(null), ...changes },
      made
    )
  const holder = async ({ store }: Started) =>
    (await readBotState(store, OWNER)).saved?.lease.holder

  it.each([
    ["set back by ten minutes", -10 * MINUTE],
    // Longer than the owner's start is good for.
    ["set ahead by two hours", 2 * HOUR],
  ])(
    "costs no order and ends no run when it is %s",
    async (_words, aheadMs) => {
      const bot = processWith({})
      await start(bot)
      await bot.run(150_000)
      expect(await minutes(bot)).toEqual([1, 2, 3])
      const before = await bot.state()
      bot.computer.aheadMs = aheadMs
      // Until a connection has compared the clocks again, and after that.
      await bot.run(90_000)
      bot.compareClocks()
      await bot.run(90_000)
      expect(await minutes(bot)).toEqual([1, 2, 3, 4, 5, 6])
      expect(await held(bot)).toBe(6)
      const after = await bot.state()
      expect(after?.run).toMatchObject({ id: before?.run?.id, endedTs: null })
      expect(bot.events()).not.toContain("clock_set_back")
      // A stop by the owner is dated by a clock that is right, and obeyed at once.
      await stopBot(bot.store, OWNER, bot.now())
      await bot.run(5_000)
      expect((await bot.state())?.run?.stopReason).toBe("stopped_by_owner")
    }
  )

  it.each([
    ["2 seconds behind", -2_000],
    ["2 seconds ahead", 2_000],
    ["10 minutes behind", -10 * MINUTE],
    ["10 minutes ahead", 10 * MINUTE],
  ])(
    "costs no order when it is %s from the start, and the status and the log say so",
    async (_words, aheadMs) => {
      const bot = wrongFrom({ aheadMs })
      await start(bot)
      await bot.run(1_000)
      bot.compareClocks()
      await bot.run(200_000)
      expect(await minutes(bot)).toEqual([1, 2, 3, 4])
      expect(await held(bot)).toBe(4)
      expect((await bot.state())?.run?.endedTs).toBeNull()
      expect(await status(bot)).toMatchObject({
        state: "running",
        clockGapMs: -aheadMs,
      })
      expect(bot.lines).toContainEqual(
        expect.objectContaining({
          level: "warn",
          event: "clock",
          message: expect.stringMatching(
            aheadMs < 0 ? /seconds behind/ : /seconds ahead of/
          ) as string,
        })
      )
      // Somebody puts it right.
      bot.computer.aheadMs = 0
      await bot.run(61_000)
      expect(await minutes(bot)).toEqual([1, 2, 3, 4, 5])
      expect((await status(bot))?.clockGapMs).toBeUndefined()
    }
  )

  it("tells how Kalshi answers the pings, with the next sign of life and no save of its own", async () => {
    const bot = wrongFrom({})
    await start(bot)
    await bot.run(1_000)
    const before = await status(bot)
    expect(before?.pings).toMatchObject({ opened: 0, sent: 0 })
    // Every connection counts on.
    for (const { measure } of bot.hubs)
      Object.assign(measure!.pings!, {
        opened: 1,
        sent: 60,
        answered: 59,
        slowestMs: 140,
      })
    await bot.run(5_000)
    expect(await status(bot)).toEqual(before)
    await bot.run(60_000)
    expect((await status(bot))?.pings).toEqual({
      sinceTs: before?.pings?.sinceTs,
      opened: 1,
      sent: 60,
      answered: 59,
      slowestMs: 140,
    })
  })

  it("tells how long the thread stood still", async () => {
    const bot = wrongFrom({})
    await start(bot)
    await bot.run(5_000)
    bot.stall(9_000)
    await bot.run(70_000)
    const pauseMs = (await status(bot))?.lateMessages?.longestPauseMs
    // The pause began somewhere between two beats.
    expect(pauseMs).toBeGreaterThanOrEqual(8_000)
    expect(pauseMs).toBeLessThanOrEqual(9_000)
    expect(bot.lines).toContainEqual(
      expect.objectContaining({ level: "warn", event: "thread_paused" })
    )
  })

  it("tells that messages came late on the connection of another coin alone", async () => {
    const bot = wrongFrom({})
    await bot.arm({ plan: onEther(ruleWith()) })
    await bot.run(5_000)
    expect(bot.followed()).toContain(ETHER)
    for (let i = 0; i < 70; i++) {
      bot.tellDelay(0, BITCOIN)
      bot.tellDelay(20_000, ETHER)
      await bot.run(1_000)
    }
    expect((await status(bot))?.lateMessages?.spell).toMatchObject({
      worstMs: 20_000,
    })
    // It ends by the beat alone, when no connection says anything any more.
    await bot.run(65_000)
    expect(bot.events()).toContain("messages_late")
  })

  it("tells that messages came late, and saves nothing more for it", async () => {
    const bot = wrongFrom({})
    await start(bot)
    await bot.run(1_000)
    const before = await status(bot)
    expect(before?.lateMessages).toEqual({
      longestPauseMs: 0,
      spell: null,
      thread: "paper-1",
    })
    bot.tellDelay(35_000)
    await bot.run(5_000)
    expect(await status(bot)).toEqual(before)
    await bot.run(60_000)
    const after = await status(bot)
    expect(after?.lateMessages?.spell).toMatchObject({ worstMs: 35_000 })
    // The run goes on as it was, and only the prices say when it may trade.
    expect(after).toMatchObject({ runId: before?.runId, state: before?.state })
  })

  it("does not take a lease that still runs: the first look waits for Kalshi's time", async () => {
    const other = processWith({})
    await other.run(1_000)
    const theirs = await holder(other)
    const bot = wrongFrom(
      { aheadMs: 10 * MINUTE, isCompared: false },
      { openDocuments: () => other.store }
    )
    await bot.run(4_000)
    expect(bot.events()).not.toContain("lease_taken")
    bot.compareClocks()
    await bot.run(4_000)
    expect(bot.events()).toContain("lease_waiting")
    expect(await holder(other)).toBe(theirs)
  })

  it("waits ten seconds more at most when a first measurement far off the computer's clock has no second witness", async () => {
    const bot = wrongFrom({
      aheadMs: 10 * MINUTE,
      isCompared: false,
      isWitnessed: false,
    })
    await start(bot)
    await bot.run(1_000)
    bot.compareClocks()
    await bot.run(9_750)
    expect(bot.events()).not.toContain("lease_taken")
    await bot.run(500)
    expect(bot.events()).toContain("lease_taken")
    await bot.run(120_000)
    // The market was in its first minute at the start, and that turn is over after ten seconds.
    expect(await minutes(bot)).toEqual([2, 3])
    expect(bot.events()).not.toContain("clock_set_back")
  })

  it("looks after 5 seconds in any case, by the only clock that there is", async () => {
    const bot = wrongFrom({ isCompared: false })
    await bot.run(4_750)
    expect(bot.events()).not.toContain("lease_taken")
    await bot.run(500)
    expect(bot.events()).toContain("lease_taken")
  })

  it.each([
    // The first purchase is dated by the wrong clock.
    ["ahead", 10 * MINUTE, [11, 2, 3, 4]],
    // By that clock the market was not open yet.
    ["behind", -10 * MINUTE, [2, 3, 4]],
  ])(
    "goes on in the next minute when it ran %s, nobody could tell, and it is put right",
    async (_way, aheadMs, bought) => {
      const bot = processWith({}, {}, { aheadMs, isCompared: false })
      await start(bot)
      await bot.run(6_000)
      bot.computer.aheadMs = 0
      await bot.run(200_000)
      expect(bot.events().includes("clock_set_back")).toBe(aheadMs > 0)
      expect(await minutes(bot)).toEqual(bought)
      expect(await held(bot)).toBe(bought.length)
      expect((await bot.state())?.run?.endedTs).toBeNull()
    }
  )
})

describe("a refusal to start", () => {
  const refused = async (
    env: Env,
    changes: Partial<BotClients> = {}
  ): Promise<{ bot: Started; words: string }> => {
    const bot = processWith(env, changes)
    await bot.run(6_000)
    const last = bot.lines.at(-1)
    expect(last).toMatchObject({ level: "error", event: "bot_not_started" })
    expect(bot.events()).not.toContain("lease_taken")
    expect(await bot.state()).toBeNull()
    return { bot, words: last?.message ?? "" }
  }

  it("names every setting that is wrong", async () => {
    const { bot, words } = await refused({
      BOT_ALLOW_DEMO: "maybe",
      BOT_SHIFT_MINUTES: "-5",
    })
    expect(bot.code).toBe(EXIT.wrongSettings)
    expect(words).toContain("BOT_ALLOW_DEMO")
    expect(words).toContain("BOT_SHIFT_MINUTES")
    expect(bot.hubs).toEqual([])
  })

  it("needs a store that outlives the process", async () => {
    const { bot, words } = await refused({}, { openDocuments: memoryStore })
    expect(bot.code).toBe(EXIT.wrongSettings)
    expect(words).toContain("BLOB_READ_WRITE_TOKEN")
    expect(bot.hubs).toEqual([])
  })

  it("does not go on with the Blob store when the bucket is set wrongly", async () => {
    const { bot, words } = await refused(
      { BLOB_READ_WRITE_TOKEN: "a-token", DOCUMENTS_BUCKET: "my-bucket" },
      { openDocuments }
    )
    expect(bot.code).toBe(EXIT.wrongSettings)
    expect(words).toContain("AWS_REGION is not")
    expect(bot.hubs).toEqual([])
  })

  it.each([
    [{}, "KALSHI_API_KEY_ID and KALSHI_PRIVATE_KEY"],
    [
      { KALSHI_API_KEY_ID: "an-id", KALSHI_PRIVATE_KEY: "SECRET-WORDS" },
      "KALSHI_API_KEY_ID and KALSHI_PRIVATE_KEY",
    ],
    [
      // The key of the real exchange is no key for the demo.
      { BOT_ALLOW_DEMO: "true", KALSHI_API_KEY_ID: "an-id" },
      "KALSHI_DEMO_API_KEY_ID and KALSHI_DEMO_PRIVATE_KEY",
    ],
  ])("needs a key that works on a server: %#", async (env, names) => {
    const { bot, words } = await refused({ NODE_ENV: "production", ...env })
    expect(bot.code).toBe(EXIT.wrongSettings)
    expect(words).toContain(names)
    expect(JSON.stringify(bot.lines)).not.toContain("SECRET-WORDS")
    expect(bot.hubs).toEqual([])
    // The Bot page shows the reason too.
    const { value } = await activityOf(OWNER).load(bot.store)
    expect(value?.lines.at(-1)?.text).toBe(words)
  })

  it("ends with another code when something else fails, so that it is started again", async () => {
    const { bot, words } = await refused(
      {},
      {
        openHub() {
          throw new Error("No sockets left")
        },
      }
    )
    expect(bot.code).toBe(EXIT.failed)
    expect(words).toBe("The bot could not start: No sockets left.")
  })
})

describe("the shutdown", () => {
  it.each(["SIGTERM", "SIGINT"])(
    "cancels what waits and gives the lease up on %s",
    async (signal) => {
      const bot = await trading({})
      bot.signals.emit(signal)
      await bot.run(5_000)
      await expectCleanEnd(bot)
      // The run goes on with the next process. Only the owner or a limit ends it.
      expect((await bot.state())?.run?.endedTs).toBeNull()
    }
  )

  it("hands over by itself when its shift is over", async () => {
    const bot = await trading({ BOT_SHIFT_MINUTES: "1" })
    await bot.run(45_000)
    expect(bot.code).toBeNull()
    await bot.run(10_000)
    await expectCleanEnd(bot)
  })

  it("never takes the lease when it is told to stop while it still starts", async () => {
    let answer: () => void = () => undefined
    const slow = new Promise<{ closes: []; statuses: [] }>((done) => {
      answer = () => done({ closes: [], statuses: [] })
    })
    const bot = processWith({}, { readMinutes: () => slow })
    await bot.settle()
    bot.signals.emit("SIGTERM")
    answer()
    await bot.run(1_000)
    expect(bot.code).toBe(EXIT.done)
    expect(bot.events()).not.toContain("lease_taken")
    expect(await bot.state()).toBeNull()
    expect(bot.hub.isRunning).toBe(false)
  })

  it("does not wait for ever for a store that takes its last lines and never answers", async () => {
    const bot = await trading({})
    const { store } = bot
    const swap = store.compareAndSwap.bind(store)
    store.compareAndSwap = (name, body, expected) =>
      name.endsWith("/activity.json")
        ? new Promise(() => undefined)
        : swap(name, body, expected)
    bot.signals.emit("SIGTERM")
    await bot.run(1_000)
    expect(bot.events()).toContain("lease_released")
    expect(bot.code).toBeNull()
    await bot.run(6_000)
    expect(bot.code).toBe(EXIT.done)
  })

  it("writes down a failure that nobody handled, and goes on", async () => {
    const bot = await trading({})
    bot.signals.emit("unhandledRejection", new Error("Lost"))
    await bot.run(1_000)
    expect(bot.lines).toContainEqual(
      expect.objectContaining({ level: "error", event: "unhandled" })
    )
    expect(bot.code).toBeNull()
  })
})

describe("a process that does not find the disk of the last one", () => {
  const REAL = "bot/owner/real/state.json"

  it.each([
    { books: "names one", picked: { subaccount: 3 }, asked: "3" },
    { books: "names none", picked: {}, asked: "5" },
  ])(
    "asks for lost orders in subaccount $asked when its server names 5 and the books $books",
    async ({ picked, asked }) => {
      // Nothing leaves this computer. The list of orders never comes, so nobody takes the lease and trades.
      const accounts: (string | null)[] = []
      // The process of the case before this one can still be asking, so each has a key of its own.
      const key = `asks-in-${asked}`
      const kalshi = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation((...to) => {
          const { url, headers } = new Request(...to)
          const { pathname, searchParams } = new URL(url)
          if (pathname.endsWith("/exchange/user_data_timestamp"))
            return Promise.resolve(
              Response.json({ as_of_time: new Date(START).toISOString() })
            )
          if (
            pathname.endsWith("/portfolio/orders") &&
            headers.get("KALSHI-ACCESS-KEY") === key
          )
            accounts.push(searchParams.get("subaccount"))
          return Promise.resolve(Response.json({}, { status: 500 }))
        })
      try {
        const store = sharedStore()
        const one = processWith(
          { BOT_JOURNAL_DIR: await journalFolder() },
          {},
          { store }
        )
        await until(
          () =>
            one.events().filter((event) => event === "lease_taken").length ===
            2,
          () => one.run(LOOK_MS)
        )
        // It ends here. Its lease has run out, and its folder is gone.
        const found = await store.read(REAL)
        const books = JSON.parse(String(found && Buffer.from(found.body))) as {
          lease: object
        }
        const lease = { ...books.lease, leaseUntil: START }
        await store.write(REAL, JSON.stringify({ ...books, ...picked, lease }))
        const two = processWith(
          {
            BOT_JOURNAL_DIR: await journalFolder(),
            KALSHI_API_KEY_ID: key,
            KALSHI_PRIVATE_KEY: privateKey,
            KALSHI_TRADE_SUBACCOUNT: "5",
          },
          {},
          { store }
        )
        await until(
          () => accounts.length > 0,
          () => two.run(LOOK_MS)
        )
        expect(new Set(accounts)).toEqual(new Set([asked]))
      } finally {
        kalshi.mockRestore()
      }
    }
  )
})

describe("a process that a service starts in the place of the last one", () => {
  /** The first process, which waits for a good price. From then on the shared store takes none of its saves, so nobody tells it anything. */
  async function cutOff() {
    const store = sharedStore()
    let isCutOff = false
    const env = { BOT_JOURNAL_DIR: await journalFolder(), BOT_PLACE: "x-a" }
    const mine: DocumentStore = {
      ...store,
      compareAndSwap: (...about) =>
        isCutOff
          ? new Promise(() => undefined)
          : store.compareAndSwap(...about),
    }
    const one = processWith(env, { openDocuments: () => mine }, { store })
    one.shown.ask = 8_000
    await one.arm()
    await until(
      () => one.events().includes("run_started"),
      () => one.run(LOOK_MS)
    )
    await one.run(2_000)
    isCutOff = true
    return { env, store, one }
  }
  /** The times of an order are only taken when it leaves. */
  const hasSent = (bot: Started): boolean =>
    bot.events().includes("order_times")

  it("does not wait for its lease, and the last one sends nothing from then on", async () => {
    const { env, store, one } = await cutOff()
    const two = processWith(env, {}, { store })
    two.shown.ask = 8_000
    await until(
      () =>
        two.events().filter((event) => event === "lease_taken").length === 2,
      // No time passes, so a process that waited for the lease would never get here.
      () => two.wait(0)
    )
    // Both see a price to buy at.
    for (const bot of [one, two]) bot.shown.ask = 5_000
    await until(
      () => hasSent(two),
      () => two.run(LOOK_MS)
    )
    const refused =
      "Order over: rejected, 0 of 1 filled. Another process of the bot has started in the place of this one"
    await until(
      () => one.lines.some(({ message }) => message.includes(refused)),
      () => one.run(LOOK_MS)
    )
    expect(hasSent(one)).toBe(false)
  })

  it("waits for the lease of a process in another place", async () => {
    const { env, store, one } = await cutOff()
    const two = processWith({ ...env, BOT_PLACE: "x-b" }, {}, { store })
    await until(
      () =>
        two.events().filter((event) => event === "lease_waiting").length === 2,
      () => two.run(LOOK_MS)
    )
    await two.run(30_000)
    expect(two.events()).not.toContain("lease_taken")
    // The first one trades on, although the shared store does not answer it.
    one.shown.ask = 5_000
    await until(
      () => hasSent(one),
      () => one.run(LOOK_MS)
    )
  })

  it("hears the coin of the run while it still waits for the lease", async () => {
    const store = sharedStore()
    const one = processWith({}, {}, { store })
    await one.arm({ plan: onEther(ruleWith()) })
    await one.run(10_000)
    expect(one.followed()).toEqual([BITCOIN, ETHER])

    const two = processWith({}, {}, { store })
    await two.run(10_000)
    expect(two.events()).toContain("lease_waiting")
    expect(two.events()).not.toContain("lease_taken")
    expect(two.followed()).toEqual([BITCOIN, ETHER])
  })
})

describe("the way from a price to an order", () => {
  const STORE_MS = 400

  /** On, with a price that is no good. From now on the shared store takes `STORE_MS` for every save. */
  async function waitingForAPrice(env: Env): Promise<Started> {
    const bot = processWith(env)
    bot.shown.ask = 8_000
    await bot.arm()
    await until(
      () => bot.events().includes("run_started"),
      () => bot.run(LOOK_MS)
    )
    await bot.run(2_000)
    await until(() => true)
    expect(bot.events()).not.toContain("order_times")
    const { store } = bot
    const swap = store.compareAndSwap.bind(store)
    store.compareAndSwap = async (name, body, expected) => {
      await new Promise<void>((done) => bot.after(STORE_MS, done))
      return swap(name, body, expected)
    }
    bot.shown.ask = 5_000
    return bot
  }
  const timesOf = (bot: Started): FiveTimes | undefined =>
    bot.lines.find(({ event }) => event === "order_times")?.times

  it("takes no time at all with a journal, however slow the shared store is", async () => {
    const bot = await waitingForAPrice({
      BOT_JOURNAL_DIR: await journalFolder(),
    })
    // Between two looks, so that only the price can start the next one.
    await bot.wait(100)
    await new Promise((done) => setTimeout(done, 50))
    const ts = bot.now()
    bot.tellPrices()
    // The order leaves while the made-up time stands still.
    await until(() =>
      bot.lines.some(({ message }) => message.includes("Sent: buy"))
    )
    expect(bot.now()).toBe(ts)
    // The paper exchange takes a moment to answer.
    await until(
      () => timesOf(bot) !== undefined,
      () => bot.wait(10)
    )
    expect(timesOf(bot)).toMatchObject({
      priceTs: ts,
      decidedTs: ts,
      savedTs: ts,
      sentTs: ts,
    })
    expect(timesOf(bot)?.answeredTs).toBeLessThan(ts + STORE_MS)
  })

  it("waits for two saves in the shared store without one, and the log says so", async () => {
    const bot = await waitingForAPrice({})
    await bot.wait(100)
    const ts = bot.now()
    bot.tellPrices()
    // The look that the price starts runs before any more time passes.
    await bot.settle()
    await until(
      () => timesOf(bot) !== undefined,
      () => bot.wait(10)
    )
    const times = timesOf(bot)
    expect(times).toMatchObject({ priceTs: ts, decidedTs: ts })
    expect(times?.savedTs).toBe(ts + STORE_MS)
    expect(times?.sentTs).toBe(ts + 2 * STORE_MS)
  })
})

describe("a bot with a rule that follows every change", () => {
  const atPace = (entries: Pace["entries"]) => {
    const rule = ruleWith({
      every: 60,
      filters: { price: { min: 10, max: 60 } },
      pace: { entries, exits: "turn", perMinute: 30 },
    })
    return onEther(rule)
  }
  /** On since a turn that is long over, with a price that is no good. */
  async function between(entries: Pace["entries"]): Promise<Started> {
    const bot = processWith({})
    bot.shown.ask = 8_000
    await bot.arm({ plan: atPace(entries) })
    await bot.run(20_000)
    expect(bot.events()).toContain("run_started")
    return bot
  }
  const hasSent = (bot: Started): boolean =>
    bot.lines.some(({ message }) => message.includes("Sent: buy"))

  it("acts on a change between two turns at once, and the same rule in turns does not", async () => {
    const [fast, slow] = [await between("change"), await between("turn")]
    for (const bot of [fast, slow]) {
      bot.shown.ask = 5_000
      bot.tellPrices(ETHER)
      bot.tellChange(ETHER)
      await bot.wait(LOOK_MS)
    }
    await until(() => hasSent(fast))
    await slow.run(10_000)
    expect(hasSent(slow)).toBe(false)
    await slow.run(40_000)
    expect(hasSent(slow)).toBe(true)
  })

  it("sends nothing while the connection does not know the whole book", async () => {
    const bot = await between("change")
    bot.shown.isBookWhole = false
    bot.shown.ask = 5_000
    bot.tellChange(ETHER)
    await bot.run(10_000)
    expect(hasSent(bot)).toBe(false)
    bot.shown.isBookWhole = true
    await bot.run(2 * LOOK_MS)
    await until(() => hasSent(bot))
  })

  /** What the bot says of its first whole minute, in which `tell` happened. */
  const minuteWith = async (tell: (bot: Started) => void) => {
    const bot = await between("change")
    tell(bot)
    await bot.run(50_000)
    const speed = (await readBotStatus(bot.store, OWNER))?.engineSpeed
    if (!speed) throw new Error("It did not say how fast it is.")
    return speed
  }

  it("answers a burst with one look on the newest state, and counts what it joined", async () => {
    const quiet = await minuteWith(() => undefined)
    const busy = await minuteWith((bot) => {
      for (let n = 0; n < 5_000; n++) bot.tellChange(ETHER)
    })
    expect(busy.events - quiet.events).toBe(5_000)
    expect(busy.looks - quiet.looks).toBeLessThanOrEqual(1)
    expect(busy.joined - quiet.joined).toBeGreaterThanOrEqual(4_999)
  })

  it("is not started by what happens on contracts that it does not trade", async () => {
    const quiet = await minuteWith(() => undefined)
    const other = await minuteWith((bot) => {
      bot.tellChange(BITCOIN)
    })
    expect(other.events).toBe(quiet.events)
  })
})
