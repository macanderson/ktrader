import type {
  BotControl,
  BotPlan,
  BotStatus,
  BotStatusDetails,
} from "@ktrader/core"
import { DEFAULT_LIMITS, planFor } from "@ktrader/core"
import type { PaperRecord } from "@ktrader/core/go-live/paper-record"
import {
  countMarket,
  openPaperRecord,
  summaryOf,
} from "@ktrader/core/go-live/paper-record"
import {
  PAPER_RUN_LIMITS,
  PAPER_RUN_PLAN,
  paperRunMoney,
} from "@ktrader/core/go-live/paper-run"
import { DEFAULT_MONEY } from "@ktrader/core/money"
import type { LegStatus, PlanLeg } from "@ktrader/core/plan-legs"
import { LADDER_ABOVE_98 } from "@ktrader/core/rules/ladder-above-98"
import { EVERY_MINUTE } from "@ktrader/core/rules/learned-odds"
import {
  bodyHash,
  STRATEGY_VERSIONS,
  versionName,
} from "@ktrader/core/strategy/catalog"
import { describe, expect, it } from "vitest"

import type { BotReading } from "./api"
import type { SetLeg } from "./plan-set"
import {
  coinsOf,
  endsPaperRunWords,
  legName,
  madeWords,
  OLD_FOR_SETS,
  planEditLines,
  planEditWords,
  runningLeg,
  runsSet,
  sentName,
  setName,
  shareWords,
  stakeWords,
} from "./plan-words"
import { readingOf } from "./reading"
import { doneWords } from "./store"
import { commandWords } from "./words"

const [VERSION] = STRATEGY_VERSIONS
if (VERSION === undefined) throw new Error("The catalog is empty.")

const leg = (id: string, ...series: string[]): PlanLeg => ({
  id,
  rule: VERSION.rule,
  markets: series.map((one) => ({ series: one, share: 1 })),
})

describe("the words for a plan of several strategies", () => {
  it("names a version of the catalog and a rule of the owner's own", () => {
    expect(legName(VERSION.rule)).toBe(versionName(VERSION))
    const own = { ...EVERY_MINUTE, maxEntries: 7 }
    expect(legName(own)).toBe("A rule of your own")
  })

  it("writes a share in percent", () => {
    expect(shareWords(1)).toBe("100%")
    expect(shareWords(0.5)).toBe("50%")
    expect(shareWords(0.125)).toBe("12.5%")
    expect(shareWords(1 / 3)).toBe("33.3%")
    expect(shareWords(2)).toBe("200%")
  })

  it("lists what strategies trade, each thing once", () => {
    expect(coinsOf([leg("s1", "KXBTC15M")])).toBe("Bitcoin")
    expect(coinsOf([leg("s1", "KXBTC15M", "KXETH15M")])).toBe(
      "Bitcoin and Ethereum"
    )
    expect(
      coinsOf([
        leg("s1", "KXBTC15M", "KXETH15M", "KXSOL15M"),
        leg("s2", "KXBTC15M"),
      ])
    ).toBe("Bitcoin, Ethereum, and Solana")
    expect(coinsOf([leg("s1", "SOMETHING")])).toBe("SOMETHING")
  })

  it("tells the part of the hour that a ladder rule trades from the 15-minute windows of its coin", () => {
    const ladder = { ...leg("s2", "KXBTCD"), rule: LADDER_ABOVE_98 }
    const hourly = "Bitcoin (hourly levels, last 15 minutes)"
    expect(coinsOf([leg("s1", "KXBTC15M"), ladder])).toBe(
      `Bitcoin and ${hourly}`
    )
    expect(setName([ladder])).toBe(
      `Hourly levels above 98¢ 1: once an hour on ${hourly}`
    )
    // A bot names the rule of a run by its hash alone. One that is not in the catalog is not known here.
    expect(coinsOf([{ ...ladder, rule: null }])).toBe("Bitcoin (hourly levels)")
  })

  it("says in one line what the whole plan trades", () => {
    expect(setName([])).toBe("No strategy")
    expect(setName([leg("s1", "KXBTC15M", "KXETH15M")])).toBe(
      `${versionName(VERSION)} on Bitcoin and Ethereum`
    )
    expect(setName([leg("s1", "KXBTC15M"), leg("s2", "KXETH15M")])).toBe(
      "2 strategies"
    )
  })
})

const NOW = Date.UTC(2026, 11, 28, 19, 22, 30)

/** A strategy as a command names it: a version of the catalog on one coin. */
const sent = (id: string, series: string, strategy?: string): SetLeg => ({
  id,
  strategy: strategy ?? `version:${VERSION.id}`,
  markets: [{ series, share: 0.5 }],
})

