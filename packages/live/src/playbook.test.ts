import type { MarketBars, PlaybookRule, Rule } from "@ktrader/core"
import { learnFrom, trustOn } from "@ktrader/core/learning/trust"
import { follow, newMemory } from "@ktrader/core/playbook/memory"
import { replayPlaybook } from "@ktrader/core/playbook/replay"
import { playWindow } from "@ktrader/core/strategy/window"
import { memoryStore, type Viewer } from "@ktrader/db"
import { describe, expect, it } from "vitest"

import type { BarsLoader } from "./bars"
import {
  advancePlaybook,
  choiceFor,
  type Playbook,
  PLAYBOOKS,
  readPlaybook,
} from "./playbook"
import { fakePast, windowAt } from "./testing/fake-past"
import { advanceTrust, readTrust } from "./trust"

const MINUTE = 60_000
const WINDOW = 15 * MINUTE
const DAY = 24 * 60 * MINUTE
/** A Monday, a few seconds after a window closed. */
const CLOSE = Date.UTC(2026, 11, 28, 15)
const NOW = CLOSE + 20_000
const ME: Viewer = { userId: "me", role: "owner" }

/** Buys one side after the first minute and holds it to the result. */
const always = (side: "yes" | "no"): Rule => ({
  version: 1,
  market: "updown",
  entry: { kind: "always", side },
  filters: {
    secondsLeft: { min: 60, max: 840 },
    price: { min: 1, max: 99 },
    maxSpread: 5,
    hours: null,
    skipNews: false,
  },
  order: { kind: "take", maxSlippage: 1 },
  exit: {
    target: null,
    stop: null,
    after: null,
    beforeClose: null,
    onReversal: false,
    targetStyle: "take",
  },
  size: { kind: "contracts", contracts: 1 },
  maxEntries: 1,
  cooldown: 0,
})
const rules: PlaybookRule[] = [
  { id: "up", name: "Always up", rule: always("yes") },
  { id: "down", name: "Always down", rule: always("no") },
]
const playbook: Playbook = {
  series: "KXBTC15M",
  rules,
  settings: {
    start: [-150, 0],
    spread: [125, 100],
    halfLife: 40,
    noise: 3_000,
    noiseWorth: 50,
    trust: 0.95,
  },
}

/** Works until there is nothing left to do. Returns how many calls that took. */
async function catchUp(
  store: ReturnType<typeof memoryStore>,
  load: BarsLoader,
  now: number,
  book = playbook
): Promise<number> {
  while (await advanceTrust(store, "KXBTC15M", load, now));
  let calls = 1
  while (await advancePlaybook(store, ME, book, load, now)) calls++
  return calls
}

/** Windows the first rule has a result for, those too new for the next pick included. */
async function resultsIn(
  store: ReturnType<typeof memoryStore>
): Promise<number> {
  const memory = (await readPlaybook(store, ME, playbook))?.memory
  const waiting = memory?.news.filter(({ ruleId }) => ruleId === "up") ?? []
  return (memory?.beliefs.get("up")?.results ?? 0) + waiting.length
}

