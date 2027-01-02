/** What a change to a bot really stores, held against what the card said, and which strategies an agent may give to the bot with real money. */
import { MOST_STRATEGIES } from "@ktrader/capabilities/registry"
import { type BotControl, defaultPlan, ruleChecksum } from "@ktrader/core"
import { PAPER_RUN, PAPER_RUN_LIMITS } from "@ktrader/core/go-live/paper-run"
import {
  DEFAULT_MONEY,
  PAPER_LIMITS,
  REAL_LIMITS,
  REAL_MONEY,
} from "@ktrader/core/money"
import { afterMove, MOVE_ASK_MS } from "@ktrader/core/release"
import { BEST_SETUPS } from "@ktrader/core/strategy/catalog"
import {
  changeBotControl,
  changeBotRelease,
  readBotRelease,
  readBotControl,
  startPaperRun,
  stopBot,
  writeBotStatus,
} from "@ktrader/db"
import { beforeEach, describe, expect, it, vi } from "vitest"

import { LIMIT_FIELDS } from "../../app/bot/limits"
import { sizingSentence } from "../../app/bot/money"
import { OLD_FOR_SETS } from "../../app/bot/plan-words"
import { planOfSetup } from "../../app/bot/setups"
import { writeSetupTests } from "../../e2e/bot-setup-tests"
import { OPENS_PAPER_RUN, PAPER_RUN_LIMITS_FIXED } from "../../app/bot/words"
import {
  botStatus,
  NOW,
  OWNER,
  type TestTools,
  testTools,
} from "../testing/tools"
import { invokeWithWhy as invoke } from "../testing/invoke"

import type { Asker } from "./invoke"
import { limitNow } from "./plain"

/** The made-up results here lie in the sealed weeks, so the seal is lifted. A test that shuts it sets null. */
const seal = vi.hoisted(() => ({ result: "made up" as string | null }))
vi.mock("@ktrader/live/jobs/seal-lifted", () => ({
  get JANUARY_TEST_RESULT() {
    return seal.result
  },
}))
beforeEach(() => void (seal.result = "made up"))

const PAPER = { ...OWNER, side: "paper" } as const
const REAL = { ...OWNER, side: "real" } as const
/** What a bot says of itself that trades every setup. */
const NEWEST = {
  shares: true,
  engine: 99,
  paperRecord: null,
  sets: true,
  grows: true,
}
const STRATEGY = "version:learned-odds@5"
const SET = [
  { strategy: STRATEGY, markets: [{ series: "KXBTC15M" }] },
  {
    strategy: STRATEGY,
    markets: [{ series: "KXETH15M", sharePercent: 25, grows: true }],
  },
]

let tools: TestTools
let asker: Asker
beforeEach(async () => {
  tools = testTools()
  asker = { viewer: OWNER, tools, via: "app", conversation: "talk" }
  await writeBotStatus(tools.store, PAPER, {
    ...botStatus("paper"),
    ...NEWEST,
  })
})

const control = async (
  owner: typeof PAPER | typeof REAL = PAPER
): Promise<BotControl> => (await readBotControl(tools.store, owner)).control

/** Makes a change, and answers with its card. @param owner Whose commands `stored` hands back. */
async function card(
  name: string,
  input: object,
  owner: typeof PAPER | typeof REAL = PAPER
) {
  const answer = await invoke(name, input, asker)
  if (!answer.ok) throw new Error(answer.refusal.error)
  const { approval } = answer.value
  if (approval?.state !== "done") throw new Error("It was not done.")
  const { summary, details } = approval
  return {
    summary,
    said: Object.fromEntries(details.map((one) => [one.label, one.value])),
    stored: () => control(owner),
  }
}

/** The size and every limit of the card are the ones that hold afterwards. */
function expectSame(
  said: Record<string, string>,
  { money, limits }: BotControl
): void {
  expect(said.Size).toBe(money && sizingSentence(money.sizing))
  for (const field of LIMIT_FIELDS)
    expect(said[field.label]).toBe(limitNow(field, limits, money?.shares))
}

