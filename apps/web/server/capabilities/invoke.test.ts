import { chartInput } from "@ktrader/capabilities/chart"
import {
  type CapabilityName,
  isChange,
  NAMES,
  needsYes,
} from "@ktrader/capabilities/registry"
import { defaultPlan } from "@ktrader/core"
import { readBotControl, readOwnTrades, writeBotStatus } from "@ktrader/db"
import { saveBooksCheck } from "@ktrader/db/books-check"
import { candidateSeriesOf } from "@ktrader/live/candidate-store"
import { beforeEach, describe, expect, it, vi } from "vitest"

import {
  botStatus,
  NOW,
  OWNER,
  type TestTools,
  testTools,
} from "../testing/tools"

import { approve, listCards, refuseIt } from "./approve"
import { huesOf, unitOf } from "./charts"
import { type Asker, forModel, invoke } from "./invoke"
import { changeApprovals, readApprovals } from "./store"

const REAL = { ...OWNER, side: "real" } as const
const PAPER = { ...OWNER, side: "paper" } as const

let tools: TestTools
let asker: Asker
beforeEach(async () => {
  tools = testTools()
  asker = { viewer: OWNER, tools, via: "app", conversation: "talk" }
  await writeBotStatus(tools.store, REAL, botStatus("live"))
  await writeBotStatus(tools.store, PAPER, {
    ...botStatus("paper"),
    paperRecord: null,
  })
})

async function asked(name: CapabilityName, input: object): Promise<string> {
  const answer = await invoke(name, input, asker)
  if (!answer.ok) throw new Error(answer.refusal.error)
  if (answer.value.kind !== "asked") throw new Error("It was not asked for.")
  return answer.value.approval.id
}
const isOn = async (): Promise<boolean> =>
  (await readBotControl(tools.store, REAL)).control.enabled

/** A price that the owner noted. It is a record, so it needs a yes. */
const NOTE = {
  ticker: "KXBTC15M-26DEC281430-30",
  contract: "yes",
  cents: 40,
} as const
const noted = async (): Promise<number> =>
  (await readOwnTrades(tools.store, REAL))?.length ?? 0

describe("a change to a bot", () => {
  it("happens at once, however it is asked for, and is written down", async () => {
    for (const via of ["app", "mcp", "cli", "http"] as const) {
      const start = { side: "real", minutes: null }
      expect(await invoke("bot_start", start, { ...asker, via })).toMatchObject(
        {
          ok: true,
          value: {
            kind: "done",
            value: { done: "Started the bot with real money." },
            approval: { state: "done", byAgent: true, via },
          },
        }
      )
      expect(await isOn()).toBe(true)
      const stop = await invoke("bot_stop", { side: "real" }, { ...asker, via })
      expect(stop).toMatchObject({ value: { kind: "done" } })
      expect(await isOn()).toBe(false)
    }
    const list = await readApprovals(tools.store, OWNER)
    expect(list).toHaveLength(8)
    for (const one of list)
      expect(one).toMatchObject({ state: "done", answeredBy: null })
  })

  it("does not happen when it cannot be written down", async () => {
    await tools.store.write("agent/owner/approvals.json", "not json")
    await expect(invoke("bot_start", { side: "real" }, asker)).rejects.toThrow(
      /Repair/
    )
    expect(await isOn()).toBe(false)
  })

  it("says why when it was not made", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined)
    // The list of changes can be written, and what the bot reads cannot.
    const swap = tools.store.compareAndSwap.bind(tools.store)
    vi.spyOn(tools.store, "compareAndSwap").mockImplementation((...sent) =>
      sent[0].startsWith("agent/")
        ? swap(...sent)
        : Promise.reject(new Error("no answer"))
    )
    const answer = await invoke("bot_start", { side: "real" }, asker)
    expect(answer).toMatchObject({
      ok: false,
      refusal: {
        reason: "not_done",
        error: expect.stringMatching(/\.$/) as string,
      },
    })
    expect(await isOn()).toBe(false)
    quiet.mockRestore()
  })

  it("is not open to another account", async () => {
    const viewer = { userId: "someone", role: "member" as const }
    const answer = await invoke(
      "bot_start",
      { side: "real" },
      { ...asker, viewer }
    )
    expect(answer.ok).toBe(false)
    expect(await isOn()).toBe(false)
  })
})

