/** The bot's process from its start to its end, with a made-up environment and stand-ins for everything outside it. */
import { generateKeyPairSync } from "node:crypto"
import { EventEmitter } from "node:events"

import type { BotControl, LiveEvent, Rule } from "@ktrader/core"
import { CONTRACT, DOLLAR } from "@ktrader/core"
import { openPositions } from "@ktrader/core/risk/account"
import { openOrders } from "@ktrader/core/risk/order-machine"
import type { BotOwner, DocumentStore } from "@ktrader/db"
import {
  activityOf,
  changeBotControl,
  memoryStore,
  readBotState,
  readBotStatus,
} from "@ktrader/db"
import { upDownOf } from "@ktrader/kalshi/coins"
import { DEMO_HOSTS } from "@ktrader/kalshi/hosts"
import { StepClock } from "@ktrader/kalshi/testing/step-clock"
import type { OpenHubOptions } from "@ktrader/live/open-hub"
import { leaveNightlyTrust, leaveNights } from "@ktrader/live/testing/nights"
import { describe, expect, it } from "vitest"

import type { Env } from "./config"
import { EXIT, findTradeKey, runBot } from "./start"
import type { BotClients } from "./start"
import { LIMITS, market, OPEN, OWNER, ruleWith } from "./testing/bench"
import { leaveLearning } from "./testing/learning"

const START = OPEN + 60_000
const TICKER = "TEST-1"
const LOOK_MS = 250
const [BITCOIN, ETHER] = ["KXBTC15M", "KXETH15M"] as const
/** The one market that the made-up hub of a series lists. */
const tickerOf = (series: string): string =>
  series === BITCOIN ? TICKER : `${series}-1`

/** Bids next to the best bid and waits there. */
const WAITS = ruleWith({
  order: { kind: "wait", offset: 0, cancelAfter: 600, cancelOnMove: null },
})

const { privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
})

/** A stream of prices that a test fills. */
interface FakeHub {
  isRunning: boolean
  listeners: Set<(event: LiveEvent) => void>
}

interface Line {
  level: string
  event: string
  botId: string | null
  message: string
}

/** A process on made-up time. Nothing it does leaves this computer. */
function processWith(env: Env, changes: Partial<BotClients> = {}) {
  const step = new StepClock(START)
  const signals = new EventEmitter()
  // The bot refuses a store that forgets. This one stands in for the real one.
  const store: DocumentStore = { ...memoryStore(), kind: "blob" }
  const lines: Line[] = []
  const hubs: OpenHubOptions[] = []
  /** One for each series that was ever followed. */
  const bySeries = new Map<string, FakeHub>()
  const hubFor = (series: string): FakeHub => {
    const hub = bySeries.get(series) ?? {
      isRunning: false,
      listeners: new Set(),
    }
    bySeries.set(series, hub)
    return hub
  }
  const hub = hubFor(BITCOIN)
  const seen = { databases: 0, minutes: 0 }
  /** Whether the official index of the other coins arrives. */
  const index = { isAway: false }

  const prices = (series: string): LiveEvent[] => {
    const ts = step.now()
    const ticker = tickerOf(series)
    const bid = { price: 4_800, qty: 100 * CONTRACT }
    const ask = { price: 5_000, qty: 100 * CONTRACT }
    const quote = {
      ticker,
      ts,
      bid: bid.price,
      bidQty: bid.qty,
      ask: ask.price,
      askQty: ask.qty,
      last: null,
    }
    return [
      { type: "quotes", quotes: [quote] },
      { type: "book", book: { ticker, ts, bids: [bid], asks: [ask] } },
      // A coin other than Bitcoin is traded on its official index only.
      ...(series === BITCOIN || index.isAway
        ? []
        : [
            {
              type: "index",
              coin: upDownOf(series)!.coin.id,
              tick: { ts, provenTs: ts, value: 3_000, source: "official" },
            } as const,
          ]),
    ]
  }

  const clients: BotClients = {
    openDocuments: () => store,
    getDb() {
      seen.databases++
      return Promise.resolve(null)
    },
    openHub(options) {
      hubs.push(options)
      const series = options.of?.series ?? BITCOIN
      const one = hubFor(series)
      const markets: LiveEvent = {
        type: "markets",
        markets: [
          market({
            ticker: tickerOf(series),
            seriesTicker: series,
            // As it stands it is one of Bitcoin's, and another coin's engine has no odds for that. This one asks for a rise of one percent.
            ...(series !== BITCOIN && {
              coin: upDownOf(series)!.coin.id,
              floorStrike: 3_030,
            }),
          }),
        ],
      }
      return {
        start() {
          one.isRunning = true
          // A hub that has read its contracts says so.
          for (const listener of [...one.listeners]) listener(markets)
        },
        stop() {
          one.isRunning = false
        },
        on(listener) {
          one.listeners.add(listener)
          return () => one.listeners.delete(listener)
        },
        snapshot: () => [
          {
            type: "hello",
            mode: "socket",
            now: step.now(),
            lifetimeMs: 3_600_000,
          },
          markets,
          ...prices(series),
        ],
      }
    },
    rest: {
      event: () => Promise.reject(new Error("Nobody should ask.")),
      markets: () => Promise.reject(new Error("Nobody should ask.")),
    },
    readMinutes() {
      seen.minutes++
      return Promise.resolve({ closes: [] })
    },
    askIndexList: () => Promise.reject(new Error("Nobody should ask.")),
    clock: { now: step.now, ...step.timers },
    signals,
    write(line) {
      lines.push(JSON.parse(line) as Line)
    },
    ...changes,
  }

  let code: number | null = null
  const ended = runBot(env, clients).then((answer) => (code = answer))
  /** Lets everything run that needs no time to pass. */
  const settle = async (): Promise<void> => {
    for (let turn = 0; turn < 5; turn++)
      await new Promise((done) => setImmediate(done))
  }
  return {
    store,
    signals,
    lines,
    hubs,
    hub,
    index,
    seen,
    ended,
    settle,
    get code() {
      return code
    },
    now: step.now,
    events: () => lines.map(({ event }) => event),
    /** Lets time pass, with fresh prices at every step. */
    async run(ms: number): Promise<void> {
      await settle()
      for (let passed = 0; passed < ms; passed += LOOK_MS) {
        for (const [series, { listeners }] of bySeries)
          for (const event of prices(series))
            for (const listener of [...listeners]) listener(event)
        step.runUntil(step.now() + LOOK_MS)
        await settle()
      }
    },
    arm: (changes: Partial<BotControl> = {}) =>
      changeBotControl(store, OWNER, step.now(), (): Partial<BotControl> => ({
        enabled: true,
        mode: "paper",
        plan: { kind: "rule", rule: WAITS, counted: false, checksum: null },
        limits: LIMITS,
        armedTs: step.now(),
        armedUntil: step.now() + 3_600_000,
        flattenOnStop: false,
        ...changes,
      })),
    /** The series whose prices the process hears right now. */
    followed: () =>
      [...bySeries].flatMap(([series, { isRunning }]) =>
        isRunning ? [series] : []
      ),
    state: async () => (await readBotState(store, OWNER)).saved,
  }
}
type Started = ReturnType<typeof processWith>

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