describe("while the bot is on the paper run", () => {
  it("reads what the run and those before it made in dollars, cents and contracts", async () => {
    const totals = {
      ...{ orders: 1_003, qty: 10_000, days: 98 },
      ...{ pnl: 5_250_000, perContract: 52_500, margin: 34_000 },
    }
    const read = {
      ...{ orders: 1_003, contracts: 100, days: 98 },
      ...{ profitDollars: 5.25, centsAContractAfterFees: 5.25 },
      plusOrMinusCents: 3.4,
    }
    const verdict = {
      ...{ ...totals, ts: NOW, fall: 2_000_000 },
      result: "passed",
      ...{ lines: { perContract: 10_000, fall: 3_000_000 }, since: totals },
    } as const
    const of = { totals, fall: 2_000_000, verdicts: [verdict] }
    const openedTs = NOW - 1_000
    await writeBotStatus(tools.store, PAPER, {
      ...{ ...botStatus("paper"), ...NEWEST, paperOpenedTs: openedTs },
      paperRecord: { ...of, openedTs, nextLook: 2_500 },
      endedPaperRuns: [{ ...of, openedTs: 0, endedTs: openedTs }],
    })
    const answer = await invoke("bot_status", { bot: "paper" }, asker)
    if (!answer.ok) throw new Error(answer.refusal.error)
    const { bot } = answer.value.value as { bot: Record<string, unknown> }
    const run = {
      ...{ ...read, largestFallDollars: 2 },
      verdicts: [
        {
          ...{ ...read, result: "passed", largestFallDollars: 2 },
          time: new Date(NOW).toISOString(),
          ...{ passesAboveCentsAContract: 1, deepFallDollars: 3 },
          ordersSinceTheLastVerdict: read,
        },
      ],
    }
    expect(bot.paperRun).toEqual({
      ...{ ...run, since: new Date(openedTs).toISOString() },
      nextVerdictAtOrders: 2_500,
    })
    expect(bot.endedPaperRuns).toMatchObject([run])
  })

  /** No order of it has a result yet. */
  const ENDS =
    "This ends the paper run, which cannot be taken up again, and opens a new paper account with $100 and the standard trading settings. The trade record stays."
  beforeEach(() => startPaperRun(tools.store, PAPER, NOW - 1_000, true))

  it("says that a start on a strategy ends the run, and what holds then", async () => {
    await stopBot(tools.store, PAPER, NOW - 500)
    const { said, stored } = await card("bot_start", { bot: "paper" })
    expect(said["Paper run"]).toBe(ENDS)
    const after = await stored()
    expect(after.limits).toEqual(PAPER_LIMITS)
    expect(after.money?.bankroll).toBe(DEFAULT_MONEY.bankroll)
    expectSame(said, after)
  })

  it("says that another strategy ends the run, and names the frozen one", async () => {
    const { said, stored } = await card("bot_assign_strategy", {
      bot: "paper",
      strategy: STRATEGY,
    })
    expect(said["Paper run"]).toBe(ENDS)
    expect(said["Strategy now"]).not.toBe(said.Strategy)
    expectSame(said, await stored())
  })

  it("goes on with the run in the same account", async () => {
    await stopBot(tools.store, PAPER, NOW - 500)
    const { summary, said, stored } = await card("bot_start_paper_run", {})
    expect(summary).toMatch(/goes on with the paper run/)
    expect(said).not.toHaveProperty("Paper account")
    expect((await stored()).money?.openedTs).toBe(NOW - 1_000)
  })

  it("begins a new run in place of an old one, and says so", async () => {
    await changeBotControl(tools.store, PAPER, NOW - 500, () => ({
      limits: { ...PAPER_RUN_LIMITS, maxDrawdown: 1_000_000 },
    }))
    const { said, stored } = await card("bot_start_paper_run", {})
    expect(said["Paper account"]).toBe(OPENS_PAPER_RUN)
    expect((await stored()).money).toMatchObject({
      bankroll: PAPER_RUN.bankroll,
      openedTs: NOW,
    })
  })

  it("asks for no other limits, because they are fixed", async () => {
    expect(
      await invoke(
        "bot_set_limits",
        { bot: "paper", limits: { maxDailyLossDollars: 5 } },
        asker
      )
    ).toMatchObject({ refusal: { error: PAPER_RUN_LIMITS_FIXED } })
  })

  it("says that starting over ends the run", async () => {
    const { said, stored } = await card("bot_start_over", {
      strategy: STRATEGY,
    })
    expect(said["Paper account"]).toBe(ENDS)
    expectSame(said, await stored())
  })

  it("says that several strategies end the run", async () => {
    const { said, stored } = await card("bot_assign_strategies", {
      bot: "paper",
      strategies: SET,
    })
    expect(said["Paper run"]).toBe(ENDS)
    expectSame(said, await stored())
  })
})