/** The page's reading of a bot that has not reported, with this plan in its commands. */
const reading = (plan: BotPlan, changes: Partial<BotReading>): BotReading => ({
  ...readingOf({
    sample: null,
    now: NOW,
    storage: "blob",
    commit: null,
    control: {
      revision: 1,
      updatedTs: NOW,
      enabled: false,
      mode: "paper",
      plan,
      limits: DEFAULT_LIMITS,
      money: null,
      armedTs: 0,
      armedUntil: 0,
      flattenOnStop: false,
      clearedOrders: [],
    },
    controlProblem: null,
    status: null,
    statusUnreachable: false,
  }),
  ...changes,
})

describe("the words for a command that assigns several strategies", () => {
  it("names what was assigned, with its coins", () => {
    expect(sentName([])).toBe("no strategy")
    expect(sentName([sent("btc", "KXBTC15M")])).toBe(
      `${versionName(VERSION)} on Bitcoin`
    )
    expect(sentName([sent("btc", "KXBTC15M", "plan:r1-abc")])).toBe(
      "a rule of your own on Bitcoin"
    )
    expect(
      sentName([
        sent("btc", "KXBTC15M"),
        sent("eth", "KXETH15M"),
        sent("sol", "KXSOL15M"),
        // A second strategy on a coin names the coin once.
        sent("btc2", "KXBTC15M"),
      ])
    ).toBe("4 strategies on Bitcoin, Ethereum, and Solana")
  })

  it("tells Bitcoin's hourly levels from its 15-minute windows", () => {
    expect(
      sentName([
        sent("btc", "KXBTC15M"),
        sent("hourly", "KXBTCD", "version:ladder-above-98@1"),
      ])
    ).toBe(
      "2 strategies on Bitcoin and Bitcoin (hourly levels, last 15 minutes)"
    )
    expect(sentName([sent("hourly", "KXBTCD", "plan:r1-abc")])).toBe(
      "a rule of your own on Bitcoin (hourly levels)"
    )
  })

  it("is a line of the list of commands", () => {
    const legs = [sent("btc", "KXBTC15M"), sent("eth", "KXETH15M")]
    expect(
      commandWords({
        id: "a",
        ts: NOW,
        userId: "owner",
        command: { kind: "assign_set", legs },
        outcome: { kind: "done", ts: NOW, revision: 3 },
      })
    ).toEqual({
      title: "Assign 2 strategies on Bitcoin and Ethereum",
      detail: "Written to the bot's commands.",
    })
  })

  it("says what was assigned and when the bot trades it", () => {
    const legs = [sent("btc", "KXBTC15M"), sent("eth", "KXETH15M")]
    const command = { kind: "assign_set", legs } as const
    const words = (plan: BotPlan, changes: Partial<BotReading> = {}) =>
      doneWords(command, {
        reading: reading(plan, changes),
        entry: {
          id: "1",
          ts: NOW,
          userId: "owner",
          command,
          outcome: { kind: "done", ts: NOW, revision: 1 },
        },
        logged: true,
        commands: { state: "ready", entries: [] },
      })
    const set: BotPlan = {
      kind: "set",
      legs: [leg("btc", "KXBTC15M"), leg("eth", "KXETH15M")],
    }
    expect(words(set)).toBe(
      "2 strategies are assigned. The next start trades them."
    )
    expect(words(set, { permission: { ok: true } })).toBe(
      "2 strategies are assigned. The bot changes over within seconds."
    )
    // One strategy with the whole stake on Bitcoin was assigned as a plan with one rule.
    expect(words(planFor(VERSION.rule))).toBe(
      `${versionName(VERSION)} is assigned. The next start trades it.`
    )
    // And one strategy with a share of its own is still one strategy, named with its coin.
    expect(words({ kind: "set", legs: [leg("btc", "KXBTC15M")] })).toBe(
      `${versionName(VERSION)} on Bitcoin is assigned. The next start trades it.`
    )
  })

  it("tells an older bot's owner what to do", () => {
    expect(OLD_FOR_SETS).toContain("Update the bot on its server")
  })
})

