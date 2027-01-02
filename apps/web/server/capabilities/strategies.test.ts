/** `strategies_list`, `strategy_read` and `strategy_catalog` as the agent, MCP, the command line and HTTP get them. */
import type { CapabilityName, InputOf } from "@ktrader/capabilities/registry"
import type { KScores } from "@ktrader/core/account"
import { SCORING } from "@ktrader/core/sim/scoring"
import { findVersion, STRATEGY_VERSIONS } from "@ktrader/core/strategy/catalog"
import { assignSet, readBotControl } from "@ktrader/db"
import { PAST_SERIES } from "@ktrader/live/bars"
import { systemClock } from "@ktrader/live/clock"
import { DATASETS } from "@ktrader/live/jobs/history"
import { runScoreStrategies } from "@ktrader/live/jobs/score-strategies"
import { scoresDocument, type StrategyScore } from "@ktrader/live/scores"
import { seriesOfMarket } from "@ktrader/live/strategies"
import {
  sampleDays as followedDays,
  saveStrategies,
} from "@ktrader/live/testing/strategies"
import { summarizeDays } from "@ktrader/core/sim/stats"
import { DOLLAR } from "@ktrader/core/units"
import { SEALED_WORDS } from "@ktrader/live/jobs/seal"
import { beforeEach, describe, expect, it, vi } from "vitest"

import type { BotSide } from "../../app/bot/side"
import { publishSample, sampleDays } from "../../lib/backtest/testing"
import { readLabStrategies } from "../../lib/lab/strategies/load"
import { NOW, OWNER, type TestTools, testTools } from "../testing/tools"
import { invokeWithWhy as invoke } from "../testing/invoke"

import { type Asker, forModel } from "./invoke"

/** The made-up results here lie in the sealed weeks, so the seal is lifted. A test that shuts it sets null. */
const seal = vi.hoisted(() => ({ result: "made up" as string | null }))
vi.mock("@ktrader/live/jobs/seal-lifted", () => ({
  get JANUARY_TEST_RESULT() {
    return seal.result
  },
}))
beforeEach(() => void (seal.result = "made up"))

const DAY = 24 * 3_600_000
const TODAY = Math.floor(NOW / DAY) * DAY

/** What these tests read of the list. */
interface Listed {
  newestNightlyTest: string | null
  kindsOfContracts: {
    series: string
    contracts: string
    bestFirst: {
      ref: string
      kProfitScore?: number
      unscored?: string
      trend?: string
      test?: Record<string, string>
    }[]
    notShown: number
  }[]
  strategies: { ref: string; name: string; assignedTo: string[] }[]
  deleted: { ref: string; assignedTo: string[] }[]
  proposals: {
    toCarryOut: { capability: CapabilityName; input: unknown }
  }[]
}

/** What these tests read of one strategy. */
interface ReadStrategy {
  results: {
    nightlyTests: { series: string; none?: string }[]
    coins: {
      series: string
      followedOnKalshisPrices: {
        recent: {
          lastDays: number
          trades: number
          centsAContractAfterFees: number
          plusOrMinusCents: number
        }[]
      } | null
    }[]
  }
}

let tools: TestTools
let asker: Asker
beforeEach(() => {
  tools = testTools()
  asker = { viewer: OWNER, tools, via: "mcp", conversation: null }
})
async function outcomeOf(
  name: "strategies_list" | "strategy_read" | "strategy_catalog",
  input: object
) {
  const answer = await invoke(name, input, asker)
  if (!answer.ok || answer.value.kind !== "done")
    throw new Error(JSON.stringify(answer))
  return answer.value
}
const list = async (input: object = {}): Promise<Listed> =>
  (await outcomeOf("strategies_list", input)).value as Listed
const kindOf = async (series: string, input: object = {}) =>
  (await list(input)).kindsOfContracts.find((one) => one.series === series)