describe("several strategies", () => {
  it("shows each with its coin, its share and whether the share grows, and stores that", async () => {
    const { said, stored } = await card("bot_assign_strategies", {
      bot: "paper",
      strategies: SET,
    })
    expect(said["Trades 1"]).toBe("Bitcoin: 100% of the stake")
    expect(said["Trades 2"]).toBe(
      "Ethereum: 25% of the stake to start, then up or down with what it earns"
    )
    const { plan } = await stored()
    if (plan?.kind !== "set") throw new Error("No set was stored.")
    expect(plan.legs.map(({ id, markets }) => ({ id, markets }))).toEqual([
      { id: "btc", markets: [{ series: "KXBTC15M", share: 1 }] },
      {
        id: "eth",
        markets: [{ series: "KXETH15M", share: 0.25, grows: true }],
      },
    ])
    expect(said["Fingerprint 1"]).toBe(
      plan.legs[0] && ruleChecksum(plan.legs[0].rule)
    )
  })

  it("can be as many as one request may name, also when the bot has as many already", async () => {
    // Two coins each, so that the line about what the bot has now is as long as it gets.
    const markets = ["KXBTC15M", "KXETH15M"].map((series) => ({ series }))
    const strategies = Array.from({ length: MOST_STRATEGIES }, () => ({
      strategy: STRATEGY,
      markets,
    }))
    for (const time of ["first", "again"]) {
      const { said, stored } = await card("bot_assign_strategies", {
        bot: "paper",
        strategies,
      })
      expect(said[`Trades ${MOST_STRATEGIES}`], time).toContain("Ethereum")
      const { plan } = await stored()
      if (plan?.kind !== "set") throw new Error("No set was stored.")
      expect(plan.legs, time).toHaveLength(MOST_STRATEGIES)
    }
  })

  it("starts over on each setup exactly as bot_status hands it out", async () => {
    const read = await invoke("bot_status", { bot: "paper" }, asker)
    if (!read.ok || read.value.kind !== "done")
      throw new Error(`No status: ${JSON.stringify(read)}`)
    const { bestSetups } = read.value.value as {
      bestSetups: {
        setups: { name: string; inputOfBotStartOver: object }[]
      }
    }
    expect(bestSetups.setups.map(({ name }) => name)).toEqual(
      BEST_SETUPS.map(({ name }) => name)
    )
    for (const [index, setup] of BEST_SETUPS.entries()) {
      const { said, stored } = await card(
        "bot_start_over",
        bestSetups.setups[index]?.inputOfBotStartOver ?? {}
      )
      const after = await stored()
      expect(after.plan).toEqual(
        planOfSetup(setup, { engine: 99, sets: true, grows: true })?.plan
      )
      expectSame(said, after)
    }
  })

  it("gives the bot with real money each setup exactly as bot_status hands it out, and nothing else", async () => {
    await writeBotStatus(tools.store, REAL, { ...botStatus("live"), ...NEWEST })
    // A size and a limit of the owner's own, which no start would set.
    await changeBotControl(tools.store, REAL, NOW - 500, () => ({
      money: {
        ...REAL_MONEY,
        sizing: { kind: "contracts", contracts: 10 },
        openedTs: NOW - 500,
      },
      limits: { ...REAL_LIMITS, maxDailyLoss: 60_000_000 },
    }))
    const read = await invoke("bot_status", { bot: "real" }, asker)
    if (!read.ok || read.value.kind !== "done")
      throw new Error(`No status: ${JSON.stringify(read)}`)
    const { bestSetups } = read.value.value as {
      bestSetups: {
        setups: {
          name: string
          botHasIt: string | null
          inputOfBotAssignStrategy?: object
          inputOfBotAssignStrategies?: object
        }[]
      }
    }
    expect(bestSetups.setups).toMatchObject(
      BEST_SETUPS.map(({ name }) => ({ name, botHasIt: null }))
    )
    for (const [index, setup] of BEST_SETUPS.entries()) {
      const {
        inputOfBotAssignStrategy: one,
        inputOfBotAssignStrategies: several,
      } = bestSetups.setups[index] ?? {}
      const before = await control(REAL)
      const { stored } = one
        ? await card("bot_assign_strategy", one, REAL)
        : await card("bot_assign_strategies", several ?? {}, REAL)
      expect(await stored()).toEqual({
        ...before,
        plan: planOfSetup(setup, NEWEST)?.plan,
        revision: Math.max(before.revision + 1, NOW),
        updatedTs: NOW,
      })
    }
  })

  it("reads how Kalshi answers the bot's pings, and nothing from a bot that does not count them", async () => {
    const pingsOf = async (): Promise<unknown> => {
      const read = await invoke("bot_status", { bot: "real" }, asker)
      if (!read.ok || read.value.kind !== "done") throw new Error("No status.")
      const { bot } = read.value.value as { bot: { pingsToKalshi: unknown } }
      return bot.pingsToKalshi
    }
    const older = { ...botStatus("live"), ...NEWEST }
    await writeBotStatus(tools.store, REAL, older)
    expect(await pingsOf()).toBeNull()
    await writeBotStatus(tools.store, REAL, {
      ...older,
      pings: {
        sinceTs: Date.UTC(2026, 11, 30, 12),
        opened: 2,
        sent: 60,
        answered: 59,
        slowestMs: 140,
      },
    })
    expect(await pingsOf()).toEqual({
      since: "2026-12-30T12:00:00.000Z",
      sent: 60,
      answered: 59,
      slowestAnswerMs: 140,
      connectionsOpened: 2,
    })
  })

  it("reads whether Kalshi's messages come in time, and nothing from a bot that does not say it", async () => {
    const lateOf = async (): Promise<unknown> => {
      const read = await invoke("bot_status", { bot: "real" }, asker)
      if (!read.ok || read.value.kind !== "done") throw new Error("No status.")
      return (read.value.value as { bot: { messagesFromKalshi: unknown } }).bot
        .messagesFromKalshi
    }
    const older = { ...botStatus("live"), ...NEWEST }
    await writeBotStatus(tools.store, REAL, older)
    expect(await lateOf()).toBeNull()
    await writeBotStatus(tools.store, REAL, {
      ...older,
      lateMessages: {
        longestPauseMs: 9_000,
        spell: {
          sinceTs: Date.UTC(2026, 11, 30, 12),
          lastTs: Date.UTC(2026, 11, 30, 12, 17),
          lateMs: 700_000,
          worstMs: 35_000,
          busy: 99,
          processor: 48,
        },
      },
    })
    expect(await lateOf()).toEqual({
      longestPauseOfTheLastHourMs: 9_000,
      lastLate: {
        from: "2026-12-30T12:00:00.000Z",
        to: "2026-12-30T12:17:00.000Z",
        lateForMs: 700_000,
        worstMs: 35_000,
        threadBusyPercent: 99,
        threadHadProcessorPercent: 48,
      },
    })
  })

  it("reads what a wrong clock and slow saves cost, and nothing while there is none", async () => {
    const troubleOf = async (): Promise<unknown> => {
      const read = await invoke("bot_status", { bot: "real" }, asker)
      if (!read.ok || read.value.kind !== "done") throw new Error("No status.")
      return (read.value.value as { bot: { trouble: unknown } }).bot.trouble
    }
    const older = { ...botStatus("live"), ...NEWEST }
    await writeBotStatus(tools.store, REAL, older)
    expect(await troubleOf()).toEqual({
      ...{ clock: null, saves: null, ordersLostToSavesInADay: 0 },
    })
    const day = { ordered: 3, too_late: 2, lost_to_saves: 2 }
    await writeBotStatus(tools.store, REAL, {
      ...older,
      clockGapMs: 2_000,
      counts: { sinceTs: 0, today: day, day, run: day, windows: [] },
    })
    expect(await troubleOf()).toEqual({
      clock: expect.stringContaining("2.0 s behind Kalshi's") as string,
      saves: expect.stringContaining("for 2 orders") as string,
      ordersLostToSavesInADay: 2,
    })
  })

  it("reads the K scores of each setup, in the order of the card", async () => {
    const scoresOf = async (): Promise<object[]> => {
      const read = await invoke("bot_status", { bot: "paper" }, asker)
      if (!read.ok || read.value.kind !== "done")
        throw new Error(`No status: ${JSON.stringify(read)}`)
      const { bestSetups } = read.value.value as {
        bestSetups: { setups: { name: string; kScores: object }[] }
      }
      return bestSetups.setups.map(({ name, kScores }) => ({ name, kScores }))
    }
    const [seven, five, both, alone] = BEST_SETUPS.map(({ name }) => name)
    const none = { none: "K scores: not tested yet." }
    expect(await scoresOf()).toEqual(
      [seven, five, both, alone].map((name) => ({ name, kScores: none }))
    )
    await writeSetupTests(tools.store, OWNER)
    const testedOn =
      "These scores come from 60 days of prices, Oct 28 to Dec 27."
    const later = `${testedOn} Ethereum, Solana, and XRP are in the test only from Nov 27 on. Their data begins there.`
    const scored = (kProfitScore: number, kSafetyScore: number) => ({
      ...{ kProfitScore, kSafetyScore },
    })
    expect(await scoresOf()).toMatchObject([
      { name: five, kScores: { ...scored(40, 60), testedOn: later } },
      { name: seven, kScores: { ...scored(35, 55), testedOn: later } },
      { name: both, kScores: { ...scored(30, 70), testedOn } },
      { name: alone, kScores: { ...scored(20, 80), testedOn } },
    ])
    // Every one of them holds Bitcoin's 15-minute contracts.
    seal.result = null
    expect(JSON.stringify(await scoresOf())).not.toContain("kProfitScore")
  })

  it("keeps what the bot has when it is sent back as bot_status shows it", async () => {
    await card("bot_assign_strategies", { bot: "paper", strategies: SET })
    const before = await control()
    const read = await invoke("bot_status", { bot: "paper" }, asker)
    if (!read.ok || read.value.kind !== "done")
      throw new Error(`No status: ${JSON.stringify(read)}`)
    const { trades } = read.value.value as {
      trades: { id: string; ref: string; markets: object[] }[]
    }
    const { stored } = await card("bot_assign_strategies", {
      bot: "paper",
      strategies: trades.map(({ id, ref, markets }) => ({
        id,
        strategy: ref,
        markets,
      })),
    })
    expect((await stored()).plan).toEqual(before.plan)
  })

  it("says every reason for buying nothing, for the bot and for each strategy", async () => {
    const [main, other] = [
      { fair: 40, bought: 3, ordered: 3, filled: 3, markets: 2, late: 9 },
      { fair: 30, no_odds: 12, spread: 8, price: 7, old_price: 1 },
    ]
    const run = { ...main, ...other, fair: 70 }
    await writeBotStatus(tools.store, PAPER, {
      ...botStatus("paper"),
      ...NEWEST,
      legs: ["btc", "eth"].map((id) => ({
        id,
        strategy: ruleChecksum(defaultPlan().rule),
        markets: [{ series: `KX${id.toUpperCase()}15M`, share: 1 }],
        pnl: 0,
        fees: 0,
        edge: null,
      })),
      counts: {
        sinceTs: NOW,
        today: run,
        day: run,
        run,
        legs: { btc: main },
        windows: [],
      },
    })
    const read = await invoke("bot_status", { bot: "paper" }, asker)
    if (!read.ok || read.value.kind !== "done")
      throw new Error(`No status: ${JSON.stringify(read)}`)
    const { bot } = read.value.value as { bot: Record<string, unknown> }
    const all = [
      { why: "The price was fair", times: 70, lostLook: false },
      {
        why: "There were no odds, as when the price of the coin is too old or missing",
        times: 12,
        lostLook: true,
      },
      {
        why: "It was too close to the end of the window",
        times: 9,
        lostLook: false,
      },
      {
        why: "The gap between the two prices was too wide",
        times: 8,
        lostLook: false,
      },
      {
        why: "The price was outside the rule's range",
        times: 7,
        lostLook: false,
      },
      { why: "The contract's price was too old", times: 1, lostLook: true },
    ]
    expect(bot.whyNothingWasBoughtToday).toEqual(all)
    expect(bot.whyNothingWasBoughtInTheRun).toEqual(all)
    expect(bot.strategies).toMatchObject([
      {
        id: "btc",
        decidedInTheRun: expect.stringMatching(
          /^52 looks, 3 buys\. .* 3 orders sent, 3 filled\./
        ) as string,
        whyNothingWasBoughtInTheRun: [
          { why: "The price was fair", times: 40, lostLook: false },
          {
            why: "It was too close to the end of the window",
            times: 9,
            lostLook: false,
          },
        ],
      },
      // Its bot did not count it apart.
      { id: "eth", decidedInTheRun: null, whyNothingWasBoughtInTheRun: null },
    ])
  })

  it("names each strategy that others take the place of, with its contracts", async () => {
    const hourly = {
      strategy: "version:ladder-above-98@1",
      markets: [{ series: "KXBTCD", sharePercent: 25 }],
    }
    await card("bot_assign_strategies", {
      bot: "paper",
      strategies: [...SET, hourly],
    })
    const { said } = await card("bot_assign_strategies", {
      bot: "paper",
      strategies: SET,
    })
    expect(said["Strategies now"]?.split("; ")).toEqual([
      expect.stringMatching(/^Learned odds 5.* on Bitcoin: 100% of the stake$/),
      expect.stringMatching(/^Learned odds 5.* on Ethereum: 25% of the stake /),
      "Hourly levels above 98¢ 1: once an hour on Bitcoin (hourly levels, last 15 minutes): 25% of the stake",
    ])
  })

  it("refuses a coin that the rule was not made for", async () => {
    expect(
      await invoke(
        "bot_assign_strategies",
        {
          bot: "paper",
          strategies: [{ strategy: STRATEGY, markets: [{ series: "KXNONE" }] }],
        },
        asker
      )
    ).toMatchObject({
      refusal: {
        error: expect.stringContaining("cannot trade the series KXNONE"),
      },
    })
  })

  it("refuses a bot that is too old for it", async () => {
    await writeBotStatus(tools.store, PAPER, botStatus("paper"))
    expect(
      await invoke(
        "bot_assign_strategies",
        { bot: "paper", strategies: SET },
        asker
      )
    ).toMatchObject({ refusal: { error: OLD_FOR_SETS } })
  })
})