describe("advancePlaybook", () => {
  it("learns from the past month and a half and trusts the rule that made money", async () => {
    const store = memoryStore()
    const { load } = fakePast()
    expect(await readPlaybook(store, ME, playbook)).toBeNull()
    expect(await catchUp(store, load, NOW)).toBe(45)

    const state = await readPlaybook(store, ME, playbook)
    expect(state?.through).toBe(CLOSE)
    const choice = state && choiceFor(state, playbook, CLOSE + WINDOW, 0.002)
    expect(choice?.ruleId).toBe("up")
    expect(choice?.share).toBeGreaterThan(0.9)
    const [up, down] = choice?.standings ?? []
    expect(up).toMatchObject({ ruleId: "up", results: 45 * 96 })
    expect(up?.edge).toBeGreaterThan(1_000)
    expect(down?.edge).toBeLessThan(-1_000)
  })

  it("ends up where a replay of the same windows does", async () => {
    const store = memoryStore()
    // This one needs odds that have earned some trust, which takes them two weeks.
    const learned: PlaybookRule = {
      id: "learned",
      name: "Learned odds",
      rule: {
        ...always("yes"),
        entry: { kind: "edge", minEdge: 1, odds: "blended" },
      },
    }
    const book = { ...playbook, rules: [...rules, learned] }
    await catchUp(store, fakePast({ ours: 0.7 }).load, NOW, book)
    const bars = Array.from({ length: 45 * 96 }, (_, i) =>
      windowAt(CLOSE - (45 * 96 - 1 - i) * WINDOW, 0.7)
    )
    const { nights } = learnFrom(null, bars)
    const windows = bars.map((one) =>
      playWindow(one, book.rules, trustOn(nights, one.openTs))
    )
    const traded = windows.filter(({ trades }) => trades.get("learned")?.length)
    const first = Date.UTC(2026, 10, 27)
    expect(traded[0]?.openTs).toBe(first)
    expect(traded.length).toBe((CLOSE - first) / WINDOW)

    const ids = book.rules.map(({ id }) => id)
    const replay = replayPlaybook(ids, windows, playbook.settings)
    const state = await readPlaybook(store, ME, book)
    expect(state?.memory).toEqual(
      windows.reduce(
        (memory, window) => follow(memory, window, playbook.settings).memory,
        newMemory(ids, playbook.settings)
      )
    )
    const picked = replay.picks.filter(({ ruleId }) => ruleId !== null)
    expect(picked.length).toBeGreaterThan(700)
    expect(
      state?.picks.map(({ openTs, ruleId, share }) => [openTs, ruleId, share])
    ).toEqual(
      picked.slice(-700).map(({ ts, ruleId, share }) => [ts, ruleId, share])
    )
    // What every pick made, after a fee of 1.75 cents.
    const nets = new Set(state?.picks.map(({ net }) => net))
    expect([...nets].toSorted((a, b) => (a ?? 0) - (b ?? 0))).toEqual([
      -5_175, 4_825,
    ])
  })

  it("does not get ahead of what is known about our odds", async () => {
    const store = memoryStore()
    const { load, asked } = fakePast()
    expect(await advancePlaybook(store, ME, playbook, load, NOW)).toBe(false)
    expect(asked).toEqual([])
    await advanceTrust(store, "KXBTC15M", load, NOW)
    expect(await advancePlaybook(store, ME, playbook, load, NOW)).toBe(false)
    const through = CLOSE - 44 * DAY
    expect((await readTrust(store, "KXBTC15M"))?.through).toBe(through)
    expect((await readPlaybook(store, ME, playbook))?.through).toBe(through)
  })

  it("adds one window at a time from then on", async () => {
    const store = memoryStore()
    const { load, asked } = fakePast()
    await catchUp(store, load, NOW)
    asked.length = 0
    // Nothing has closed since.
    expect(await catchUp(store, load, NOW + 14 * MINUTE)).toBe(1)
    expect(asked).toEqual([])
    expect(await catchUp(store, load, NOW + WINDOW)).toBe(1)
    const window = CLOSE + WINDOW
    // Once for our odds and once for the rules.
    const request = { series: "KXBTC15M", from: window, to: window }
    expect(asked).toEqual([request, request])
    expect((await readPlaybook(store, ME, playbook))?.through).toBe(
      CLOSE + WINDOW
    )
  })

  it("waits an hour for a late result, then goes on without it", async () => {
    const store = memoryStore()
    await catchUp(store, fakePast().load, NOW)
    const late = CLOSE + WINDOW
    const version = async () => (await store.read("playbook/me.json"))?.etag
    const through = async (now: number, missing: number[]) => {
      await catchUp(store, fakePast({ missing }).load, now)
      return (await readPlaybook(store, ME, playbook))?.through
    }
    const before = await version()
    expect(await through(NOW + 3 * WINDOW, [late])).toBe(CLOSE)
    // Every save costs money, so there is none without news.
    expect(await version()).toBe(before)
    // It arrives after all. The one before the next gap counts, the one behind it has to wait.
    expect(await through(NOW + 3 * WINDOW, [late + WINDOW])).toBe(late)
    expect(await through(NOW + 3 * WINDOW, [])).toBe(CLOSE + 3 * WINDOW)
    expect(await resultsIn(store)).toBe(45 * 96 + 3)
    const next = CLOSE + 4 * WINDOW
    expect(await through(next + 59 * MINUTE, [next])).toBe(CLOSE + 3 * WINDOW)
    expect(await through(next + 60 * MINUTE, [next])).toBe(next + 4 * WINDOW)
    expect(await resultsIn(store)).toBe(45 * 96 + 7)
  })

  it("starts over with other rules or settings, and when its document is damaged", async () => {
    const store = memoryStore()
    const { load, asked } = fakePast()
    await catchUp(store, load, NOW)
    const inverted = rules.map((one) => ({ ...one, rule: always("no") }))
    const others: Playbook[] = [
      { ...playbook, rules: rules.slice(0, 1) },
      { ...playbook, rules: inverted },
      { ...playbook, settings: { ...playbook.settings, halfLife: 20 } },
    ]
    for (const other of others)
      expect(await readPlaybook(store, ME, other)).toBeNull()
    // A new name does not change what a rule does.
    const renamed = rules.map((one) => ({ ...one, name: "Something else" }))
    expect(
      await readPlaybook(store, ME, { ...playbook, rules: renamed })
    ).not.toBeNull()

    asked.length = 0
    const [other = playbook] = others
    expect(await catchUp(store, load, NOW, other)).toBe(45)
    expect(asked[0]?.from).toBe(CLOSE - 45 * DAY + WINDOW)

    await store.write("playbook/me.json", new TextEncoder().encode("{"))
    expect(await readPlaybook(store, ME, playbook)).toBeNull()
    expect(await catchUp(store, load, NOW)).toBe(45)
  })

  it("throws its work away when another one was quicker", async () => {
    const store = memoryStore()
    const { load } = fakePast()
    while (await advanceTrust(store, "KXBTC15M", load, NOW));
    const slow: BarsLoader = async (request) => {
      await advancePlaybook(store, ME, playbook, load, NOW)
      await advancePlaybook(store, ME, playbook, load, NOW)
      return load(request)
    }
    expect(await advancePlaybook(store, ME, playbook, slow, NOW)).toBe(false)
    expect(await resultsIn(store)).toBe(2 * 96)
    await catchUp(store, load, NOW)
    expect(await resultsIn(store)).toBe(45 * 96)
  })

  it("keeps what it knows when Kalshi does not answer", async () => {
    const store = memoryStore()
    const { load } = fakePast()
    await catchUp(store, load, NOW)
    await advanceTrust(store, "KXBTC15M", load, NOW + WINDOW)
    const fail = () => Promise.reject(new Error("no answer"))
    await expect(
      advancePlaybook(store, ME, playbook, fail, NOW + WINDOW)
    ).rejects.toThrow("no answer")
    expect((await readPlaybook(store, ME, playbook))?.through).toBe(CLOSE)
  })
})