describe("a change that needs a yes", () => {
  it("is only written down, however it is asked for", async () => {
    for (const via of ["app", "mcp", "cli", "http"] as const)
      expect(
        await invoke("own_price_save", NOTE, { ...asker, via })
      ).toMatchObject({
        ok: true,
        value: {
          kind: "asked",
          approval: { state: "waiting", byAgent: false, via },
        },
      })
    expect(await noted()).toBe(0)
  })

  it("happens once the owner says yes, and only once", async () => {
    const id = await asked("own_price_save", NOTE)
    const [first, second] = await Promise.all([
      approve(id, "button", asker),
      approve(id, "button", asker),
    ])
    expect([first.ok, second.ok].sort()).toEqual([false, true])
    expect(first.ok ? first : second).toMatchObject({
      value: { state: "done", byAgent: false },
    })
    expect(await noted()).toBe(1)
    expect((await approve(id, "button", asker)).ok).toBe(false)
  })

  it("does not happen after a no", async () => {
    const id = await asked("own_price_save", NOTE)
    expect(await refuseIt(id, "button", asker)).toMatchObject({
      value: { state: "declined" },
    })
    expect((await approve(id, "button", asker)).ok).toBe(false)
    expect(await noted()).toBe(0)
  })

  it("does not happen when the time to answer is over", async () => {
    const id = await asked("own_price_save", NOTE)
    tools.clock.now += 10 * 60_000
    expect((await approve(id, "button", asker)).ok).toBe(false)
    expect(await noted()).toBe(0)
  })

  it("does not happen when what the owner saw is not true any more", async () => {
    const id = await asked("own_price_save", NOTE)
    // The stored card says something else than the change would do now.
    await changeApprovals(tools.store, OWNER, (list) =>
      list.map((one) => ({ ...one, summary: "Something else." }))
    )
    const answer = await approve(id, "button", asker)
    expect(answer).toMatchObject({ value: { state: "failed" } })
    expect(answer.ok && answer.value.outcome).toMatch(/has changed/)
    expect(await noted()).toBe(0)
  })

  it("cannot be approved for another account", async () => {
    const id = await asked("own_price_save", NOTE)
    const other = {
      ...asker,
      viewer: { userId: "someone", role: "member" as const },
    }
    expect((await approve(id, "button", other)).ok).toBe(false)
    expect((await invoke("own_price_save", NOTE, other)).ok).toBe(false)
  })

  it("stays under way when nobody knows what came of it, and never runs again", async () => {
    const id = await asked("job_run", { job: "news" })
    const start = vi.fn(() => Promise.reject(new Error("no answer")))
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined)
    const broken = { ...asker, tools: { ...tools, startJob: start } }
    expect(await approve(id, "button", broken)).toMatchObject({
      value: { state: "failed" },
    })
    expect((await approve(id, "button", asker)).ok).toBe(false)
    expect(start).toHaveBeenCalledTimes(1)
    quiet.mockRestore()
  })

  it("throws away nothing when the list of requests is damaged", async () => {
    await tools.store.write("agent/owner/approvals.json", "not json")
    await expect(asked("own_price_save", NOTE)).rejects.toThrow(/Repair/)
  })
})

it("says on the card what a change is about", async () => {
  await invoke("bot_start", { side: "real", minutes: null }, asker)
  const [card] = await listCards(asker)
  expect(card?.summary).toContain("real money")
  expect(card?.details.map(({ label }) => label)).toEqual(
    expect.arrayContaining(["Money", "Strategy", "Rule"])
  )
  expect(JSON.stringify(card)).not.toMatch(/undefined|NaN|null,/)
})

/** One request for each capability that changes something, that this bench can carry out or refuses in words. */
const CHANGES: Partial<Record<CapabilityName, [object, RegExp | null]>> = {
  bot_start: [{ side: "paper", minutes: 30 }, null],
  bot_stop: [{ side: "paper", sells: true }, null],
  bot_set_limits: [{ side: "paper", limits: { maxOpenOrders: 3 } }, null],
  bot_set_money: [
    { side: "paper", sizing: { kind: "contracts", contracts: 5 } },
    null,
  ],
  bot_start_paper_run: [{}, null],
  bot_start_over: [{ strategy: "saved:none" }, /no strategy/],
  bot_assign_strategy: [
    { side: "real", strategy: "saved:none" },
    /no strategy/,
  ],
  bot_assign_strategies: [
    {
      side: "real",
      strategies: [
        { strategy: "saved:none", markets: [{ series: "KXBTC15M" }] },
      ],
    },
    /no strategy/,
  ],
  bot_clear_order: [{ side: "real", clientId: "x" }, /no order that got lost/],
  bot_move: [{ commit: "b".repeat(40) }, /./],
  bot_run_delete: [{ runId: "gone" }, /No database/],
  own_price_save: [
    { ticker: "KXBTC15M-26DEC281430-30", contract: "yes", cents: 40 },
    null,
  ],
  settings_save: [{ bankrollDollars: 500 }, null],
  job_run: [{ job: "news" }, null],
  rule_commit: [{ name: "Mine", rule: defaultPlan().rule }, null],
  rule_delete: [{ ruleId: "gone" }, /no saved rule/],
  backtest_look: [{ ruleId: "gone", dataset: "gone" }, /no saved rule/],
  candidate_write: [
    {
      rule: defaultPlan().rule,
      // A series that a candidate can name. Not every kept one is: `CandidateSeries`.
      series: candidateSeriesOf("updown", NOW).open.slice(0, 1),
      claim: "It earns more than it pays.",
    },
    null,
  ],
}