const scored = (profit: number): KScores => ({
  profit,
  safety: 60,
  days: 90,
  paths: 1_000,
  start: 100 * DOLLAR,
  low: 50 * DOLLAR,
  middle: 200 * DOLLAR,
  high: 900 * DOLLAR,
  profitable: 0.8,
  dead: 0.02,
  fall: 0.4,
})
const daysOf = (n: number) =>
  followedDays(NOW, 90, 20, 7_000, (day) => 14 + ((n + day) % 3))

/** Made-up results of every version of the catalog, on every series that it can trade. `profitOf` gives the K Profit Score of the n-th. */
async function testEverything(profitOf: (n: number) => number) {
  for (const { id, series } of DATASETS) {
    await publishSample(
      tools.store,
      sampleDays({ firstDay: TODAY - DAY, days: 1, perDay: 2 }),
      TODAY,
      id
    )
    const strategies: Record<string, StrategyScore> = {}
    for (const [n, { hash, rule }] of STRATEGY_VERSIONS.entries())
      if (seriesOfMarket(rule.market).includes(series))
        strategies[hash] = {
          parts: [{ hash, share: 1 }],
          testedTs: NOW,
          version: "v",
          scoring: SCORING,
          from: TODAY - 90 * DAY,
          through: TODAY,
          days: 90,
          stats: summarizeDays(daysOf(n)),
          verdict: "promising",
          account: {
            start: 100 * DOLLAR,
            end: 200 * DOLLAR,
            days: 90,
            kScores: scored(profitOf(n)),
          },
        }
    await scoresDocument(OWNER, id).save(tools.store, { strategies })
  }
  for (const series of PAST_SERIES)
    await saveStrategies(tools.store, OWNER, series, {
      through: NOW,
      versions: STRATEGY_VERSIONS.flatMap(({ hash, rule }, n) =>
        seriesOfMarket(rule.market).includes(series)
          ? [{ hash, from: NOW - 90 * DAY, days: daysOf(n) }]
          : []
      ),
    })
}

