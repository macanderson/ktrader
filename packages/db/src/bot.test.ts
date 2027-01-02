import {
  type BotControl,
  type BotPlan,
  type BotStatus,
  type BotTurn,
  DEFAULT_LIMITS,
  DEFAULT_MONEY,
  defaultPlan,
  PAPER_LIMITS,
  planFor,
  REAL_LIMITS,
  REAL_MONEY,
  ruleChecksum,
  SIGNAL_GENESIS,
} from "@ktrader/core"
import type { EndedPaperRun } from "@ktrader/core/go-live/ended-paper-runs"
import {
  PAPER_RUN_LIMITS,
  PAPER_RUN_PLAN,
  paperRunStart,
} from "@ktrader/core/go-live/paper-run"
import type { LegStatus, PlanLeg } from "@ktrader/core/plan-legs"
import type { SpeedReport } from "@ktrader/core/records/speed"
import { LEARNED_ODDS } from "@ktrader/core/rules/learned-odds"
import { market } from "@ktrader/core/sim/testing"
import { emptyTurn } from "@ktrader/core/sim/turn-reading"
import { beforeEach, describe, expect, it, vi } from "vitest"

import { type DocumentStore, memoryStore } from "./blob"
import {
  armBot,
  assignRule,
  assignSet,
  changeBotControl,
  clearBotOrder,
  readBotControl,
  readBotStatus,
  readBotSwitch,
  setBotLimits,
  setBotMoney,
  setBotPlan,
  setKalshiAccount,
  startOver,
  startPaperRun,
  stopBot,
  writeBotStatus,
} from "./bot"
import type { BotOwner } from "./bot-owner"
import { isReadByOlderBot } from "./testing/running-bot"
import { NOW, order, RULE } from "./testing/samples"
import type { Viewer } from "./viewer"

const owner: Viewer = { userId: "owner", role: "owner" }
const other: Viewer = {
  userId: "other",
  role: "member",
  accountId: "other",
}

/** Two strategies side by side: one on two series with a share each, one on a third. */
const LEGS: PlanLeg[] = [
  {
    id: "btc",
    rule: RULE,
    markets: [
      { series: "TEST15", share: 0.5 },
      { series: "OTHER15", share: 0.25, grows: true },
    ],
  },
  { id: "eth", rule: LEARNED_ODDS, markets: [{ series: "THIRD15", share: 1 }] },
]

let store: DocumentStore
beforeEach(() => {
  store = memoryStore()
})