describe("what the bot says of a strategy of the plan", () => {
  const told = (id: string, rule = VERSION.rule): LegStatus => ({
    id,
    strategy: bodyHash(rule),
    markets: [{ series: "KXBTC15M", share: 1 }],
    pnl: 1_000_000,
    fees: 50_000,
    edge: null,
  })
  const other = { ...EVERY_MINUTE, maxEntries: 7 }

  it("is the status of the strategy with that name and that rule", () => {
    const running = [told("btc"), told("eth")]
    expect(runningLeg(leg("eth", "KXETH15M"), running)).toBe(running[1])
    expect(runningLeg(leg("sol", "KXSOL15M"), running)).toBe(null)
    // Another rule under the same name is another strategy.
    expect(runningLeg(leg("btc", "KXBTC15M"), [told("btc", other)])).toBe(null)
    expect(runningLeg(leg("btc", "KXBTC15M"), [])).toBe(null)
  })

  it("knows when a run trades the plan as it is", () => {
    const legs = [leg("btc", "KXBTC15M"), leg("eth", "KXETH15M")]
    const eth = {
      ...told("eth"),
      markets: [{ series: "KXETH15M", share: 1 }],
    }
    expect(runsSet(legs, [told("btc"), eth])).toBe(true)
    // Another order, another share, another coin, another rule, or a strategy more or less.
    expect(runsSet(legs, [eth, told("btc")])).toBe(false)
    expect(
      runsSet(legs, [
        { ...told("btc"), markets: [{ series: "KXBTC15M", share: 0.4 }] },
        eth,
      ])
    ).toBe(false)
    // A part that grows is another share than one that only falls.
    expect(
      runsSet(legs, [
        {
          ...told("btc"),
          markets: [{ series: "KXBTC15M", share: 1, grows: true }],
        },
        eth,
      ])
    ).toBe(false)
    expect(runsSet(legs, [told("btc"), told("eth")])).toBe(false)
    expect(runsSet(legs, [told("btc", other), eth])).toBe(false)
    expect(runsSet(legs, [told("btc")])).toBe(false)
    expect(runsSet(legs, [told("btc"), eth, told("sol")])).toBe(false)
  })
})

describe("what a strategy made", () => {
  it("says made or lost in words, with the fees", () => {
    expect(madeWords(0, 0)).toBe("No result yet")
    expect(madeWords(1_230_000, 100_000)).toBe("Made $1.23 after $0.10 in fees")
    expect(madeWords(-500_000, 100_000)).toBe("Lost $0.50 after $0.10 in fees")
    expect(madeWords(2_000_000, 0)).toBe("Made $2.00")
    expect(madeWords(0, 70_000)).toBe("Made nothing after $0.07 in fees")
    // A hundredth of a contract makes less than a cent.
    expect(madeWords(-3_000, 1_000)).toBe(
      "Lost under 1¢ after under 1¢ in fees"
    )
  })
})

describe("what a change of the strategies will do", () => {
  const RULE_SIZE = "the size that is written in the rule"
  const SETTINGS = "your trading settings"
  const ONE_STAKE = "share one stake there"

  it("says where the share is taken from, and when the bot changes over", () => {
    expect(
      planEditWords({ sizedBy: "edge", trades: true, paperRunEnds: null })
    ).toEqual([
      "Each strategy trades one coin with its own orders. The page shows what each one made and how much of its edge arrived.",
      "The share is taken of what your trading settings stake on one trade: at 50% a trade is half as large. The shares can add up to more or less than 100%.",
      "Strategies that buy the same side of one market share one stake there, because one result pays or takes them all.",
      "The bot changes over within seconds. Each strategy goes on with what it holds, and what a removed strategy holds stays open until its result.",
    ])
    const byRule = planEditWords({
      sizedBy: "rule",
      trades: false,
      paperRunEnds: null,
    })
    expect(byRule).toHaveLength(3)
    expect(byRule[1]).toContain(RULE_SIZE)
    expect(byRule[2]).toBe("The next start trades them.")
  })

  it("says that strategies share one stake only where the bot sizes by the edge", () => {
    // A fixed size is for each order, so what others hold does not count.
    const fixed = planEditWords({
      sizedBy: "settings",
      trades: true,
      paperRunEnds: null,
    }).join(" ")
    expect(fixed).toContain(SETTINGS)
    expect(fixed).not.toContain(ONE_STAKE)
  })

  it("reads off the bot what sizes a trade and whether it trades now", () => {
    const plan: BotPlan = { kind: "set", legs: [leg("btc", "KXBTC15M")] }
    // No trading settings, and no permission: the size in the rule counts, and a start comes first.
    const off = planEditLines(reading(plan, {}))
    expect(off[1]).toContain(RULE_SIZE)
    expect(off.at(-1)).toBe("The next start trades them.")
    // Another place on the page may say that in its own words.
    const own = "It waits for you."
    expect(planEditLines(reading(plan, {}), own)).toEqual([
      ...off.slice(0, -1),
      own,
    ])
    const from = reading(plan, { permission: { ok: true } })
    const lines = (control: Partial<BotControl>): string[] =>
      planEditLines({ ...from, control: { ...from.control, ...control } })
    // With trading settings and a permission that holds.
    const on = lines({
      money: { ...DEFAULT_MONEY, sizing: { kind: "kelly", fraction: 0.5 } },
    })
    expect(on[1]).toContain(SETTINGS)
    expect(on[2]).toContain(ONE_STAKE)
    expect(on.at(-1)).toContain("The bot changes over within seconds.")
    expect(planEditLines(from, own).join(" ")).not.toContain(own)
    const fixed = lines({
      money: { ...DEFAULT_MONEY, sizing: { kind: "percent", percent: 5 } },
    })
    expect(fixed[1]).toContain(SETTINGS)
    expect(fixed.join(" ")).not.toContain(ONE_STAKE)
    // The demo exchange never uses them.
    expect(lines({ mode: "demo", money: DEFAULT_MONEY })[1]).toContain(
      RULE_SIZE
    )
    // The paper run ends with the change, and the account that opens then has trading settings.
    const run = lines({
      plan: PAPER_RUN_PLAN,
      limits: PAPER_RUN_LIMITS,
      money: paperRunMoney(NOW - 86_400_000),
    })
    expect(run[1]).toContain(SETTINGS)
    expect(run.at(-1)).toBe(
      "This ends the paper run, which cannot be taken up again, and opens a new paper account with $100 and the standard trading settings. The trade record stays."
    )
  })
})