describe("choiceFor", () => {
  it("says nothing while a result that is out has not been counted", async () => {
    const store = memoryStore()
    await catchUp(store, fakePast().load, NOW)
    const state = await readPlaybook(store, ME, playbook)
    if (!state) throw new Error("there is nothing to choose from")
    const at = (openTs: number) => choiceFor(state, playbook, openTs, 0.002)
    // The result of the window before is never known in time.
    expect(at(CLOSE + WINDOW)?.ruleId).toBe("up")
    expect(at(CLOSE + 2 * WINDOW)).toBeNull()
  })
})

describe("the hourly playbook", () => {
  const HOUR = 60 * MINUTE
  /** Two price levels that go together: both win or both lose. */
  const levels = (closeTs: number): MarketBars[] =>
    [50_000, 50_100].map((floorStrike) => {
      const column = (value: number) => new Uint16Array(60).fill(value)
      return {
        ...windowAt(closeTs),
        ticker: `ABOVE-${closeTs}-${floorStrike}`,
        kind: "above",
        openTs: closeTs - HOUR,
        floorStrike,
        bid: column(4_900),
        ask: column(5_000),
        low: column(0),
        high: column(0),
        odds: column(5_000),
        bigNet: new Float32Array(60),
        index: new Float64Array(60).fill(50_000),
      }
    })
  const load: BarsLoader = ({ from, to }) => {
    const bars: MarketBars[] = []
    for (let closeTs = from; closeTs <= to; closeTs += HOUR)
      bars.push(...levels(closeTs))
    return Promise.resolve(bars)
  }
  const hourly: Playbook = {
    ...playbook,
    series: "KXBTCD",
    rules: rules.map((one) => ({
      ...one,
      rule: { ...one.rule, market: "above" },
    })),
  }

  it("counts an hour once, however many price levels it has, in a record of its own", async () => {
    const store = memoryStore()
    while (await advanceTrust(store, "KXBTCD", load, NOW));
    while (await advancePlaybook(store, ME, hourly, load, NOW));
    const state = await readPlaybook(store, ME, hourly)
    expect(state?.through).toBe(CLOSE)
    const waiting = state?.memory.news.filter(({ ruleId }) => ruleId === "up")
    const learned = state?.memory.beliefs.get("up")?.results ?? 0
    expect(learned + (waiting?.length ?? 0)).toBe(45 * 24)
    // The 15-minute record is another document, and nobody touched it.
    expect(await store.read("playbook/me.json")).toBeNull()
    expect(await store.read("playbook/KXBTCD/me.json")).not.toBeNull()
  })

  it("picks for an hour until the one before the last is missing", async () => {
    const store = memoryStore()
    while (await advanceTrust(store, "KXBTCD", load, NOW));
    while (await advancePlaybook(store, ME, hourly, load, NOW));
    const state = await readPlaybook(store, ME, hourly)
    if (!state) throw new Error("there is nothing to choose from")
    const at = (openTs: number) => choiceFor(state, hourly, openTs, 0.002)
    expect(at(CLOSE + HOUR)).not.toBeNull()
    expect(at(CLOSE + 2 * HOUR)).toBeNull()
  })

  it("has rules for its own contracts only", () => {
    for (const { series, rules: own } of Object.values(PLAYBOOKS)) {
      expect(own.length).toBeGreaterThan(0)
      for (const { rule } of own)
        expect(rule.market).toBe(series === "KXBTCD" ? "above" : "updown")
    }
  })
})