describe("the bot's control document", () => {
  const FILE = "bot/owner/control.json"
  const armed: BotControl = {
    revision: 7,
    updatedTs: NOW,
    enabled: true,
    mode: "live",
    plan: {
      kind: "rule",
      rule: RULE,
      counted: true,
      checksum: ruleChecksum(RULE),
    },
    limits: DEFAULT_LIMITS,
    money: DEFAULT_MONEY,
    armedTs: NOW - 60_000,
    armedUntil: NOW + 3_600_000,
    flattenOnStop: true,
    clearedOrders: [],
  }
  const off: BotControl = {
    revision: 0,
    updatedTs: 0,
    enabled: false,
    mode: "paper",
    plan: null,
    limits: DEFAULT_LIMITS,
    money: null,
    armedTs: 0,
    armedUntil: 0,
    flattenOnStop: false,
    clearedOrders: [],
  }
  /** What a damaged document takes with it. */
  const lost = ["plan", "money", "limits"]

  it("is read back as it was written", async () => {
    await store.write(FILE, JSON.stringify(armed))
    expect(await readBotControl(store, owner)).toEqual({
      control: armed,
      problem: null,
    })
  })

  it("keeps a plan of several strategies, each with its series and its shares", async () => {
    const set: BotControl = { ...armed, plan: { kind: "set", legs: LEGS } }
    await store.write(FILE, JSON.stringify(set))
    expect(await readBotControl(store, owner)).toEqual({
      control: set,
      problem: null,
    })
  })

  it("means off when a strategy of the plan is damaged", async () => {
    const [first, second] = LEGS
    const broken: unknown[] = [
      // A name that does not fit into an order id.
      [{ ...first, id: "Not a name" }, second],
      [{ ...first, id: "" }, second],
      [{ ...first, rule: { ...RULE, market: "?" } }, second],
      [{ ...first, rule: undefined }, second],
      [{ ...first, markets: "TEST15" }, second],
      [{ ...first, markets: [{ series: "TEST15" }] }, second],
      [{ ...first, markets: [{ series: "TEST15", share: "half" }] }, second],
      [{ ...first, markets: [{ series: 15, share: 1 }] }, second],
      // A part grows or the field is left out. No other value says anything.
      [
        { ...first, markets: [{ series: "TEST15", share: 1, grows: false }] },
        second,
      ],
      [
        { ...first, markets: [{ series: "TEST15", share: 1, grows: 1 }] },
        second,
      ],
      [{ ...first, shares: 1 }, second],
      [first, "eth"],
      "btc",
    ]
    for (const legs of broken) {
      const text = JSON.stringify({ ...armed, plan: { kind: "set", legs } })
      await store.write(FILE, text)
      expect(await readBotControl(store, owner), text).toEqual({
        control: off,
        problem: "damaged",
        lost,
      })
    }
    // A set and a rule in one plan is neither.
    const both = { kind: "set", legs: LEGS, rule: RULE }
    await store.write(FILE, JSON.stringify({ ...armed, plan: both }))
    expect((await readBotControl(store, owner)).problem).toBe("damaged")
  })

  it("reads a plan that picked among several rules as no plan", async () => {
    const picked = { ...armed, plan: { kind: "playbook" } }
    await store.write(FILE, JSON.stringify(picked))
    expect(await readBotControl(store, owner)).toEqual({
      control: { ...armed, plan: null },
      problem: null,
    })
  })

  it("can have limits that are not set and a permission without an end", async () => {
    const open: BotControl = {
      ...armed,
      armedUntil: null,
      limits: { ...DEFAULT_LIMITS, maxDrawdown: null, maxOpenOrders: null },
    }
    await store.write(FILE, JSON.stringify(open))
    expect(await readBotControl(store, owner)).toEqual({
      control: open,
      problem: null,
    })
  })

  it("means off when it is missing", async () => {
    expect(await readBotControl(store, owner)).toEqual({
      control: off,
      problem: "missing",
    })
  })

  it("means off when any part of it is gone or of the wrong kind", async () => {
    const paths = (value: unknown, path: string[] = []): string[][] =>
      typeof value === "object" && value !== null
        ? [
            ...(path.length > 0 ? [path] : []),
            ...Object.entries(value).flatMap(([key, item]) =>
              paths(item, [...path, key])
            ),
          ]
        : [path]
    const change = (path: string[], to: unknown): string => {
      const copy = structuredClone(armed) as unknown as Record<string, unknown>
      let at = copy
      for (const key of path.slice(0, -1)) at = at[key] as typeof copy
      at[path.at(-1) ?? ""] = to
      return JSON.stringify(copy)
    }

    const all = paths(armed)
    expect(all.length).toBeGreaterThan(45)
    for (const path of all)
      // An undefined field disappears from the JSON. Only the cleared orders are a list, and only they and the money settings may be missing.
      for (const broken of [undefined, [], "?", -Infinity, { kind: "?" }]) {
        const isList = broken === undefined || Array.isArray(broken)
        if (path.join(".") === "clearedOrders" && isList) continue
        // Money settings are missing from an older document.
        if (path.join(".") === "money" && broken === undefined) continue
        const text = change(path, broken)
        // Infinity becomes null, which is a proper value for a few of the fields.
        if (broken === -Infinity && isNullable(path)) continue
        await store.write(FILE, text)
        expect(await readBotControl(store, owner), text).toEqual({
          control: off,
          problem: "damaged",
          lost,
        })
      }
  })

  it("still tells its switch, and what a stop does, when the rest cannot be read", async () => {
    // No document at all.
    expect(await readBotSwitch(store, owner)).toBeNull()
    // A field that this code does not know, as a newer web app would write.
    for (const said of [
      { enabled: true, flattenOnStop: false },
      { enabled: false, flattenOnStop: false },
      { enabled: false, flattenOnStop: true },
    ]) {
      const text = JSON.stringify({ ...armed, ...said, somethingNew: 1 })
      await store.write(FILE, text)
      expect((await readBotControl(store, owner)).problem).toBe("damaged")
      expect(await readBotSwitch(store, owner)).toEqual(said)
    }
    // A stop that does not say in a known way whether it sells.
    for (const flattenOnStop of [undefined, 1, null]) {
      const text = JSON.stringify({ ...armed, enabled: false, flattenOnStop })
      await store.write(FILE, text)
      expect(await readBotSwitch(store, owner)).toEqual({
        enabled: false,
        flattenOnStop: null,
      })
    }
    // Not even the switch.
    for (const text of ["{", "[]", "null", JSON.stringify({ enabled: 1 })]) {
      await store.write(FILE, text)
      expect(await readBotSwitch(store, owner), text).toBeNull()
    }
    // A store that does not answer is not a switch that is off.
    store.read = () => Promise.reject(new Error("The store is down."))
    await expect(readBotSwitch(store, owner)).rejects.toThrow(
      "The store is down."
    )
  })

  it("means off when it was saved before the limit for the fall from the best point existed", async () => {
    const { maxDrawdown: _, ...older } = DEFAULT_LIMITS
    await store.write(FILE, JSON.stringify({ ...armed, limits: older }))
    expect(await readBotControl(store, owner)).toEqual({
      control: off,
      problem: "damaged",
      lost,
    })
  })

  const isNullable = (path: string[]): boolean =>
    path[0] === "limits" ||
    [
      "armedUntil",
      "money",
      "money.maxTrade",
      "plan",
      "plan.checksum",
      "plan.rule.filters.hours",
      "plan.rule.order.cancelOnMove",
      "plan.rule.exit.target",
      "plan.rule.exit.stop",
      "plan.rule.exit.after",
      "plan.rule.exit.beforeClose",
    ].includes(path.join("."))

  it("is read when it was saved before orders could be cleared", async () => {
    const { clearedOrders: _, ...older } = armed
    await store.write(FILE, JSON.stringify(older))
    expect(await readBotControl(store, owner)).toEqual({
      control: armed,
      problem: null,
    })
    // An id that is none is damage all the same.
    for (const clearedOrders of [[""], [1], [null], { 0: "run-1-A-1" }]) {
      await store.write(FILE, JSON.stringify({ ...armed, clearedOrders }))
      expect((await readBotControl(store, owner)).problem).toBe("damaged")
    }
  })

  it("means off when it asks for something this version does not know", async () => {
    const { filters, exit } = RULE
    const withRule = (changes: object) => ({
      ...armed,
      plan: { ...armed.plan, rule: { ...RULE, ...changes } },
    })
    for (const newer of [
      { ...armed, pausedUntil: NOW },
      { ...armed, limits: { ...DEFAULT_LIMITS, maxFees: 1 } },
      { ...armed, plan: { kind: "all-rules" } },
      { ...armed, plan: { kind: "playbook", rule: RULE } },
      // A plan from before the frozen rule: nothing says whether the run counts.
      { ...armed, plan: { kind: "rule", rule: RULE } },
      withRule({ version: 2 }),
      withRule({ filters: { ...filters, weekends: false } }),
      // Fine field by field, but a contract bought at 10 cents cannot fall by 50.
      withRule({ exit: { ...exit, stop: 50 } }),
    ]) {
      await store.write(FILE, JSON.stringify(newer))
      expect(await readBotControl(store, owner)).toEqual({
        control: off,
        problem: "damaged",
        lost,
      })
    }
  })

  it("means off when it is not the JSON it should be", async () => {
    const text = JSON.stringify(armed)
    for (const broken of [
      "",
      "null",
      "true",
      "[]",
      "{}",
      `[${text}]`,
      text.slice(0, -1),
      `${text}}`,
      text.replace('"live"', '"LIVE"'),
      "<!doctype html>",
    ]) {
      await store.write(FILE, broken)
      const { control, problem } = await readBotControl(store, owner)
      expect([broken, problem, control.enabled]).toEqual([
        broken,
        "damaged",
        false,
      ])
    }
  })

  it("means off when the store cannot be reached", async () => {
    store.read = () => Promise.reject(new Error("no connection"))
    const onError = vi.fn()
    expect(await readBotControl(store, owner, onError)).toEqual({
      control: off,
      problem: "unreachable",
    })
    expect(onError.mock.calls).toEqual([[new Error("no connection")]])
  })

  it("cannot be switched on by changing an answer", async () => {
    const { control } = await readBotControl(store, owner)
    control.enabled = true
    control.limits.maxOpenLoss = 1e12
    expect((await readBotControl(store, owner)).control).toEqual(off)
  })

  it("belongs to one person", async () => {
    await changeBotControl(store, owner, NOW, () => ({ enabled: true }))
    expect((await readBotControl(store, owner)).control.enabled).toBe(true)
    expect((await readBotControl(store, other)).problem).toBe("missing")
  })

  it("starts from off and counts every change", async () => {
    await changeBotControl(store, owner, NOW, () => ({ mode: "demo" }))
    const first = (await readBotControl(store, owner)).control
    expect(first).toEqual({
      ...off,
      mode: "demo",
      revision: NOW,
      updatedTs: NOW,
    })
    // The clock went back a little, the count does not.
    await changeBotControl(store, owner, NOW - 5, () => ({ enabled: true }))
    expect((await readBotControl(store, owner)).control).toEqual({
      ...first,
      enabled: true,
      revision: NOW + 1,
      updatedTs: NOW - 5,
    })
  })

  it("is repaired by the next change, which starts from off again", async () => {
    await store.write(FILE, JSON.stringify(armed).slice(0, -1))
    await changeBotControl(store, owner, NOW, ({ enabled }) => ({
      enabled,
      flattenOnStop: true,
    }))
    expect(await readBotControl(store, owner)).toEqual({
      control: { ...off, flattenOnStop: true, revision: NOW, updatedTs: NOW },
      problem: null,
      lost,
    })
  })

  it("keeps what somebody else changed in the meantime", async () => {
    await store.write(FILE, JSON.stringify(armed))
    let stopped = false
    // The owner presses stop while the bot is about to write.
    await changeBotControl(store, owner, NOW, ({ enabled }) => {
      if (!stopped) {
        stopped = true
        void store.write(FILE, JSON.stringify({ ...armed, enabled: false }))
      }
      return { enabled, armedUntil: 0 }
    })
    const { control } = await readBotControl(store, owner)
    expect([control.enabled, control.armedUntil]).toEqual([false, 0])
  })

  it("is checked on the very document that a change replaces, and left alone when the check says no", async () => {
    const store = memoryStore()
    const owner: BotOwner = { userId: "owner", role: "owner" }
    await armBot(store, owner, NOW, 60_000)
    const { revision } = (await readBotControl(store, owner)).control
    const onlyAt = (current: BotControl): void => {
      if (current.revision !== revision) throw new Error("changed")
    }
    // Somebody else is first, in the same millisecond, so both would count the same revision.
    let isFirst = true
    const raced: DocumentStore = {
      ...store,
      async compareAndSwap(name, body, expected) {
        if (isFirst) {
          isFirst = false
          await changeBotControl(store, owner, NOW, () => ({
            flattenOnStop: true,
          }))
        }
        return store.compareAndSwap(name, body, expected)
      },
    }
    await expect(
      setBotLimits(raced, owner, NOW, PAPER_LIMITS, onlyAt)
    ).rejects.toThrow("changed")
    const after = (await readBotControl(store, owner)).control
    expect(after).toMatchObject({ flattenOnStop: true })
    for (const change of [
      armBot(store, owner, NOW, 60_000, true, onlyAt),
      clearBotOrder(store, owner, NOW, "one", onlyAt),
      setBotMoney(
        store,
        owner,
        NOW,
        DEFAULT_MONEY,
        DEFAULT_LIMITS,
        true,
        onlyAt
      ),
      assignRule(store, owner, NOW, RULE, onlyAt),
      startOver(store, owner, NOW, planFor(RULE), onlyAt),
    ])
      await expect(change).rejects.toThrow("changed")
    expect((await readBotControl(store, owner)).control).toEqual(after)
  })

  it("is left alone when there is nothing to change", async () => {
    await store.write(FILE, JSON.stringify(armed))
    const before = await store.read(FILE)
    await changeBotControl(store, owner, NOW, () => null)
    expect(await store.read(FILE)).toEqual(before)
  })

  it("does not accept a change that could not be read back", async () => {
    await expect(
      changeBotControl(store, owner, NOW, () => ({ armedUntil: Infinity }))
    ).rejects.toThrow("refused")
    // JSON would turn it into null, and that means "no limit".
    for (const maxDailyLoss of [NaN, Infinity])
      await expect(
        setBotLimits(store, owner, NOW, { ...DEFAULT_LIMITS, maxDailyLoss })
      ).rejects.toThrow("refused")
    expect(await store.read(FILE)).toBe(null)
  })
})