it("says that a paper run takes the place of the account there is", async () => {
  const { said } = await card("bot_start_paper_run", {})
  expect(said["Paper account"]).toBe(OPENS_PAPER_RUN)
})

it("says what a first start sets, and nothing about a paper run", async () => {
  const { said, stored } = await card("bot_start", { bot: "paper" })
  expect(said).not.toHaveProperty("Paper run")
  expectSame(said, await stored())
})

it("starts over with a new account, until the owner stops it", async () => {
  const { said, stored } = await card("bot_start_over", { strategy: STRATEGY })
  expect(said["Paper account"]).toMatch(/takes the place/)
  const after = await stored()
  expect(after).toMatchObject({ enabled: true, armedUntil: null })
  expectSame(said, after)
})

describe("the bot with real money", () => {
  const BEST = "version:learned-odds@12"
  const OTHER = "version:learned-odds@1"
  const on = (strategy: string, series = "KXBTC15M") => ({
    strategy,
    markets: [{ series }],
  })
  const assign = (bot: "real" | "paper", ...strategies: object[]) =>
    invoke("bot_assign_strategies", { bot, strategies }, asker)
  beforeEach(() =>
    writeBotStatus(tools.store, REAL, { ...botStatus("live"), ...NEWEST })
  )

  it("takes any strategy from an agent, by every way in", async () => {
    const one = { bot: "real", strategy: OTHER }
    expect((await invoke("bot_assign_strategy", one, asker)).ok).toBe(true)
    expect((await assign("real", on(BEST), on(OTHER))).ok).toBe(true)
    expect((await assign("real", on(OTHER, "KXETH15M"))).ok).toBe(true)
    const { plan } = await control(REAL)
    expect(plan).toMatchObject({
      kind: "set",
      legs: [{ markets: [{ series: "KXETH15M" }] }],
    })
  })

  it("goes back with the other bot only to a version that reads its settings", async () => {
    const [BEFORE, CURRENT] = ["a".repeat(40), "b".repeat(40)]
    const release = {
      checkedTs: NOW,
      current: { commit: CURRENT, ts: NOW - 1_000 },
      ready: null,
      previous: { commit: BEFORE, ts: NOW - 2_000 },
      strategies: {},
      settings: { [CURRENT]: ["moveCash"] },
      move: null,
      problem: null,
    }
    await changeBotRelease(tools.store, OWNER, () => release)
    const money = (moveCash?: false) =>
      changeBotControl(tools.store, REAL, NOW - 500, () => ({
        money: { ...REAL_MONEY, ...(moveCash === false && { moveCash }) },
      }))
    await money(false)
    const documents = async () => (await tools.store.list("", null)).documents
    const before = await documents()
    const answer = await invoke("bot_move", { commit: BEFORE }, asker)
    expect(answer).toMatchObject({ ok: false, status: 409 })
    expect(!answer.ok && answer.refusal.error).toContain("would not trade")
    // It is refused before anything is asked of the server or written down.
    expect(await documents()).toEqual(before)
    await money()
    expect((await invoke("bot_move", { commit: BEFORE }, asker)).ok).toBe(true)
    // Settings that nobody can read hold up no move: the way back may be what helps.
    await changeBotRelease(tools.store, OWNER, () => release)
    await tools.store.write("bot/owner/real/control.json", "{")
    expect((await readBotControl(tools.store, REAL)).problem).toBe("damaged")
    expect((await invoke("bot_move", { commit: BEFORE }, asker)).ok).toBe(true)
  })

  it("gives no new strategy with a move to a bot whose plan has changed since", async () => {
    const [CURRENT, READY] = ["b".repeat(40), "c".repeat(40)]
    const PICK = "learned-odds@4"
    await changeBotRelease(tools.store, OWNER, () => ({
      checkedTs: NOW,
      current: { commit: CURRENT, ts: NOW - 2_000 },
      ready: {
        ...{ commit: READY, ts: NOW - 1_000, readyTs: NOW },
        ...{ changes: ["A change"], count: 1 },
      },
      previous: null,
      strategies: { [CURRENT]: [], [READY]: [PICK] },
      move: null,
      problem: null,
    }))
    const status = async () => {
      const read = await invoke("bot_status", { bot: "real" }, asker)
      if (!read.ok || read.value.kind !== "done")
        throw new Error(`No status: ${JSON.stringify(read)}`)
      return read.value.value as {
        planName: string
        versions: { trades: string; problem: string | null; lastMove: unknown }
      }
    }
    const planName = async () => (await status()).planName
    expect((await status()).versions.lastMove).toBe(null)
    const onPlan = { real: await planName() }
    expect(onPlan).toEqual({ real: "none" })
    const move = { commit: READY, real: PICK }
    expect((await assign("real", on(OTHER))).ok).toBe(true)
    expect(await invoke("bot_move", { ...move, onPlan }, asker)).toMatchObject({
      ok: false,
      status: 409,
      refusal: { reason: "plan_changed" },
    })
    const named = { real: await planName() }
    expect(
      (await invoke("bot_move", { ...move, onPlan: named }, asker)).ok
    ).toBe(true)
    expect((await readBotRelease(tools.store, OWNER))?.move).toMatchObject({
      strategies: { paper: null, real: PICK },
      onPlan: named,
    })
    const asked = {
      ...{ commit: READY, strategies: { paper: null, real: PICK } },
      askedAt: new Date(NOW).toISOString(),
    }
    expect((await status()).versions).toMatchObject({
      trades: CURRENT,
      lastMove: { ...asked, state: "asked", isUnderWay: true, problem: null },
    })
    // The bot's server ends the move, and the bot keeps a plan that is newer still.
    const problem = "It was not assigned, because its strategies have changed."
    await changeBotRelease(tools.store, OWNER, (saved) => {
      if (!saved?.move) throw new Error("No move was asked for.")
      const move = { ...saved.move, state: "moving" as const }
      const end = { ok: true, problem }
      return afterMove({ ...saved, move }, move.id, end, NOW)
    })
    expect((await status()).versions).toMatchObject({
      ...{ trades: READY, problem: null },
      lastMove: { ...asked, state: "done", isUnderWay: false, problem },
    })
  })

  it("does not call a move under way that the bot's server never picked up", async () => {
    const commit = "c".repeat(40)
    const askedTs = NOW - MOVE_ASK_MS - 1
    await changeBotRelease(tools.store, OWNER, () => ({
      checkedTs: NOW,
      current: { commit: "b".repeat(40), ts: NOW - 2_000 },
      ...{ ready: null, previous: null, strategies: {}, problem: null },
      move: {
        ...{ id: "late", commit, strategies: { paper: null, real: null } },
        ...{ askedTs, state: "asked", ts: askedTs, problem: null },
      },
    }))
    expect(await invoke("bot_status", { bot: "real" }, asker)).toMatchObject({
      value: {
        value: {
          versions: { lastMove: { commit, state: "asked", isUnderWay: false } },
        },
      },
    })
  })

  it("starts with the strategy it falls back on", async () => {
    const start = { bot: "real", minutes: null }
    expect((await invoke("bot_start", start, asker)).ok).toBe(true)
    expect(await control(REAL)).toMatchObject({ enabled: true })
  })
})

