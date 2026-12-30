/** What a yes to a start really stores, held against what the card said. */
import { MOST_STRATEGIES } from "@ktrader/capabilities/registry"
import { type BotControl, ruleChecksum } from "@ktrader/core"
import { PAPER_RUN, PAPER_RUN_LIMITS } from "@ktrader/core/go-live/paper-run"
import {
  DEFAULT_MONEY,
  PAPER_LIMITS,
  REAL_LIMITS,
  REAL_MONEY,
} from "@ktrader/core/money"
import { BEST_SETUPS } from "@ktrader/core/strategy/catalog"
import {
  changeBotControl,
  readBotControl,
  startPaperRun,
  stopBot,
  writeBotStatus,
} from "@ktrader/db"
import { beforeEach, describe, expect, it } from "vitest"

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

import { approve } from "./approve"
import { type Asker, invoke } from "./invoke"
import { limitNow } from "./plain"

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

/** @param owner Whose commands a yes hands back. */
async function card(
  name: string,
  input: object,
  owner: typeof PAPER | typeof REAL = PAPER
) {
  const answer = await invoke(name, input, asker)
  if (!answer.ok) throw new Error(answer.refusal.error)
  if (answer.value.kind !== "asked") throw new Error("It was not asked for.")
  const { id, summary, details } = answer.value.approval
  return {
    summary,
    said: Object.fromEntries(details.map((one) => [one.label, one.value])),
    yes: async () => {
      expect(await approve(id, "button", asker)).toMatchObject({
        value: { state: "done" },
      })
      return control(owner)
    },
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
  /** No order of it has a result yet. */
  const ENDS =
    "This ends the paper run, which cannot be taken up again, and opens a new paper account with $100 and the standard trading settings. The trade record stays."
  beforeEach(() => startPaperRun(tools.store, PAPER, NOW - 1_000, true))

  it("says that a start on a strategy ends the run, and what holds then", async () => {
    await stopBot(tools.store, PAPER, NOW - 500)
    const { said, yes } = await card("bot_start", { side: "paper" })
    expect(said["Paper run"]).toBe(ENDS)
    const after = await yes()
    expect(after.limits).toEqual(PAPER_LIMITS)
    expect(after.money?.bankroll).toBe(DEFAULT_MONEY.bankroll)
    expectSame(said, after)
  })

  it("says that another strategy ends the run, and names the frozen one", async () => {
    const { said, yes } = await card("bot_assign_strategy", {
      side: "paper",
      strategy: STRATEGY,
    })
    expect(said["Paper run"]).toBe(ENDS)
    expect(said["Strategy now"]).not.toBe(said.Strategy)
    expectSame(said, await yes())
  })

  it("goes on with the run in the same account", async () => {
    await stopBot(tools.store, PAPER, NOW - 500)
    const { summary, said, yes } = await card("bot_start_paper_run", {})
    expect(summary).toMatch(/goes on with the paper run/)
    expect(said).not.toHaveProperty("Paper account")
    expect((await yes()).money?.openedTs).toBe(NOW - 1_000)
  })

  it("begins a new run in place of an old one, and says so", async () => {
    await changeBotControl(tools.store, PAPER, NOW - 500, () => ({
      limits: { ...PAPER_RUN_LIMITS, maxDrawdown: 1_000_000 },
    }))
    const { said, yes } = await card("bot_start_paper_run", {})
    expect(said["Paper account"]).toBe(OPENS_PAPER_RUN)
    expect((await yes()).money).toMatchObject({
      bankroll: PAPER_RUN.bankroll,
      openedTs: NOW,
    })
  })

  it("asks for no other limits, because they are fixed", async () => {
    expect(
      await invoke(
        "bot_set_limits",
        { side: "paper", limits: { maxDailyLossDollars: 5 } },
        asker
      )
    ).toMatchObject({ refusal: { error: PAPER_RUN_LIMITS_FIXED } })
  })

  it("says that starting over ends the run", async () => {
    const { said, yes } = await card("bot_start_over", { strategy: STRATEGY })
    expect(said["Paper account"]).toBe(ENDS)
    expectSame(said, await yes())
  })

  it("says that several strategies end the run", async () => {
    const { said, yes } = await card("bot_assign_strategies", {
      side: "paper",
      strategies: SET,
    })
    expect(said["Paper run"]).toBe(ENDS)
    expectSame(said, await yes())
  })
})