describe("every capability", () => {
  it.each(NAMES.filter(isChange))(
    "%s asks or happens in plain words, or says why it cannot",
    async (name) => {
      const [input, refusal] = CHANGES[name] ?? [{}, null]
      const answer = await invoke(name, input, asker)
      if (refusal) {
        expect(answer.ok).toBe(false)
        expect(!answer.ok && answer.refusal.error).toMatch(refusal)
        return
      }
      // Saved things need a database and the paper run a newer bot. This bench has neither.
      const LACKING = /database|older version/
      const [one] = await readApprovals(tools.store, OWNER)
      if (!needsYes(name)) {
        expect(one).toMatchObject({ capability: name, answeredBy: null })
        expect(one?.outcome).toMatch(/\.$/)
        if (answer.ok) expect(answer.value.kind).toBe("done")
        else expect(answer.refusal.error).toMatch(LACKING)
        return
      }
      expect(answer, JSON.stringify(answer)).toMatchObject({
        ok: true,
        value: { kind: "asked" },
      })
      const done = await approve(one?.id ?? "", "button", asker)
      const outcome = done.ok ? done.value.outcome : ""
      expect(done).toMatchObject({
        ok: true,
        value: { state: LACKING.test(outcome ?? "") ? "failed" : "done" },
      })
      expect(outcome).toMatch(/\.$/)
    }
  )

  const INPUTS: Partial<Record<CapabilityName, object>> = {
    market_read: { ticker: "KXBTC15M-26DEC281430-30" },
    strategy_read: { strategy: "saved:none" },
    bot_status: { side: "real" },
    bot_history: { side: "paper" },
    bot_activity: { side: "paper" },
    journal_read: {},
    chart_draw: {
      title: "Bitcoin",
      minutes: 60,
      panes: [{ series: [{ data: "coin_price" }] }],
    },
    backtest_run: { dataset: "gone", rule: defaultPlan().rule },
  }
  it.each(NAMES.filter((name) => !isChange(name)))(
    "%s answers, or says why it cannot",
    async (name) => {
      const answer = await invoke(name, INPUTS[name] ?? {}, asker)
      if (!answer.ok) {
        expect(answer.refusal.reason, answer.refusal.error).not.toBe(
          "bad_input"
        )
        expect(answer.refusal.error).toMatch(/\.$/)
        return
      }
      const text = forModel(name, answer.value)
      expect(text).not.toMatch(/undefined|NaN/)
      expect(await readApprovals(tools.store, OWNER)).toEqual([])
    }
  )

  it("names the day up to which Kalshi agrees with a bot's results, and both sides of what differs", async () => {
    const day = {
      ...{ comparedTs: tools.now(), orders: 1, markets: 1, waiting: 0 },
      ...{ totals: null, differences: [], more: 0 },
    }
    await saveBooksCheck(tools.store, REAL, {
      days: [
        { ...day, day: "2026-12-26" },
        {
          ...day,
          day: "2026-12-27",
          differences: [
            {
              ...{ kind: "fee", ticker: "SOME-MARKET", orderId: "o-1" },
              ...{ booked: 10_000, kalshi: 20_000 },
            },
          ],
        },
      ],
    })
    expect(await invoke("bot_history", { side: "real" }, asker)).toMatchObject({
      value: {
        kind: "done",
        value: {
          checkedAgainstKalshi: {
            summary:
              "These books agree with the account at Kalshi up to Dec 26. Dec 27 differs.",
            agreesThrough: "2026-12-26",
            comparedThrough: "2026-12-27",
            daysThatDiffer: ["2026-12-27"],
            differences: [
              {
                ...{ day: "2026-12-27", market: "SOME-MARKET", order: "o-1" },
                ...{ what: "Fee", ktrader: "$0.01", kalshi: "$0.02" },
              },
            ],
          },
        },
      },
    })
  })

  it("reads any coin that is followed, and names them when one is not", async () => {
    const read = vi.spyOn(tools, "history")
    await invoke("coin_history", { coin: "ETH" }, asker)
    expect(read.mock.calls[0]?.[1]).toMatchObject({ name: "Ethereum" })
    for (const name of ["coin_history", "markets_list"])
      expect(await invoke(name, { coin: "ABC" }, asker)).toMatchObject({
        refusal: { error: expect.stringMatching(/BTC, ETH/) as string },
      })
    const event = vi.spyOn(tools.rest, "event")
    await invoke("markets_list", { coin: "ETH" }, asker)
    expect(event.mock.calls[0]?.[0]).toMatch(/^KXETH15M-/)
  })

  it("says what is wrong with an input", async () => {
    const answer = await invoke("bot_start", { side: "both" }, asker)
    expect(answer).toMatchObject({
      ok: false,
      refusal: { reason: "bad_input" },
    })
    expect((await invoke("nothing", {}, asker)).ok).toBe(false)
    expect((await invoke("toString", {}, asker)).ok).toBe(false)
  })
})

