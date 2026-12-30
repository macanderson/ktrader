/**
 * "Move both bots" puts a newer bot in charge of a run that the older one started.
 * That run goes on with its old sizes until the owner starts the next one. The
 * numbers are made up: a trade is 2% of $1,000, and a contract at 50 cents costs
 * 51.75 cents with its fee. So the old way buys 38 of them and the new way 38.64.
 */
import type { BotMoney, BotPlan, Rule, SizeChoices } from "@ktrader/core"
import {
  CONTRACT,
  DEFAULT_MONEY,
  DOLLAR,
  NEW_RUN_SIZES,
  PAPER_LIMITS,
} from "@ktrader/core"
import { describe, expect, it } from "vitest"

import { bench, frozen, market, OPEN, ruleWith, TICK_MS } from "./testing/bench"
import type { Bench } from "./testing/bench"

const MINUTE = 60_000
const STATE = "bot/owner/state.json"
const RULE = ruleWith({ order: { kind: "take", maxSlippage: 0 } })
const TWO_PERCENT: BotMoney = {
  ...DEFAULT_MONEY,
  sizing: { kind: "percent", percent: 2 },
}
const DOLLARS = ruleWith({ size: { kind: "dollars", dollars: 25 } })
/** What the older bot called that rule: it left out how a size in dollars is counted. `size-choices.test.ts` holds both names. */
const DOLLARS_NAMES = {
  checksum: "r1-16cfc5e7c8217d13d61cd3e4faa8",
  behaviour: "r2-1478263b56ebbd05426c09c36cc2",
}
/** Half of the Kelly stake. At odds of 60% it is $85.49 of $1,000 for a contract that costs 51.75 cents. */
const HALF_KELLY: BotMoney = {
  ...DEFAULT_MONEY,
  sizing: { kind: "kelly", fraction: 0.5 },
  minTrade: 0,
  maxTrade: null,
  edge: { follows: false, priorOrders: 0, halfLifeDays: 30 },
}
/** What the bots before `oneStake` wrote into every run that they started. */
const BEFORE_ONE_STAKE: SizeChoices = { ...NEW_RUN_SIZES, oneStake: undefined }
const [FIRST, SECOND, THIRD] = [0, 1, 2].map((window) =>
  market({
    ticker: `TEST-${window + 1}`,
    openTs: OPEN + window * 15 * MINUTE,
    closeTs: OPEN + (window + 1) * 15 * MINUTE,
  })
) as [
  ReturnType<typeof market>,
  ReturnType<typeof market>,
  ReturnType<typeof market>,
]

/** Changes the state document, as another version of the bot would have left it. */
async function changeState(
  { store }: Bench,
  change: (state: {
    run: Record<string, unknown>
    account: { start: number; cash: number }
  }) => void
): Promise<void> {
  const saved = (await store.read(STATE))!
  const state = JSON.parse(new TextDecoder().decode(saved.body)) as Parameters<
    typeof change
  >[0]
  change(state)
  await store.write(STATE, JSON.stringify(state))
}

/** Prices for one window, until the bot has bought there. The contracts of its order. */
async function buys(
  desk: Bench,
  { ticker }: { ticker: string },
  offered = 50_000
) {
  const before = (await desk.signals()).length
  desk.setOdds(ticker, 0.6)
  for (let looks = 0; looks < 20; looks++) {
    desk.quote(ticker, 48, 50, offered)
    await desk.run(TICK_MS)
  }
  return (await desk.signals())
    .slice(before)
    .flatMap(({ line }) =>
      line.kind === "signal" && line.order !== null
        ? [line.order.qty / CONTRACT]
        : []
    )
}

/**
 * A run that has bought in its first window, left by a bot from before there were size
 * choices. A newer bot goes on with it in the second window.
 *
 * @param left What the older bot left differently: a run that counts, a set in place of the rule, the cash of the account, the names of the rule, or the choices that it knew.
 */
async function movedInMidRun(
  rule: Rule = RULE,
  money: BotMoney | null = TWO_PERCENT,
  {
    counts = false,
    set,
    cash,
    ...written
  }: {
    counts?: boolean
    set?: BotPlan
    cash?: number
    checksum?: string
    behaviour?: string
    sizes?: SizeChoices
  } = {}
) {
  const desk = bench()
  const old = desk.trader("old")
  desk.list(FIRST, SECOND, THIRD)
  await desk.arm(rule, {
    money,
    limits: PAPER_LIMITS,
    armedUntil: null,
    ...(counts && { plan: frozen(rule) }),
    ...(set && { plan: set }),
  })
  await buys(desk, FIRST)
  old.leave()
  await desk.run(5_000)
  desk.kill(old)
  await changeState(desk, ({ run, account }) => {
    delete run.sizes
    Object.assign(run, written)
    if (cash === undefined) return
    // An account that was opened with less.
    account.start += cash - account.cash
    account.cash = cash
  })
  const { runId } = (await desk.status())!
  if (counts && written.checksum)
    await desk.control({
      plan: { kind: "rule", rule, counted: true, checksum: written.checksum },
    })
  desk.trader("new")
  desk.list(FIRST, SECOND, THIRD)
  await desk.run(SECOND.openTs - desk.now + MINUTE)
  return { desk, runId }
}