describe("several strategies", () => {
  it("shows each with its coin, its share and whether the share grows, and stores that", async () => {
    const { said, yes } = await card("bot_assign_strategies", {
      side: "paper",
      strategies: SET,
    })
    expect(said["Trades 1"]).toBe("Bitcoin: 100% of the stake")
    expect(said["Trades 2"]).toBe(
      "Ethereum: 25% of the stake to start, then up or down with what it earns"
    )
    const { plan } = await yes()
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
      const { said, yes } = await card("bot_assign_strategies", {
        side: "paper",
        strategies,
      })
      expect(said[`Trades ${MOST_STRATEGIES}`], time).toContain("Ethereum")
      const { plan } = await yes()
      if (plan?.kind !== "set") throw new Error("No set was stored.")
      expect(plan.legs, time).toHaveLength(MOST_STRATEGIES)
    }
  })

  it("starts over on each setup exactly as bot_status hands it out", async () => {
    const read = await invoke("bot_status", { side: "paper" }, asker)
    if (!read.ok || read.value.kind !== "done") throw new Error("No status.")
    const { bestSetups } = read.value.value as {
      bestSetups: {
        setups: { name: string; inputOfBotStartOver: object }[]
      }
    }
    expect(bestSetups.setups.map(({ name }) => name)).toEqual(
      BEST_SETUPS.map(({ name }) => name)
    )
    for (const [index, setup] of BEST_SETUPS.entries()) {
      const { said, yes } = await card(
        "bot_start_over",
        bestSetups.setups[index]?.inputOfBotStartOver ?? {}
      )
      const after = await yes()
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
    const read = await invoke("bot_status", { side: "real" }, asker)
    if (!read.ok || read.value.kind !== "done") throw new Error("No status.")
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
      const { yes } = one
        ? await card("bot_assign_strategy", one, REAL)
        : await card("bot_assign_strategies", several ?? {}, REAL)
      expect(await yes()).toEqual({
        ...before,
        plan: planOfSetup(setup, NEWEST)?.plan,
        revision: Math.max(before.revision + 1, NOW),
        updatedTs: NOW,
      })
    }
  })

  it("reads the K scores of each setup, in the order of the card", async () => {
    const scoresOf = async (): Promise<object[]> => {
      const read = await invoke("bot_status", { side: "paper" }, asker)
      if (!read.ok || read.value.kind !== "done") throw new Error("No status.")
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
  })

  it("keeps what the bot has when it is sent back as bot_status shows it", async () => {
    await (
      await card("bot_assign_strategies", { side: "paper", strategies: SET })
    ).yes()
    const before = await control()
    const read = await invoke("bot_status", { side: "paper" }, asker)
    if (!read.ok || read.value.kind !== "done") throw new Error("No status.")
    const { trades } = read.value.value as {
      trades: { id: string; ref: string; markets: object[] }[]
    }
    const { yes } = await card("bot_assign_strategies", {
      side: "paper",
      strategies: trades.map(({ id, ref, markets }) => ({
        id,
        strategy: ref,
        markets,
      })),
    })
    expect((await yes()).plan).toEqual(before.plan)
  })

  it("refuses a coin that the rule was not made for", async () => {
    expect(
      await invoke(
        "bot_assign_strategies",
        {
          side: "paper",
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

  it("refuses a bot that is too old for it, before anybody is asked", async () => {
    await writeBotStatus(tools.store, PAPER, botStatus("paper"))
    expect(
      await invoke(
        "bot_assign_strategies",
        { side: "paper", strategies: SET },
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
  const { said, yes } = await card("bot_start", { side: "paper" })
  expect(said).not.toHaveProperty("Paper run")
  expectSame(said, await yes())
})

it("starts over with a new account, until the owner stops it", async () => {
  const { said, yes } = await card("bot_start_over", { strategy: STRATEGY })
  expect(said["Paper account"]).toMatch(/takes the place/)
  const after = await yes()
  expect(after).toMatchObject({ enabled: true, armedUntil: null })
  expectSame(said, after)
})