it("tries any strategy on paper", async () => {
  const other = { bot: "paper", strategy: "version:learned-odds@1" }
  expect((await invoke("bot_assign_strategy", other, asker)).ok).toBe(true)
})

describe("a stop while the commands of a bot cannot be read", () => {
  const damage = (path: string) => tools.store.write(path, "{")
  const stored = (owner: typeof PAPER | typeof REAL) =>
    readBotControl(tools.store, owner)

  it("stops the bot with real money, and replaces them with ones that say off", async () => {
    await damage("bot/owner/real/control.json")
    // Every other change would rest on a guess.
    expect(
      await invoke("bot_set_limits", { bot: "real", limits: {} }, asker)
    ).toMatchObject({ ok: false, status: 409 })
    const done = await card("bot_stop", { bot: "real" }, REAL)
    // Nobody can tell what it sells.
    expect(done.said).not.toHaveProperty("What it holds")
    expect(await stored(REAL)).toMatchObject({
      problem: null,
      control: { enabled: false },
    })
  })

  it("says what it holds where only the status cannot be read", async () => {
    const read = tools.store.read
    tools.store.read = (name) =>
      name === "bot/owner/status.json"
        ? Promise.reject(new Error("no answer"))
        : read(name)
    // The setting stays as it is stored, whatever the bot says of itself.
    const plain = await card("bot_stop", { bot: "paper" })
    expect(plain.said).toHaveProperty("What it holds")
    // Whether a choice about selling would be taken, nobody can tell.
    const chosen = await card("bot_stop", { bot: "paper", sells: true })
    expect(chosen.said).not.toHaveProperty("What it holds")
    expect(await stored(PAPER)).toMatchObject({
      control: { enabled: false, flattenOnStop: false },
    })
  })

  it("takes a choice about selling on paper, which the stop drops", async () => {
    await damage("bot/owner/control.json")
    await card("bot_stop", { bot: "paper", sells: true })
    expect(await stored(PAPER)).toMatchObject({
      problem: null,
      control: { enabled: false },
    })
  })

  it("has no choice about selling with real money all the same", async () => {
    await damage("bot/owner/real/control.json")
    expect(
      await invoke("bot_stop", { bot: "real", sells: true }, asker)
    ).toMatchObject({ ok: false, status: 400 })
  })
})