describe("strategies_list", () => {
  it("has the best strategies of each kind of contract first, with what the last days made", async () => {
    const profitOf = (n: number): number => (n * 37) % 100
    await testEverything(profitOf)
    const { kindsOfContracts, strategies } = await list()
    const kind = kindsOfContracts.find((one) => one.series === "KXETH15M")
    expect(kind?.contracts).toBe("Ethereum")
    const scoreOf = ({ kProfitScore = -1 }): number => kProfitScore
    const all = STRATEGY_VERSIONS.flatMap(({ rule }, n) =>
      seriesOfMarket(rule.market).includes("KXETH15M") ? [profitOf(n)] : []
    ).sort((a, b) => b - a)
    expect(kind?.bestFirst.slice(0, 6).map(scoreOf)).toEqual(all.slice(0, 6))
    // The same numbers as in `strategy_read`, which has all of them.
    const first = kind?.bestFirst[0]
    const { results } = (
      await outcomeOf("strategy_read", { strategy: first?.ref })
    ).value as ReadStrategy
    const windows = results.coins
      .find((one) => one.series === "KXETH15M")
      ?.followedOnKalshisPrices?.recent.map((one): [string, string] => [
        `last${one.lastDays}Days`,
        `${one.centsAContractAfterFees.toFixed(2)} ± ${one.plusOrMinusCents.toFixed(2)} cents, ${one.trades} trades`,
      ])
    expect(windows).toHaveLength(3)
    expect(first?.test).toEqual(Object.fromEntries(windows ?? []))
    // What stands below the best ones is there because a bot has it.
    for (const { ref } of kind?.bestFirst.slice(6) ?? [])
      expect(
        strategies.find((one) => one.ref === ref)?.assignedTo
      ).not.toHaveLength(0)
    const whole = await kindOf("KXETH15M", { series: "KXETH15M", most: 200 })
    expect(whole?.bestFirst.map(scoreOf)).toEqual(all)
    expect(whole?.notShown).toBe(0)
    expect(kind?.notShown).toBe(all.length - (kind?.bestFirst.length ?? 0))
  })

  it("compares no score with one that was made by another way of scoring", async () => {
    // One that a night can test: any other says why it never will.
    const best = findVersion("learned-odds@4")?.hash
    await testEverything((n) =>
      STRATEGY_VERSIONS[n]?.hash === best ? 100 : 50 + n / 10
    )
    const id = "eth-15m"
    const { value } = await scoresDocument(OWNER, id).load(tools.store)
    const before = await kindOf("KXETH15M", { series: "KXETH15M", most: 200 })
    const ref = before?.bestFirst[0]?.ref
    expect(ref).toBe(
      `version:${STRATEGY_VERSIONS.find(({ hash }) => hash === best)?.id}`
    )
    await scoresDocument(OWNER, id).save(tools.store, {
      strategies: Object.fromEntries(
        Object.entries(value?.strategies ?? {}).map(([hash, line]) => [
          hash,
          hash === best ? { ...line, scoring: SCORING - 1 } : line,
        ])
      ),
    })
    const after = await kindOf("KXETH15M", { series: "KXETH15M", most: 200 })
    expect(after?.bestFirst.at(-1)).toMatchObject({
      ref,
      unscored: "No night has tested it yet",
    })
    expect(after?.bestFirst.at(-1)).not.toHaveProperty("kProfitScore")
    expect(after?.bestFirst.map((one) => one.ref)).toEqual([
      ...(before?.bestFirst.slice(1).map((one) => one.ref) ?? []),
      ref,
    ])
  })

  it("always has the one that a bot trades, however bad its score is", async () => {
    const [last] = STRATEGY_VERSIONS.filter(
      ({ rule }) => rule.market === "updown"
    ).slice(-1)
    if (!last) throw new Error("The catalog is empty.")
    await testEverything((n) => (STRATEGY_VERSIONS[n] === last ? 1 : 50))
    const ref = `version:${last.id}`
    const refs = async () =>
      (await kindOf("KXBTC15M", { most: 2 }))?.bestFirst.map((one) => one.ref)
    expect(await refs()).not.toContain(ref)
    await assignSet(tools.store, { ...OWNER, side: "real" }, NOW, [
      {
        id: "btc",
        rule: last.rule,
        markets: [{ series: "KXBTC15M", share: 1 }],
      },
    ])
    expect((await refs())?.at(-1)).toBe(ref)
    expect(
      (await list({ most: 2 })).strategies.find((one) => one.ref === ref)
        ?.assignedTo
    ).toEqual(["real"])
  })

  it("answers for one kind of contract alone, and says which there are", async () => {
    await testEverything((n) => n)
    const one = await list({ series: "KXSOL15M", most: 2 })
    expect(one.kindsOfContracts.map(({ series }) => series)).toEqual([
      "KXSOL15M",
    ])
    expect(one.strategies.map(({ ref }) => ref).sort()).toEqual(
      one.kindsOfContracts[0]?.bestFirst.map(({ ref }) => ref).sort()
    )
    expect(
      await invoke("strategies_list", { series: "KXNOTHING" }, asker)
    ).toMatchObject({
      ok: false,
      status: 404,
      refusal: { error: expect.stringContaining("KXETH15M") as string },
    })
  })

  it("stays short enough for a model with results for the whole catalog", async () => {
    await testEverything((n) => n)
    const [onDuty, better] = ["learned-odds@4", "learned-odds@12"].map((id) =>
      findVersion(id)
    )
    if (!onDuty || !better) throw new Error("The catalog lost a version.")
    for (const side of ["real", "paper"] as const)
      await assignSet(tools.store, { ...OWNER, side }, NOW, [
        {
          id: "all",
          rule: onDuty.rule,
          markets: ["KXBTC15M", "KXETH15M", "KXSOL15M", "KXXRP15M"].map(
            (series) => ({ series, share: 0.25 })
          ),
        },
      ])
    const text = forModel(
      "strategies_list",
      await outcomeOf("strategies_list", {})
    )
    // `forModel` cuts an answer at 40,000 letters. A new kind of contract adds about 2,000: when
    // this fails, lower the default of `most` or say less of each strategy, and leave the bar.
    expect(text.length).toBeLessThan(30_000)
    expect(text).not.toMatch(/undefined|NaN|Infinity|Cut off/)
  })

  it("says why a strategy has no score", async () => {
    await testEverything((n) => n)
    await scoresDocument(OWNER, "eth-15m").save(tools.store, { strategies: {} })
    const kind = await kindOf("KXETH15M")
    expect(kind?.bestFirst[0]).toMatchObject({
      unscored: "No night has tested it yet",
    })
  })

  it("promises no test to a version that never gets one", async () => {
    await testEverything((n) => n)
    await scoresDocument(OWNER, "eth-15m").save(tools.store, { strategies: {} })
    const why = /^This data has one price every 60 seconds/
    const { value } = await outcomeOf("strategy_read", {
      strategy: "version:pace-test@2",
    })
    expect(
      (value as ReadStrategy).results.nightlyTests.find(
        ({ series }) => series === "KXETH15M"
      )?.none
    ).toMatch(why)
    await assignSet(tools.store, { ...OWNER, side: "paper" }, NOW, [
      {
        id: "pace",
        rule: findVersion("pace-test@2")!.rule,
        markets: [{ series: "KXETH15M", share: 0.5 }],
      },
    ])
    const kind = await kindOf("KXETH15M")
    expect(
      kind?.bestFirst.find(({ ref }) => ref === "version:pace-test@2")?.unscored
    ).toMatch(why)
  })

  /**
   * Puts the first version on duty on Bitcoin, for one bot, with tests in which the other
   * one made more. So the list proposes the other one.
   */
  async function propose(side: BotSide, onDuty: string, better: string) {
    const versions = [onDuty, better].map((id) => findVersion(id))
    const [now] = versions
    if (!now) throw new Error("The catalog lost a version.")
    await saveStrategies(tools.store, OWNER, "KXBTC15M", {
      through: NOW,
      versions: versions.flatMap((version, n) =>
        version
          ? [
              {
                hash: version.hash,
                from: NOW - 30 * DAY,
                days: followedDays(NOW, 30, 20, 7_000, () => 15 + n),
              },
            ]
          : []
      ),
    })
    const markets = [{ series: "KXBTC15M", share: 0.5, grows: true as const }]
    await assignSet(tools.store, { ...OWNER, side }, NOW, [
      { id: "btc", rule: now.rule, markets },
    ])
    const [proposal, ...others] = (await list()).proposals
    expect(others).toEqual([])
    if (proposal === undefined) throw new Error("Nothing was proposed.")
    return proposal
  }
  /** What the call of a proposal asks for, as `plainProposal` writes it. */
  const callFor = (side: BotSide, strategy: string) => ({
    capability: "bot_assign_strategies" as const,
    input: {
      bot: side,
      onPlan: expect.stringMatching(/^set-/) as string,
      strategies: [
        {
          id: "btc",
          strategy: `version:${strategy}`,
          markets: [{ series: "KXBTC15M", sharePercent: 50, grows: true }],
        },
      ],
    },
  })

  it("hands on what the last days propose, with a call that the server carries out", async () => {
    const proposal = await propose("real", "learned-odds@4", "learned-odds@12")
    const lastDays = {
      last28Days: expect.stringMatching(/^\d+\.\d\d ± /) as string,
    }
    expect(proposal).toMatchObject({
      bot: "real",
      coins: [{ coin: "Bitcoin", proposed: lastDays, onDuty: lastDays }],
    })
    const { toCarryOut: call } = proposal
    expect(call).toEqual(callFor("real", "learned-odds@12"))
    expect(await invoke(call.capability, call.input, asker)).toMatchObject({
      ok: true,
      value: { kind: "done" },
    })
    // It has what it proposed, so nothing is proposed any more.
    expect((await list()).proposals).toEqual([])
  })

  it("tells an agent that the plan has changed, and hands it nothing that is for a page", async () => {
    const { toCarryOut: call } = await propose(
      "real",
      "learned-odds@4",
      "learned-odds@12"
    )
    const input = call.input as InputOf<"bot_assign_strategies">
    const viewer = { ...OWNER, side: "real" as const }
    const other = findVersion("learned-odds@2")
    if (!other) throw new Error("The catalog lost a version.")
    await assignSet(tools.store, viewer, NOW, [
      {
        id: "btc",
        rule: other.rule,
        markets: [{ series: "KXBTC15M", share: 0.5 }],
      },
    ])
    const { control: before } = await readBotControl(tools.store, viewer)
    // The second names a rule that only the older plan held.
    const gone = input.strategies.map((leg) => ({
      ...leg,
      strategy: `plan:${"0".repeat(64)}`,
    }))
    // One is refused when it is carried out, and the other before that.
    for (const [strategies, reason] of [
      [input.strategies, "not_done"],
      [gone, "plan_changed"],
    ] as const) {
      const wanted = { ...input, strategies }
      const answer = await invoke(call.capability, wanted, asker)
      if (answer.ok) throw new Error("It undid a newer plan.")
      expect(answer).toEqual({
        ok: false,
        status: 409,
        refusal: {
          reason,
          error: expect.stringContaining(
            "have changed since this was prepared"
          ) as string,
        },
      })
    }
    expect((await readBotControl(tools.store, viewer)).control).toEqual(before)
  })

  it("hands on a call for a strategy outside our setups too, with real money as on paper", async () => {
    for (const side of ["real", "paper"] as const) {
      tools = testTools()
      asker = { ...asker, tools }
      const { toCarryOut: call } = await propose(
        side,
        "learned-odds@12",
        "learned-odds@10"
      )
      expect(call).toEqual(callFor(side, "learned-odds@10"))
      expect(await invoke(call.capability, call.input, asker)).toMatchObject({
        ok: true,
        value: { kind: "done" },
      })
    }
  })
})