/** A plan with one strategy on Ether's 15-minute contracts. */
const onEther = (rule: Rule): BotControl["plan"] => ({
  kind: "set",
  legs: [{ id: "eth", rule, markets: [{ series: ETHER, share: 1 }] }],
})

describe("the start", () => {
  it("trades on paper with the prices of the real exchange", async () => {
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
      account: { start: 250 * DOLLAR },
    })
    expect(await readBotStatus(bot.store, OWNER)).toMatchObject({
      state: "running",
      mode: "paper",
    })
    // No database is named, so none is asked for.
    expect(bot.seen.databases).toBe(0)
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
          return Promise.resolve({ closes: [] })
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
    // The engine needs a day of minutes before it has odds at all.
    const closes = Array.from({ length: 1_500 }, (_, i) => ({
      ts: START - (1_500 - i) * 60_000,
      close: i % 2 === 0 ? 3_000 : 3_001.5,
    }))
    const bot = processWith(
      {},
      { readMinutes: () => Promise.resolve({ closes }) }
    )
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
    await leaveNightlyTrust(bot.store, ETHER, bot.now())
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
  })

  it("says when this computer's clock is wrong", async () => {
    const bot = processWith({})
    await bot.settle()
    const kalshi = {
      id: "kalshi",
      label: "Kalshi",
      state: "live",
      lastTs: null,
      delayMs: null,
      clockGapMs: 5_000,
      note: null,
    } as const
    for (const listener of bot.hub.listeners)
      listener({ type: "health", feeds: [kalshi] })
    expect(bot.lines).toContainEqual(
      expect.objectContaining({ level: "warn", event: "clock" })
    )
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
      BOT_PAPER_CASH: "a lot",
      BOT_SHIFT_MINUTES: "-5",
    })
    expect(bot.code).toBe(EXIT.wrongSettings)
    expect(words).toContain("BOT_PAPER_CASH")
    expect(words).toContain("BOT_SHIFT_MINUTES")
    expect(bot.hubs).toEqual([])
  })

  it("needs a store that outlives the process", async () => {
    const { bot, words } = await refused({}, { openDocuments: memoryStore })
    expect(bot.code).toBe(EXIT.wrongSettings)
    expect(words).toContain("BLOB_READ_WRITE_TOKEN")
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
    const slow = new Promise<{ closes: [] }>((done) => {
      answer = () => done({ closes: [] })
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