describe("the bot's status", () => {
  const status: BotStatus = {
    runId: "run-1",
    heartbeatTs: NOW,
    revision: 7,
    mode: "paper",
    state: "running",
    stopReason: null,
    note: "Waiting for a better price.",
    limits: DEFAULT_LIMITS,
    cash: 100_000_000,
    atRisk: 5_600_000,
    pnlToday: -1,
    pnlTotal: 2,
    feesTotal: 3,
    drawdown: 4,
    armedUntil: NOW + 3_600_000,
    rule: { checksum: ruleChecksum(RULE), counted: true },
    shift: {
      holder: "shift-1",
      startedTs: NOW - 60_000,
      endsTs: null,
      leaseUntil: NOW + 30_000,
    },
    signals: { seq: 0, hash: SIGNAL_GENESIS },
    problem: null,
    openOrders: [order(), order({ clientId: "b", avgPrice: 5_600.5 })],
    positions: [
      { ticker: "TEST-A", qty: -300, cost: 1_200_000, realized: -5, fees: 0 },
    ],
  }

  it("is read back as it was written, by its owner only", async () => {
    await writeBotStatus(store, owner, status)
    expect(await readBotStatus(store, owner)).toEqual(status)
    expect(await readBotStatus(store, other)).toBe(null)
  })

  it("can say that the run fell too far from its best point", async () => {
    const stopped: BotStatus = {
      ...status,
      state: "halted",
      stopReason: "drawdown",
    }
    await writeBotStatus(store, owner, stopped)
    expect(await readBotStatus(store, owner)).toEqual(stopped)
  })

  it("keeps what each strategy of a run made, and does without the list when it is damaged", async () => {
    const legs: LegStatus[] = [
      {
        id: "btc",
        strategy: "b1-0f3a9c2d41b7e85c6a1d9e04b3f7",
        markets: [{ series: "TEST15", share: 0.5, grows: true }],
        pnl: -1_250_000,
        fees: 40_000,
        edge: null,
      },
      {
        id: "eth",
        strategy: "b1-1f3a9c2d41b7e85c6a1d9e04b3f7",
        markets: [{ series: "THIRD15", share: 1 }],
        pnl: 3_000_000,
        fees: 70_000,
        edge: {
          share: 0.5,
          measured: 0.42,
          orders: 12,
          contracts: 30,
          expected: 900_000,
          made: 380_000,
          follows: true,
          sentence: "About half of the edge arrived.",
        },
      },
    ]
    const newest = { ...status, sets: true, grows: true, legs }
    await writeBotStatus(store, owner, newest)
    expect(await readBotStatus(store, owner)).toEqual(newest)
    const [first, second] = legs
    for (const broken of [
      "btc",
      [{ ...first, id: "Not a name" }, second],
      [{ ...first, pnl: 1.5 }, second],
      [{ ...first, markets: [{ series: "TEST15" }] }, second],
      [
        { ...first, markets: [{ series: "TEST15", share: 1, grows: false }] },
        second,
      ],
      [first, { ...second, edge: { share: 2 } }],
      [first, {}],
    ]) {
      const saved = { ...status, sets: "yes", legs: broken }
      await store.write("bot/owner/status.json", JSON.stringify(saved))
      // The rest of the status is still good, and a page reads it.
      expect(await readBotStatus(store, owner)).toEqual(status)
    }
  })

  it("loads with fields that a later version adds, because the web app can be older than the bot", async () => {
    const later = { later: { sent: 1 } }
    const { shift, openOrders, positions } = status
    const saved = {
      ...status,
      ...later,
      shift: { ...shift, ...later },
      openOrders: openOrders.map((one) => ({ ...one, ...later })),
      positions: positions.map((one) => ({ ...one, ...later })),
    }
    await store.write("bot/owner/status.json", JSON.stringify(saved))
    expect(await readBotStatus(store, owner)).toMatchObject(status)
  })

  it("is nothing when it is damaged", async () => {
    for (const broken of [
      "{",
      JSON.stringify({ ...status, openOrders: [{}] }),
      JSON.stringify({ ...status, state: "flying" }),
    ]) {
      await store.write("bot/owner/status.json", broken)
      expect(await readBotStatus(store, owner)).toBe(null)
    }
  })

  it("keeps what the ended paper runs have shown, and does without one that is damaged", async () => {
    const run: EndedPaperRun = {
      openedTs: NOW - 3_600_000,
      endedTs: NOW,
      totals: {
        orders: 3,
        qty: 30_000,
        days: 1,
        pnl: 1_250_000,
        perContract: 4_167,
        margin: null,
      },
      fall: 0,
      verdicts: [],
    }
    for (const endedPaperRuns of [[], [run]]) {
      await writeBotStatus(store, owner, { ...status, endedPaperRuns })
      expect(await readBotStatus(store, owner)).toEqual({
        ...status,
        endedPaperRuns,
      })
    }
    const damaged = { ...status, endedPaperRuns: [{ ...run, totals: 3 }, run] }
    await store.write("bot/owner/status.json", JSON.stringify(damaged))
    expect(await readBotStatus(store, owner)).toEqual({
      ...status,
      endedPaperRuns: [run],
    })
    const none = { ...status, endedPaperRuns: "none" }
    await store.write("bot/owner/status.json", JSON.stringify(none))
    expect(await readBotStatus(store, owner)).toEqual(status)
  })

  it("keeps what the bot's own orders hold, and does without it when it is damaged", async () => {
    const own = {
      ...{ ticker: "KXBTC15M-26DEC281430-30", qty: 1, cost: 5_000 },
      ...{ realized: 0, fees: 0 },
    }
    await writeBotStatus(store, owner, { ...status, ownPositions: [own] })
    expect(await readBotStatus(store, owner)).toEqual({
      ...status,
      ownPositions: [own],
    })
    await store.write(
      "bot/owner/status.json",
      JSON.stringify({ ...status, ownPositions: [{ ...own, qty: "1" }] })
    )
    expect(await readBotStatus(store, owner)).toEqual(status)
  })

  it("keeps the bot's newest turns, and does without them when one is damaged", async () => {
    const turn: BotTurn = {
      ...emptyTurn(
        { ...market(), ticker: "KXBTC15M-26DEC281430-30" },
        NOW,
        NOW + 200,
        "missed"
      ),
      sides: [
        { side: "yes", odds: 0.6, price: 5_400, edge: 426.1, meets: true },
      ],
      refused: null,
    }
    await writeBotStatus(store, owner, { ...status, turns: [turn] })
    expect(await readBotStatus(store, owner)).toEqual({
      ...status,
      turns: [turn],
    })
    // Of a rule with a highest edge.
    const small = [{ ...turn, needed: 50, neededBelow: 100 }]
    await writeBotStatus(store, owner, { ...status, turns: small })
    expect((await readBotStatus(store, owner))?.turns).toEqual(small)
    for (const turns of [[{ ...turn, side: "up" }], [turn, {}], "none"]) {
      await store.write(
        "bot/owner/status.json",
        JSON.stringify({ ...status, turns })
      )
      expect(await readBotStatus(store, owner)).toEqual(status)
    }
  })

  it("keeps how late the numbers of the turns were, and does without a measure that is damaged", async () => {
    const speed: SpeedReport = {
      sinceTs: NOW,
      day: { index: { count: 3, middleMs: 400, slowMs: 2_100 } },
    }
    const turn: BotTurn = {
      ...emptyTurn(market(), NOW, NOW + 200, "missed"),
      refused: null,
      indexDelayMs: -120,
      minuteAgeMs: 59_000,
    }
    await writeBotStatus(store, owner, { ...status, turns: [turn], speed })
    expect(await readBotStatus(store, owner)).toEqual({
      ...status,
      turns: [turn],
      speed,
    })
    await store.write(
      "bot/owner/status.json",
      JSON.stringify({ ...status, speed: "fast" })
    )
    expect(await readBotStatus(store, owner)).toEqual(status)
  })

  it("keeps how far the computer's clock is off, and does without it when it is no whole number", async () => {
    const store = memoryStore()
    await writeBotStatus(store, owner, { ...status, clockGapMs: -600_000 })
    expect(await readBotStatus(store, owner)).toEqual({
      ...status,
      clockGapMs: -600_000,
    })
    for (const clockGapMs of ["2 s", 0.5, null]) {
      await writeBotStatus(store, owner, { ...status, clockGapMs } as never)
      expect(await readBotStatus(store, owner)).toEqual(status)
    }
  })

  it("keeps how fast the bot followed the market, and does without it when it is damaged", async () => {
    const store = memoryStore()
    const engineSpeed = {
      ...{ sinceTs: 1_000, forMs: 60_003, events: 5_000, looks: 900 },
      ...{ joined: 4_100, capped: 2, threadBusy: 0.12, cpu: 1.3, memory: 9 },
      eventToDecision: { count: 900, middleMs: 1.25, slowMs: 20.5 },
      decisionToOrder: null,
    }
    await writeBotStatus(store, owner, { ...status, engineSpeed })
    expect(await readBotStatus(store, owner)).toEqual({
      ...status,
      engineSpeed,
    })
    for (const wrong of [
      { looks: -1 },
      { cpu: null },
      { eventToDecision: 3 },
    ]) {
      const damaged = { ...engineSpeed, ...wrong }
      await writeBotStatus(store, owner, {
        ...{ ...status, engineSpeed: damaged },
      } as never)
      expect(await readBotStatus(store, owner)).toEqual(status)
    }
  })

  it("keeps when memory ran out for the process that learns, and does without it when it is no time", async () => {
    const store = memoryStore()
    const learnerOutOfMemoryTs = Date.UTC(2026, 11, 30)
    await writeBotStatus(store, owner, { ...status, learnerOutOfMemoryTs })
    expect(await readBotStatus(store, owner)).toEqual({
      ...status,
      learnerOutOfMemoryTs,
    })
    for (const damaged of ["today", null]) {
      const saved = { ...status, learnerOutOfMemoryTs: damaged }
      await writeBotStatus(store, owner, saved as never)
      expect(await readBotStatus(store, owner)).toEqual(status)
    }
  })

  it("keeps whether Kalshi's messages come in time, and does without it when it is damaged", async () => {
    const store = memoryStore()
    const spell = {
      sinceTs: Date.UTC(2026, 11, 31),
      lastTs: Date.UTC(2026, 11, 31, 0, 17),
      lateMs: 700_000,
      worstMs: 35_000,
      busy: 99,
      processor: 48,
    }
    for (const lateMessages of [
      { longestPauseMs: 12, spell: null },
      { longestPauseMs: 9_000, spell },
      { longestPauseMs: 9_000, spell, thread: "paper-2" },
    ]) {
      await writeBotStatus(store, owner, { ...status, lateMessages })
      expect(await readBotStatus(store, owner)).toEqual({
        ...status,
        lateMessages,
      })
    }
    for (const broken of [
      9_000,
      null,
      { longestPauseMs: 9_000 },
      { longestPauseMs: 9_000, spell: { ...spell, busy: "all" } },
      { longestPauseMs: 9_000, spell, thread: 2 },
    ]) {
      const saved = { ...status, lateMessages: broken }
      await store.write("bot/owner/status.json", JSON.stringify(saved))
      expect(await readBotStatus(store, owner)).toEqual(status)
    }
  })

  it("keeps how Kalshi answers the pings, and does without it when it is damaged", async () => {
    const store = memoryStore()
    const pings = {
      sinceTs: Date.UTC(2026, 11, 30),
      opened: 2,
      sent: 3_600,
      answered: 3_599,
      slowestMs: 212,
    }
    await writeBotStatus(store, owner, { ...status, pings })
    expect(await readBotStatus(store, owner)).toEqual({ ...status, pings })
    for (const broken of [3_600, null, { ...pings, answered: "all" }]) {
      const saved = { ...status, pings: broken }
      await store.write("bot/owner/status.json", JSON.stringify(saved))
      expect(await readBotStatus(store, owner)).toEqual(status)
    }
  })

  it("keeps the night behind the odds of each series, and does without them when they are damaged", async () => {
    const store = memoryStore()
    const nights = { KXBTC15M: Date.UTC(2026, 11, 30), KXETH15M: null }
    await writeBotStatus(store, owner, { ...status, nights })
    expect(await readBotStatus(store, owner)).toEqual({ ...status, nights })
    for (const broken of [[], "last night", { KXBTC15M: "today" }, null]) {
      const saved = { ...status, nights: broken }
      await store.write("bot/owner/status.json", JSON.stringify(saved))
      expect(await readBotStatus(store, owner)).toEqual(status)
    }
  })

  it("keeps what Kalshi says about the official indexes, and does without it when it is no text", async () => {
    const store = memoryStore()
    for (const indexes of [
      "Kalshi sends the official index of: Bitcoin.",
      null,
    ]) {
      await writeBotStatus(store, owner, { ...status, indexes })
      expect(await readBotStatus(store, owner)).toEqual({ ...status, indexes })
    }
    const broken = { ...status, indexes: ["BRTI"] } as never
    await writeBotStatus(store, owner, broken)
    expect(await readBotStatus(store, owner)).toEqual(status)
  })

  it("keeps that a run goes on with its old sizes, and does without a word that is no yes", async () => {
    const store = memoryStore()
    await writeBotStatus(store, owner, { ...status, oldSizes: true })
    expect(await readBotStatus(store, owner)).toEqual({
      ...status,
      oldSizes: true,
    })
    await writeBotStatus(store, owner, { ...status, oldSizes: "yes" } as never)
    expect(await readBotStatus(store, owner)).toEqual(status)
  })

  it("keeps what the account is worth and the reading of the edge, and does without one that is damaged", async () => {
    const edge = {
      share: 0.82,
      measured: 0.82,
      orders: 410.5,
      contracts: 2_600.25,
      expected: 12_400_000,
      made: 9_100_000,
      follows: true,
      sentence:
        "The trades and the rule's own estimate together come to 82% of the edge the rule expected, so stakes are at 82%.",
    }
    const details = { shares: true, worth: 105_600_000, edge }
    await writeBotStatus(store, owner, { ...status, ...details })
    expect(await readBotStatus(store, owner)).toEqual({ ...status, ...details })
    // Null says that the size in the rule counts.
    await writeBotStatus(store, owner, { ...status, edge: null })
    expect(await readBotStatus(store, owner)).toEqual({ ...status, edge: null })
    const FILE = "bot/owner/status.json"
    for (const broken of [
      { ...edge, share: 1.2 },
      { ...edge, sentence: 7 },
      { ...edge, made: 0.5 },
      "82%",
    ]) {
      await store.write(
        FILE,
        JSON.stringify({ ...status, worth: "a lot", edge: broken })
      )
      expect(await readBotStatus(store, owner)).toEqual(status)
    }
  })

  it("keeps the accounts at Kalshi, and does without them when they are damaged", async () => {
    const accounts = {
      used: 0,
      usable: [
        { subaccount: 0, cash: 500_000_000, cashElsewhere: 0 },
        { subaccount: 3, cash: 0, cashElsewhere: 100_000_000 },
      ],
      isBound: false,
    }
    for (const said of [accounts, { ...accounts, usable: null }]) {
      await writeBotStatus(store, owner, { ...status, accounts: said })
      expect(await readBotStatus(store, owner)).toEqual({
        ...status,
        accounts: said,
      })
    }
    for (const broken of [
      { ...accounts, used: 64 },
      { ...accounts, usable: [{ subaccount: 3, cash: 0 }] },
      { ...accounts, isBound: "no" },
      null,
    ]) {
      const saved = { ...status, accounts: broken }
      await store.write("bot/owner/status.json", JSON.stringify(saved))
      expect(await readBotStatus(store, owner)).toEqual(status)
    }
  })

  it("is not saved when it holds a number that is none", async () => {
    await expect(
      writeBotStatus(store, owner, { ...status, cash: NaN })
    ).rejects.toThrow("refused")
  })
})