describe("strategy_read", () => {
  it("has the rule and every number, as the night worked them out", async () => {
    await publishSample(
      tools.store,
      sampleDays({
        firstDay: TODAY - 40 * DAY,
        days: 40,
        perDay: 24,
        withOdds: true,
      }),
      TODAY,
      "btc-15m"
    )
    const tested = STRATEGY_VERSIONS.find(
      ({ rule: { market, entry } }) =>
        market === "updown" && entry.kind === "edge" && !entry.numbers
    )
    if (!tested) throw new Error("The catalog has no such strategy.")
    await runScoreStrategies({
      store: tools.store,
      clock: { ...systemClock, now: () => NOW },
      viewer: OWNER,
      openDb: () => Promise.resolve(null),
      catalog: [tested],
      deadline: NOW + 800_000,
    })
    const read = async (ref: string) =>
      (await outcomeOf("strategy_read", { strategy: ref })).value
    expect(await read(`version:${tested.id}`)).toMatchObject({
      ref: `version:${tested.id}`,
      inWords: expect.any(String) as string,
      rule: tested.rule,
      results: {
        nightlyTests: [
          {
            series: "KXBTC15M",
            coin: "Bitcoin",
            time: new Date(NOW).toISOString(),
            centsAContractAfterFees: expect.any(Number) as number,
            account: {
              startDollars: expect.any(Number) as number,
              kScores: {
                outOf: 100,
                kProfitScore: expect.any(Number) as number,
              },
            },
          },
        ],
      },
      problems: [],
    })
    expect((await list()).newestNightlyTest).toBe(new Date(NOW).toISOString())
    const other = STRATEGY_VERSIONS.find(
      ({ id, rule }) => rule.market === "updown" && id !== tested.id
    )
    expect(await read(`version:${other?.id ?? ""}`)).toMatchObject({
      results: { nightlyTests: [{ none: "No night has tested it yet" }] },
    })
    // The night read the sealed days, so none of its numbers is told while they are shut.
    seal.result = null
    const shut = await read(`version:${tested.id}`)
    expect(shut).toMatchObject({
      sealed: SEALED_WORDS,
      results: {
        nightlyTests: [{ series: "KXBTC15M", cannotBeTested: SEALED_WORDS }],
      },
    })
    expect(JSON.stringify(shut)).not.toContain("centsAContractAfterFees")
    expect(
      await invoke("strategy_read", { strategy: "version:gone@1" }, asker)
    ).toMatchObject({ ok: false, refusal: { reason: "no_such_strategy" } })
  })
})