describe("what the end of the paper run leaves", () => {
  const START = NOW - 86_400_000
  /** The last sentence, for a bot that has reported this. Null for one that has not reported. */
  const leaves = (status: Partial<BotStatus & BotStatusDetails> | null) => {
    const { control } = reading(PAPER_RUN_PLAN, {})
    const words = endsPaperRunWords({
      control: { ...control, money: paperRunMoney(START) },
      status: status && ({ mode: "paper", ...status } as BotStatus),
    })
    return words?.split("standard trading settings. ")[1]
  }
  const nothing = openPaperRecord(START)
  const counted = countMarket(nothing, {
    ts: NOW,
    closeTs: NOW,
    orders: 3,
    qty: 30_000,
    pnl: 1_250_000,
  })
  const of = (record: PaperRecord) => ({
    paperOpenedTs: START,
    paperRecord: summaryOf(record),
  })

  it("is its result too, where the bot keeps it", () => {
    expect(leaves({ ...of(counted), endedPaperRuns: [] })).toBe(
      "The result of the run and the trade record stay under History."
    )
  })

  it("is the trade record alone where an older bot forgets what it counted", () => {
    expect(leaves(of(counted))).toBe(
      "The trade record stays. The count and the verdicts of the run go, because this version of the bot does not keep them."
    )
  })

  it("is the trade record where nothing was counted yet or nobody knows", () => {
    const record = "The trade record stays."
    expect(leaves({ ...of(nothing), endedPaperRuns: [] })).toBe(record)
    expect(leaves(of(nothing))).toBe(record)
    // Its account is not open yet.
    expect(leaves({ ...of(counted), paperOpenedTs: 0 })).toBe(record)
    expect(leaves(null)).toBe(record)
  })

  it("is not asked while no paper run is on", () => {
    const { control } = reading({ kind: "set", legs: [] }, {})
    expect(endsPaperRunWords({ control, status: null })).toBeNull()
  })
})

describe("the share of a coin in words", () => {
  const market = { series: "KXETH15M", share: 0.25, grows: true as const }
  const told = (share: number, follows = true): LegStatus => ({
    id: "eth",
    strategy: "body",
    markets: [market],
    pnl: 0,
    fees: 0,
    edge: {
      share,
      measured: share,
      orders: 3,
      contracts: 3,
      expected: 1,
      made: 1,
      follows,
      sentence: "",
    },
  })

  it("says where a part that grows began, and where it is now", () => {
    expect(stakeWords(market)).toBe("25% of the stake to start")
    expect(stakeWords(market, told(0.44))).toBe("Stake now 44%, began at 25%")
    expect(stakeWords(market, told(1))).toBe("Stake now 100%, began at 25%")
    expect(stakeWords(market, told(0))).toBe("Stake now nothing, began at 25%")
    // While the stakes do not follow, it stays where it began.
    expect(stakeWords(market, told(0.9, false))).toBe(
      "Stake now 25%, began at 25%"
    )
    // A run that trades another share says nothing about this one.
    expect(stakeWords({ ...market, share: 0.5 }, told(0.9))).toBe(
      "50% of the stake to start"
    )
  })

  it("says the share alone of a part that does not grow", () => {
    expect(stakeWords({ series: "KXETH15M", share: 0.25 })).toBe(
      "25% of the stake"
    )
    expect(stakeWords({ ...market, share: 2 }, told(1))).toBe(
      "200% of the stake"
    )
  })
})