describe("the commands", () => {
  const read = async (): Promise<BotControl> =>
    (await readBotControl(store, owner)).control

  it("arm the bot for a set time, from now", async () => {
    await armBot(store, owner, NOW, 3_600_000)
    expect(await read()).toMatchObject({
      enabled: true,
      armedTs: NOW,
      armedUntil: NOW + 3_600_000,
      // What to trade was not said: the rule on duty trades, on paper, in a run that does not count.
      plan: defaultPlan(),
      mode: "paper",
    })
    expect(defaultPlan()).toMatchObject({ counted: false, checksum: null })
    // Armed again later, the permission is a new one.
    await armBot(store, owner, NOW + 60_000, 3_600_000)
    expect(await read()).toMatchObject({
      armedTs: NOW + 60_000,
      armedUntil: NOW + 3_660_000,
    })
  })

  it("arm the bot until its owner stops it", async () => {
    await armBot(store, owner, NOW, null)
    expect(await read()).toMatchObject({ armedTs: NOW, armedUntil: null })
    await stopBot(store, owner, NOW + 1)
    expect((await read()).enabled).toBe(false)
  })

  it("arm the bot with the rule that was chosen, and never with another", async () => {
    for (const rule of [RULE, LEARNED_ODDS]) {
      await assignRule(store, owner, NOW, rule)
      await armBot(store, owner, NOW + 1, 3_600_000)
      expect((await read()).plan).toEqual(planFor(rule))
    }
  })

  it("put another rule on duty and leave everything else as it is", async () => {
    await armBot(store, owner, NOW, null)
    const before = await read()
    await assignRule(store, owner, NOW + 1, RULE)
    expect(await read()).toEqual({
      ...before,
      plan: planFor(RULE),
      revision: before.revision + 1,
      updatedTs: NOW + 1,
    })
  })

  it("put several strategies on duty and leave everything else as it is", async () => {
    await armBot(store, owner, NOW, 3_600_000)
    const before = await read()
    await assignSet(store, owner, NOW + 1, LEGS)
    expect(await read()).toEqual({
      ...before,
      revision: before.revision + 1,
      updatedTs: NOW + 1,
      plan: { kind: "set", legs: LEGS },
    })
    // And back to one rule.
    await assignRule(store, owner, NOW + 2, RULE)
    expect((await read()).plan).toEqual(planFor(RULE))
  })

  it("end the paper run when several strategies are assigned, in a new account", async () => {
    await startPaperRun(store, owner, NOW, true)
    expect(paperRunStart(await read())).not.toBe(null)
    await assignSet(store, owner, NOW + 5, LEGS)
    const control = await read()
    expect(paperRunStart(control)).toBe(null)
    expect(control).toMatchObject({
      enabled: true,
      plan: { kind: "set", legs: LEGS },
      limits: PAPER_LIMITS,
      money: { ...DEFAULT_MONEY, openedTs: NOW + 5 },
    })
  })

  it("stop the bot, and leave it stopped when sent twice", async () => {
    await armBot(store, owner, NOW, 3_600_000)
    await stopBot(store, owner, NOW + 1)
    expect((await read()).enabled).toBe(false)
    const before = await store.read("bot/owner/control.json")
    await stopBot(store, owner, NOW + 2)
    expect(await store.read("bot/owner/control.json")).toEqual(before)
  })

  it("stop the bot and say in the same change whether it sells", async () => {
    await armBot(store, owner, NOW, 3_600_000)
    await stopBot(store, owner, NOW + 1, true)
    expect(await read()).toMatchObject({
      enabled: false,
      flattenOnStop: true,
      revision: NOW + 1,
    })
    // Without a word about it, the choice stands. A bot that is off can still be told otherwise.
    await stopBot(store, owner, NOW + 2)
    expect((await read()).flattenOnStop).toBe(true)
    await stopBot(store, owner, NOW + 3, false)
    expect(await read()).toMatchObject({ enabled: false, flattenOnStop: false })
  })

  it("go back to holding with the next arm", async () => {
    await armBot(store, owner, NOW, 3_600_000)
    await stopBot(store, owner, NOW + 1, true)
    await armBot(store, owner, NOW + 2, 3_600_000)
    expect(await read()).toMatchObject({ enabled: true, flattenOnStop: false })
    // Anywhere else nobody chose it at a stop, so an arm leaves it alone.
    await changeBotControl(store, owner, NOW + 3, () => ({
      mode: "demo",
      flattenOnStop: true,
    }))
    await armBot(store, owner, NOW + 4, 3_600_000)
    expect((await read()).flattenOnStop).toBe(true)
  })

  it.each(["demo", "live"] as const)(
    "stop a bot on %s without changing whether it sells",
    async (mode) => {
      for (const flattenOnStop of [false, true]) {
        await changeBotControl(store, owner, NOW, () => ({
          enabled: true,
          mode,
          flattenOnStop,
        }))
        await stopBot(store, owner, NOW + 1, !flattenOnStop)
        expect(await read()).toMatchObject({ enabled: false, flattenOnStop })
      }
    }
  )

  it("set the limits and leave the rest alone", async () => {
    await armBot(store, owner, NOW, 3_600_000)
    const limits = { ...DEFAULT_LIMITS, maxOrderContracts: 2 }
    await setBotLimits(store, owner, NOW + 1, limits)
    expect(await read()).toMatchObject({ enabled: true, armedTs: NOW, limits })
    await expect(
      setBotLimits(store, owner, NOW + 2, { ...limits, maxDailyLoss: -1 })
    ).rejects.toThrow("refused")
    expect((await read()).limits).toEqual(limits)
  })

  const { openedTs: _, ...USUAL } = DEFAULT_MONEY

  it("give paper its money and its limits at the first arm, and never again", async () => {
    await armBot(store, owner, NOW, 3_600_000)
    expect(await read()).toMatchObject({
      money: DEFAULT_MONEY,
      limits: PAPER_LIMITS,
    })
    await setBotLimits(store, owner, NOW + 1, DEFAULT_LIMITS)
    await armBot(store, owner, NOW + 2, 3_600_000)
    expect((await read()).limits).toEqual(DEFAULT_LIMITS)
  })

  it("keep the orders a minute and the waiting orders that a paper bot was started with", async () => {
    // A first start once wrote these two. The bot goes on with them until its owner changes them.
    const before = {
      ...PAPER_LIMITS,
      maxOrdersPerMinute: 60,
      maxOpenOrders: 20,
    }
    await armBot(store, owner, NOW, 3_600_000)
    await setBotLimits(store, owner, NOW + 1, before)
    await stopBot(store, owner, NOW + 2)
    await assignRule(store, owner, NOW + 3, RULE)
    await armBot(store, owner, NOW + 4, 3_600_000)
    expect(await read()).toMatchObject({ enabled: true, limits: before })
  })

  it("keep limits that the owner chose before there were money settings", async () => {
    const limits = { ...DEFAULT_LIMITS, maxMarketLoss: 15_000_000 }
    await setBotLimits(store, owner, NOW, limits)
    await armBot(store, owner, NOW + 1, 3_600_000)
    expect(await read()).toMatchObject({ money: DEFAULT_MONEY, limits })
  })

  it("write no money settings for a bot that cannot read them", async () => {
    await armBot(store, owner, NOW, 3_600_000, false)
    expect(await read()).toMatchObject({ money: null, limits: DEFAULT_LIMITS })
  })

  /** The names in the stored document. An older bot refuses one that it does not know, even when it says null. */
  const savedKeys = async () => {
    const saved = await store.read("bot/owner/control.json")
    return Object.keys(
      JSON.parse(new TextDecoder().decode(saved?.body)) as object
    )
  }

  it("never name the money settings to a bot from before there were any", async () => {
    const commands: (() => Promise<unknown>)[] = [
      () => armBot(store, owner, NOW, 3_600_000, false),
      () => setBotLimits(store, owner, NOW + 1, PAPER_LIMITS),
      () => clearBotOrder(store, owner, NOW + 2, "run-1-A-1"),
      () =>
        setBotPlan(store, owner, NOW + 3, {
          mode: "paper",
          plan: defaultPlan(),
          flattenOnStop: true,
        }),
      () => stopBot(store, owner, NOW + 4),
    ]
    for (const command of commands) {
      await command()
      expect(await savedKeys()).toContain("limits")
      expect(await savedKeys()).not.toContain("money")
    }
    expect((await read()).revision).toBe(NOW + 4)
  })

  it("take the money settings out again when an older bot is armed", async () => {
    await armBot(store, owner, NOW, 3_600_000)
    expect(await savedKeys()).toContain("money")
    await armBot(store, owner, NOW + 1, 3_600_000, false)
    expect(await savedKeys()).not.toContain("money")
    expect(await read()).toMatchObject({ money: null, armedTs: NOW + 1 })
  })

  it("write no money settings where the size in the rule counts", async () => {
    await setBotPlan(store, owner, NOW, {
      mode: "demo",
      plan: defaultPlan(),
      flattenOnStop: false,
    })
    await armBot(store, owner, NOW + 1, 3_600_000)
    expect(await read()).toMatchObject({ money: null, limits: DEFAULT_LIMITS })
  })

  it("set the size of the trades while the bot goes on trading", async () => {
    await armBot(store, owner, NOW, 3_600_000)
    const settings = {
      ...USUAL,
      sizing: { kind: "percent" as const, percent: 5 },
      minTrade: 25_000_000,
      maxTrade: null,
    }
    await setBotMoney(store, owner, NOW + 1, settings, DEFAULT_LIMITS, false)
    expect(await read()).toMatchObject({
      armedUntil: NOW + 3_600_000,
      money: { ...settings, openedTs: 0 },
      limits: DEFAULT_LIMITS,
      plan: defaultPlan(),
    })
  })

  it("open a new paper account for other money or when asked, and leave the bot on", async () => {
    await armBot(store, owner, NOW, 3_600_000)
    const richer = { ...USUAL, bankroll: 5_000_000_000 }
    await setBotMoney(store, owner, NOW + 1, richer, PAPER_LIMITS, false)
    expect(await read()).toMatchObject({
      armedUntil: NOW + 3_600_000,
      money: { ...richer, openedTs: NOW + 1 },
    })
    await armBot(store, owner, NOW + 2, 3_600_000)
    await setBotMoney(store, owner, NOW + 3, richer, PAPER_LIMITS, false)
    expect(await read()).toMatchObject({
      armedUntil: NOW + 3_600_002,
      money: { openedTs: NOW + 1 },
    })
    await setBotMoney(store, owner, NOW + 4, richer, PAPER_LIMITS, true)
    expect(await read()).toMatchObject({
      armedUntil: NOW + 3_600_002,
      money: { openedTs: NOW + 4 },
    })
  })

  it("start the paper run with a new account, and go on with it as it is", async () => {
    await armBot(store, owner, NOW, 3_600_000)
    await startPaperRun(store, owner, NOW + 1, true)
    const begun = await read()
    expect(begun).toMatchObject({
      enabled: true,
      armedTs: NOW + 1,
      armedUntil: null,
      mode: "paper",
      plan: PAPER_RUN_PLAN,
      limits: PAPER_RUN_LIMITS,
      money: { bankroll: 10_000_000_000, openedTs: NOW + 1 },
    })
    await stopBot(store, owner, NOW + 2, true)
    // A bot that knows no permission without an end gets one that ends.
    await startPaperRun(store, owner, NOW + 3, false, 3_600_000)
    expect(await read()).toEqual({
      ...begun,
      armedTs: NOW + 3,
      armedUntil: NOW + 3_600_003,
      revision: NOW + 3,
      updatedTs: NOW + 3,
    })
    expect(paperRunStart(await read())).toBe(NOW + 1)
    await startPaperRun(store, owner, NOW + 4, true)
    expect(paperRunStart(await read())).toBe(NOW + 4)
  })

  it.each<[string, BotPlan]>([
    ["one rule", planFor(RULE)],
    [
      "several strategies",
      {
        kind: "set",
        legs: [
          { id: "btc", rule: RULE, markets: [{ series: "TEST", share: 1 }] },
          { id: "eth", rule: RULE, markets: [{ series: "ELSE", share: 0.25 }] },
        ],
      },
    ],
  ])(
    "start over on %s as one change, whatever the commands were before",
    async (_name, plan) => {
      const before: [string, () => Promise<unknown>][] = [
        ["nothing", () => Promise.resolve()],
        ["a bot that is on", () => armBot(store, owner, NOW, 3_600_000)],
        ["the paper run", () => startPaperRun(store, owner, NOW + 1, true)],
        ["a stop that sells", () => stopBot(store, owner, NOW + 2, true)],
        ["damage", () => store.write("bot/owner/control.json", "{")],
      ]
      let ts = NOW + 10
      for (const [name, leave] of before) {
        await leave()
        let changes = 0
        const counting: DocumentStore = {
          ...store,
          compareAndSwap: (...change) => {
            changes += 1
            return store.compareAndSwap(...change)
          },
        }
        await startOver(counting, owner, ++ts, plan)
        expect([name, changes]).toEqual([name, 1])
        expect(await readBotControl(store, owner), name).toMatchObject({
          problem: null,
          control: {
            enabled: true,
            armedTs: ts,
            armedUntil: null,
            flattenOnStop: false,
            mode: "paper",
            plan,
            limits: PAPER_LIMITS,
            money: { ...DEFAULT_MONEY, openedTs: ts },
          },
        })
      }
    }
  )

  it("begin the paper run where there is none to go on with", async () => {
    await startPaperRun(store, owner, NOW, false)
    expect(paperRunStart(await read())).toBe(NOW)
  })

  it("leave the limits and the money of a paper run alone, and say so", async () => {
    const settings = { ...DEFAULT_MONEY, bankroll: 5_000_000_000 }
    const setAll = async (now: number) => [
      await setBotLimits(store, owner, now, DEFAULT_LIMITS),
      await setBotMoney(store, owner, now, settings, DEFAULT_LIMITS, true),
    ]
    expect(await setAll(NOW)).toEqual([true, true])
    await startPaperRun(store, owner, NOW + 1, true)
    const before = await read()
    expect(await setAll(NOW + 2)).toEqual([false, false])
    expect(await read()).toEqual(before)
  })

  it("begin a new paper run in place of one with the lines of before", async () => {
    await startPaperRun(store, owner, NOW, true)
    const old = { ...PAPER_RUN_LIMITS, maxDrawdown: 3_609_000_000 }
    await changeBotControl(store, owner, NOW + 1, () => ({ limits: old }))
    await startPaperRun(store, owner, NOW + 2, false)
    expect(paperRunStart(await read())).toBe(NOW + 2)
    expect((await read()).limits).toEqual(PAPER_RUN_LIMITS)
  })

  it("end the paper run with a start of its own, in a new account", async () => {
    await startPaperRun(store, owner, NOW, true)
    await armBot(store, owner, NOW + 1, null)
    const ended = await read()
    expect(paperRunStart(ended)).toBe(null)
    expect(ended).toMatchObject({
      enabled: true,
      armedTs: NOW + 1,
      armedUntil: null,
      mode: "paper",
      plan: defaultPlan(),
      limits: PAPER_LIMITS,
      money: { ...DEFAULT_MONEY, openedTs: NOW + 1 },
    })
    // The next start leaves that account alone.
    await armBot(store, owner, NOW + 2, null)
    expect((await read()).money).toEqual(ended.money)
  })

  it("end the paper run when another strategy is assigned, in a new account", async () => {
    await startPaperRun(store, owner, NOW, true)
    await assignRule(store, owner, NOW + 1, RULE)
    const ended = await read()
    expect(paperRunStart(ended)).toBe(null)
    expect(ended).toMatchObject({
      // The bot goes on, now with the new strategy.
      enabled: true,
      armedTs: NOW,
      mode: "paper",
      plan: planFor(RULE),
      limits: PAPER_LIMITS,
      money: { ...DEFAULT_MONEY, openedTs: NOW + 1 },
    })
    // The next one finds no such run, and leaves the account alone.
    await assignRule(store, owner, NOW + 2, LEARNED_ODDS)
    expect(await read()).toMatchObject({
      plan: planFor(LEARNED_ODDS),
      money: ended.money,
    })
  })

  it("read a document from before there were money settings, and refuse broken ones", async () => {
    const FILE = "bot/owner/control.json"
    await armBot(store, owner, NOW, 3_600_000)
    const { money, ...old } = await read()
    await store.write(FILE, JSON.stringify(old))
    expect(await readBotControl(store, owner)).toEqual({
      control: { ...old, money: null },
      problem: null,
    })
    for (const broken of [
      { ...money, minTrade: -1 },
      { ...money, sizing: { kind: "kelly" } },
      { ...money, sizing: { kind: "all of it" } },
      { ...money, more: 1 },
    ]) {
      await store.write(FILE, JSON.stringify({ ...old, money: broken }))
      expect((await readBotControl(store, owner)).problem).toBe("damaged")
    }
  })

  it("read amounts that are shares of the account and the edge setting, and refuse broken ones", async () => {
    const FILE = "bot/owner/control.json"
    await armBot(store, owner, NOW, 3_600_000)
    const { money, ...rest } = await read()
    const follows = {
      ...money,
      shares: { minTrade: 0.01, maxTrade: 0.25, maxDailyLoss: 0.5 },
      edge: { follows: false, priorOrders: 2_000, halfLifeDays: 60 },
    }
    await store.write(FILE, JSON.stringify({ ...rest, money: follows }))
    expect(await readBotControl(store, owner)).toEqual({
      control: { ...rest, money: follows },
      problem: null,
    })
    for (const broken of [
      { ...money, shares: { minTrade: 0 } },
      { ...money, shares: { maxTrade: 1.5 } },
      { ...money, shares: { maxDailyLoss: "half" } },
      { ...money, shares: { maxOrderContracts: 0.5 } },
      { ...money, shares: [] },
      { ...money, edge: { follows: true } },
      { ...money, edge: { follows: true, priorOrders: -1, halfLifeDays: 30 } },
      {
        ...money,
        edge: { follows: true, priorOrders: 1_000, halfLifeDays: 0 },
      },
      { ...money, edge: { follows: 1, priorOrders: 1_000, halfLifeDays: 30 } },
    ]) {
      await store.write(FILE, JSON.stringify({ ...rest, money: broken }))
      expect((await readBotControl(store, owner)).problem).toBe("damaged")
    }
  })

  it("set shares and the edge setting with the money, and keep them", async () => {
    await armBot(store, owner, NOW, null)
    const settings = {
      bankroll: DEFAULT_MONEY.bankroll,
      sizing: { kind: "kelly", fraction: 0.25 },
      minTrade: 0,
      maxTrade: null,
      shares: { maxTrade: 0.1, maxDrawdown: 0.3 },
      edge: { follows: true, priorOrders: 500, halfLifeDays: 15 },
    } as const
    await setBotMoney(store, owner, NOW + 1, settings, PAPER_LIMITS, false)
    expect((await read()).money).toEqual({
      ...settings,
      openedTs: DEFAULT_MONEY.openedTs,
    })
  })

  it("clear an order once, and change nothing else", async () => {
    await armBot(store, owner, NOW, 3_600_000)
    const before = await read()
    await clearBotOrder(store, owner, NOW + 1, "run-1-A-1")
    expect(await read()).toEqual({
      ...before,
      clearedOrders: ["run-1-A-1"],
      revision: before.revision + 1,
      updatedTs: NOW + 1,
    })
    const saved = await store.read("bot/owner/control.json")
    await clearBotOrder(store, owner, NOW + 2, "run-1-A-1")
    expect(await store.read("bot/owner/control.json")).toEqual(saved)
  })

  it("remember the newest cleared orders, and not all of them for ever", async () => {
    for (let n = 1; n <= 53; n++)
      await clearBotOrder(store, owner, NOW + n, `run-1-A-${n}`)
    const { clearedOrders } = await read()
    expect(clearedOrders).toHaveLength(50)
    expect(clearedOrders.at(0)).toBe("run-1-A-4")
    expect(clearedOrders.at(-1)).toBe("run-1-A-53")
  })

  it("set what to trade without arming", async () => {
    const plan = { ...defaultPlan(), counted: true }
    const frozen = { ...plan, checksum: ruleChecksum(plan.rule) }
    await setBotPlan(store, owner, NOW, {
      mode: "demo",
      plan: frozen,
      flattenOnStop: true,
    })
    expect(await read()).toMatchObject({
      enabled: false,
      armedUntil: 0,
      mode: "demo",
      plan: frozen,
      flattenOnStop: true,
    })
  })

  it("belong to one person", async () => {
    await armBot(store, owner, NOW, 3_600_000)
    expect((await readBotControl(store, other)).problem).toBe("missing")
  })
})