it("deletes strategies for an agent, leaves the bots alone, and puts them back", async () => {
  await testEverything((n) => n)
  const change = (name: CapabilityName, input: object) =>
    invoke(name, input, asker)
  const everything = async () => {
    const { kindsOfContracts, deleted } = await list({ most: 200 })
    return {
      deleted,
      refs: kindsOfContracts.flatMap(({ bestFirst }) =>
        bestFirst.map(({ ref }) => ref)
      ),
    }
  }
  const status = () => change("bot_status", { bot: "paper" })
  // What both bots trade while nobody gave them anything, and one that no bot trades.
  const [used, unused] = ["version:learned-odds@5", "version:learned-odds@2"]
  const before = await status()
  expect(
    await change("strategy_delete", { strategies: [used, unused] })
  ).toMatchObject({ ok: true })
  const { deleted, refs } = await everything()
  expect(deleted.map(({ ref }) => ref).sort()).toEqual([used, unused].sort())
  expect(deleted.find(({ ref }) => ref === used)?.assignedTo).toEqual([
    ...["paper", "real"],
  ])
  for (const ref of [used, unused]) expect(refs).not.toContain(ref)
  // No setup trades one of the two, so all that the bot is and can start stays the same.
  expect(await status()).toEqual(before)
  await change("strategy_restore", { strategies: [unused] })
  const back = await everything()
  expect(back.refs).toContain(unused)
  expect(back.deleted.map(({ ref }) => ref)).toEqual([used])
})