describe("a run that an older bot started", () => {
  it("goes on with whole contracts, and the status says so", async () => {
    const { desk, runId } = await movedInMidRun()
    expect(await buys(desk, SECOND)).toEqual([38])
    expect(await desk.status()).toMatchObject({
      runId,
      state: "running",
      oldSizes: true,
      edge: { follows: false },
    })
  })

  it("asks for its whole stake, however little the book offers", async () => {
    const { desk } = await movedInMidRun()
    expect(await buys(desk, SECOND, 5)).toEqual([38])
  })

  it("goes on with a rule that names its size in dollars, under the names that the older bot froze", async () => {
    // A contract with its fee fits 48.3 times into $25.
    const { desk, runId } = await movedInMidRun(DOLLARS, null, DOLLARS_NAMES)
    expect(await buys(desk, SECOND)).toEqual([48])
    expect(await desk.status()).toMatchObject({
      runId,
      state: "running",
      problem: null,
      oldSizes: true,
    })
  })

  // What the bot of 29 December 2026 does with these was read from runs of its code.
  it.each<{
    name: string
    rule: Rule
    money: BotMoney | null
    left: Parameters<typeof movedInMidRun>[2]
    /** What the status says. A run that counts goes on with the contracts in its rule in every version. */
    oldSizes?: true
  }>([
    {
      name: "78 contracts by the money settings, with $0.235",
      rule: RULE,
      money: {
        ...DEFAULT_MONEY,
        sizing: { kind: "contracts", contracts: 78 },
      },
      left: { cash: 235_000 },
      oldSizes: true,
    },
    {
      name: "10 contracts in the rule, with $3",
      rule: ruleWith({ size: { kind: "contracts", contracts: 10 } }),
      money: null,
      left: { cash: 3 * DOLLAR },
      oldSizes: true,
    },
    {
      name: "10 contracts in the rule of a run that counts, with $3",
      rule: ruleWith({ size: { kind: "contracts", contracts: 10 } }),
      money: null,
      left: { cash: 3 * DOLLAR, counts: true },
    },
    {
      name: "$25 in the rule of a run that counts, with $3",
      rule: DOLLARS,
      money: null,
      left: { cash: 3 * DOLLAR, counts: true, ...DOLLARS_NAMES },
      oldSizes: true,
    },
  ])(
    "buys no part of an order that the cash does not cover: $name",
    async ({ rule, money, left, oldSizes }) => {
      const { desk, runId } = await movedInMidRun(rule, money, left)
      const before = (await desk.signals()).length
      expect(await buys(desk, SECOND)).toEqual([])
      expect(
        (await desk.signals())
          .slice(before)
          .flatMap(({ line }) => (line.kind === "signal" ? [line.refused] : []))
      ).toEqual([
        expect.stringMatching(
          /^\$(0\.23|3\.00) in cash does not cover this order/
        ),
      ])
      const status = (await desk.status())!
      expect(status).toMatchObject({ runId, state: "running" })
      expect(status.oldSizes).toBe(oldSizes)
    }
  )

  it("gives way to a run with the new sizes when the owner stops the bot and starts it again", async () => {
    const { desk, runId } = await movedInMidRun()
    await desk.control({ enabled: false })
    await desk.run(6_000)
    await desk.arm(RULE, {
      money: TWO_PERCENT,
      limits: PAPER_LIMITS,
      armedUntil: null,
    })
    await desk.run(6_000)
    // The fee of the first trade is gone, so it is 2% of $999.34.
    expect(await buys(desk, SECOND)).toEqual([38.62])
    const status = (await desk.status())!
    expect(status.runId).not.toBe(runId)
    expect(status.oldSizes).toBeUndefined()
  })
})

describe("a run from before several strategies shared one stake", () => {
  /** Two strategies that buy the same side of one market, each with a whole stake. */
  const set: BotPlan = {
    kind: "set",
    legs: ["x", "y"].map((id) => ({
      id,
      rule: RULE,
      markets: [{ series: FIRST.seriesTicker, share: 1 }],
    })),
  }

  it("goes on with a stake for each strategy, and the status says so", async () => {
    const left = { set, sizes: BEFORE_ONE_STAKE }
    const { desk, runId } = await movedInMidRun(RULE, HALF_KELLY, left)
    const [first, second] = await buys(desk, SECOND)
    expect(first).toBeGreaterThan(100)
    expect(second).toBe(first)
    expect(await desk.status()).toMatchObject({ runId, oldSizes: true })
  })

  it("shares one stake when its start chose that", async () => {
    const left = { set, sizes: NEW_RUN_SIZES }
    const { desk, runId } = await movedInMidRun(RULE, HALF_KELLY, left)
    const [first = 0, second = 0] = await buys(desk, SECOND)
    expect(first).toBeGreaterThan(100)
    expect(second).toBeLessThan(first / 10)
    const status = (await desk.status())!
    expect(status.runId).toBe(runId)
    expect(status.oldSizes).toBeUndefined()
  })

  it("is no old run when it trades one strategy, whose stake is the same", async () => {
    const bought = async (sizes: SizeChoices) => {
      const { desk, runId } = await movedInMidRun(RULE, HALF_KELLY, { sizes })
      const orders = await buys(desk, SECOND)
      const status = (await desk.status())!
      expect(status).toMatchObject({ runId, state: "running" })
      expect(status.oldSizes).toBeUndefined()
      return orders
    }
    const orders = await bought(BEFORE_ONE_STAKE)
    expect(orders).toHaveLength(1)
    expect(orders).toEqual(await bought(NEW_RUN_SIZES))
  })
})

describe("a run that this bot started", () => {
  it("buys hundredths of a contract, and no more than the book offers", async () => {
    const desk = bench()
    desk.trader("new")
    desk.list(FIRST, SECOND, THIRD)
    await desk.arm(RULE, {
      money: TWO_PERCENT,
      limits: PAPER_LIMITS,
      armedUntil: null,
    })
    expect(await buys(desk, FIRST)).toEqual([38.64])
    await desk.run(SECOND.openTs - desk.now + MINUTE)
    expect(await buys(desk, SECOND, 5)).toEqual([5])
  })
})