describe("the bot for real money", () => {
  const real: BotOwner = { ...owner, side: "real" }
  const read = async (one: BotOwner): Promise<BotControl> =>
    (await readBotControl(store, one)).control

  it("starts out off, with real money, half of the Kelly stake and no limit that is an amount of money", async () => {
    expect(REAL_MONEY.sizing).toEqual({ kind: "kelly", fraction: 0.5 })
    expect(REAL_LIMITS).toMatchObject({
      maxOrderContracts: null,
      maxDailyLoss: null,
    })
    expect(await readBotControl(store, real)).toMatchObject({
      control: {
        enabled: false,
        mode: "live",
        plan: null,
        limits: REAL_LIMITS,
        money: REAL_MONEY,
        armedUntil: 0,
      },
      problem: "missing",
    })
  })

  it("keeps its commands apart from those of the paper bot", async () => {
    await assignRule(store, real, NOW, LEARNED_ODDS)
    await armBot(store, real, NOW, null)
    expect((await readBotControl(store, owner)).problem).toBe("missing")
    await armBot(store, owner, NOW, 3_600_000)
    await stopBot(store, owner, NOW + 1)
    expect(await read(real)).toMatchObject({
      enabled: true,
      mode: "live",
      plan: planFor(LEARNED_ODDS),
      limits: REAL_LIMITS,
      money: REAL_MONEY,
      armedUntil: null,
    })
    expect((await read(owner)).enabled).toBe(false)
    expect((await store.list("bot/owner/real/", null)).documents).toHaveLength(
      1
    )
  })

  it("gets its money settings back at the start after one that an older bot took them out of", async () => {
    // An older bot cannot read money settings, so its start removes them, and each trade has the size in the rule.
    await armBot(store, real, NOW, null, false)
    expect(await read(real)).toMatchObject({ money: null, limits: REAL_LIMITS })
    await armBot(store, real, NOW + 1, null)
    expect(await read(real)).toMatchObject({
      money: REAL_MONEY,
      limits: REAL_LIMITS,
    })
  })

  it("keeps the limits that its owner chose when a start sets the money settings", async () => {
    const limits = { ...REAL_LIMITS, maxDailyLoss: 60_000_000 }
    await armBot(store, real, NOW, null, false)
    await setBotLimits(store, real, NOW + 1, limits)
    await armBot(store, real, NOW + 2, null)
    expect(await read(real)).toMatchObject({ money: REAL_MONEY, limits })
    // Limits that nobody chose make way for the ones that real money starts with.
    await armBot(store, real, NOW + 3, null, false)
    await setBotLimits(store, real, NOW + 4, DEFAULT_LIMITS)
    await armBot(store, real, NOW + 5, null)
    expect(await read(real)).toMatchObject({
      money: REAL_MONEY,
      limits: REAL_LIMITS,
    })
    // Settings that are there stay as they are.
    const settings = {
      bankroll: 0,
      sizing: { kind: "contracts", contracts: 10 },
      minTrade: 0,
      maxTrade: null,
    } as const
    await setBotMoney(store, real, NOW + 6, settings, limits, false)
    await armBot(store, real, NOW + 7, null)
    expect(await read(real)).toMatchObject({
      money: { ...settings, openedTs: 0 },
      limits,
    })
  })

  it("names an account at Kalshi once one was picked, and only then", async () => {
    const FILE = "bot/owner/real/control.json"
    const written = async (): Promise<object> => {
      const found = await store.read(FILE)
      return JSON.parse(new TextDecoder().decode(found?.body)) as object
    }
    await armBot(store, real, NOW, null)
    await stopBot(store, real, NOW + 1)
    // An older bot reads commands without the choice, and takes those with it for damaged.
    expect(isReadByOlderBot(await written())).toBe(true)
    const before = await read(real)
    expect(before).not.toHaveProperty("subaccount")

    await setKalshiAccount(store, real, NOW + 2, 3)
    const { revision } = await read(real)
    expect(await read(real)).toEqual({
      ...before,
      subaccount: 3,
      revision,
      updatedTs: NOW + 2,
    })
    expect(isReadByOlderBot(await written())).toBe(false)
    // Given twice, it is done already. Every other command leaves it as it is.
    await setKalshiAccount(store, real, NOW + 3, 3)
    expect((await read(real)).revision).toBe(revision)
    await armBot(store, real, NOW + 4, null)
    expect(await read(real)).toMatchObject({ enabled: true, subaccount: 3 })
    // The main account can be picked too.
    await setKalshiAccount(store, real, NOW + 5, 0)
    expect(await read(real)).toMatchObject({ enabled: true, subaccount: 0 })
    await expect(setKalshiAccount(store, real, NOW + 6, 64)).rejects.toThrow(
      "refused"
    )
  })

  it("never opens an account: that one is at Kalshi", async () => {
    await armBot(store, real, NOW, null)
    const settings = {
      bankroll: 500_000_000,
      sizing: { kind: "percent", percent: 5 },
      minTrade: 0,
      maxTrade: null,
    } as const
    await setBotMoney(store, real, NOW + 1, settings, REAL_LIMITS, true)
    expect(await read(real)).toMatchObject({
      armedUntil: null,
      money: { ...settings, bankroll: 0, openedTs: 0 },
    })
  })
})