it("says of a strategy whether it improves, and week by week what it made", async () => {
  const [version] = STRATEGY_VERSIONS
  if (!version) throw new Error("The catalog is empty.")
  await saveStrategies(tools.store, OWNER, "KXBTC15M", {
    through: NOW,
    versions: [
      {
        hash: version.hash,
        from: NOW - 60 * DAY,
        days: [
          // The four weeks end today, and the newest day of the record is yesterday.
          ...followedDays(NOW - 27 * DAY, 33, 20, 7_000, () => 18),
          ...followedDays(NOW, 27, 20, 7_000, () => 14),
        ],
      },
    ],
  })
  const ref = `version:${version.id}`
  const kind = await kindOf("KXBTC15M", { most: 200 })
  expect(kind?.bestFirst.find((one) => one.ref === ref)?.trend).toBe(
    "getting worse"
  )
  const { value } = await outcomeOf("strategy_read", { strategy: ref })
  expect(
    (value as ReadStrategy).results.coins[0]?.followedOnKalshisPrices
  ).toMatchObject({
    trend: {
      result: "getting worse",
      last4WeeksCentsAContract: -1,
      the8WeeksBeforeCentsAContract: 19,
      differenceCents: -20,
    },
  })

  seal.result = null
  const shut = await kindOf("KXBTC15M", { most: 200 })
  expect(shut?.bestFirst.find((one) => one.ref === ref)?.trend).toBe(
    "too early to say"
  )
})

describe("strategy_catalog", () => {
  it("tells what the Strategies tab of the Lab shows, all or one", async () => {
    const all = await readLabStrategies(await tools.bot("paper"))
    expect((await outcomeOf("strategy_catalog", {})).value).toEqual(all)
    const [first] = all.strategies
    expect(
      (await outcomeOf("strategy_catalog", { id: first?.id })).value
    ).toMatchObject({
      found: { id: first?.id, versions: first?.versions },
      problems: [],
    })
    expect(await invoke("strategy_catalog", { id: "no-such" }, asker)).toEqual(
      expect.objectContaining({ status: 404 })
    )
  })
})