describe("a chart", () => {
  const draw = async (asks: object) => {
    const answer = await invoke("chart_draw", asks, asker)
    if (!answer.ok) return answer.refusal.error
    return answer.value.kind === "done" ? answer.value.value : null
  }

  it("has an average from its first bar on, from what came before", async () => {
    const chart = (await draw({
      title: "Bitcoin with its average",
      minutes: 60,
      barMinutes: 1,
      panes: [
        {
          series: [
            { data: "coin_price", style: "candles" },
            { data: "coin_average", bars: 20 },
          ],
        },
        { series: [{ data: "coin_rsi", bars: 14 }] },
      ],
    })) as {
      panes: {
        levels: object[]
        series: { points?: { ts: number; value: number | null }[] }[]
      }[]
    }
    const average = chart.panes[0]?.series[1]?.points ?? []
    expect(average.length).toBeGreaterThan(55)
    expect(average[0]?.value).not.toBeNull()
    expect(average.every(({ ts }) => ts >= NOW - 3_600_000)).toBe(true)
    expect(chart.panes[1]?.levels).toHaveLength(2)
  })

  it("refuses two scales in one pane", async () => {
    expect(
      await draw({
        title: "Mixed",
        minutes: 60,
        panes: [
          {
            series: [
              { data: "coin_price" },
              { data: "bot_profit", side: "real" },
            ],
          },
        ],
      })
    ).toMatch(/Give each its own pane/)
  })

  it("says so when there is nothing to draw", async () => {
    expect(
      await draw({
        title: "Contract",
        minutes: 60,
        panes: [{ series: [{ data: "contract_price", ticker: "KXBTC15M-X" }] }],
      })
    ).toMatch(/nothing to draw/)
  })

  it("is not repeated to the model point by point", async () => {
    const asks = chartInput.parse({
      title: "Bitcoin",
      minutes: 1_440,
      panes: [{ series: [{ data: "coin_price" }] }],
    })
    const answer = await invoke("chart_draw", asks, asker)
    if (!answer.ok) throw new Error(answer.refusal.error)
    expect(forModel("chart_draw", answer.value).length).toBeLessThan(2_000)
  })
})

describe("the colours and units of a pane", () => {
  it("never puts two coins on one scale", () => {
    const price = { data: "coin_price", style: "line" } as const
    expect(unitOf([{ ...price, coin: "BTC" }])).toBe("dollars")
    expect(
      unitOf([
        { ...price, coin: "BTC" },
        { ...price, coin: "ETH" },
      ])
    ).toBeNull()
  })

  it("gives every line its own, and Kalshi and ktrader always theirs", () => {
    expect(
      huesOf([
        { data: "contract_price", style: "candles" },
        { data: "blended_odds" },
        { data: "ktrader_odds" },
        { data: "kalshi_odds" },
      ])
    ).toEqual(["sign", "line-1", "main", "kalshi"])
    expect(huesOf([{ data: "coin_price" }, { data: "coin_bands" }])).toEqual([
      "main",
      "line-1",
    ])
  })

  it("counts odds in percent, and in cents beside a price", () => {
    const odds = { data: "ktrader_odds", ticker: "T", style: "line" } as const
    const price = {
      data: "contract_price",
      ticker: "T",
      style: "candles",
    } as const
    expect(unitOf([odds])).toBe("percent")
    expect(unitOf([price, odds])).toBe("cents")
    expect(
      unitOf([
        odds,
        { data: "coin_volatility", coin: "BTC", bars: 5, style: "line" },
      ])
    ).toBeNull()
  })
})
