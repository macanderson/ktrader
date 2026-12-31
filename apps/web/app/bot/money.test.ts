import {
  type BotControl,
  type BotStatus,
  type BotStatusDetails,
  DEFAULT_LIMITS,
} from "@ktrader/core"
import { DEFAULT_EDGE } from "@ktrader/core/edge-track"
import {
  DEFAULT_MONEY,
  type MoneySizing,
  PAPER_LIMITS,
  REAL_LIMITS,
  REAL_MONEY,
} from "@ktrader/core/money"
import { FAVORITES_PAY_MORE } from "@ktrader/core/rules/favorites"
import { EVERY_MINUTE } from "@ktrader/core/rules/learned-odds"
import { DOLLAR, MOST_CASH } from "@ktrader/core/units"
import { isLimits, isMoney } from "@ktrader/db/bot"
import { describe, expect, it } from "vitest"

import type { MoneySettings } from "./api"
import { limitTexts, SUMS_ONLY } from "./limits"
import {
  boundsSentence,
  hasBounds,
  hasMoveCash,
  boundWords,
  exampleWords,
  followsSentence,
  moneyProblem,
  type MoneyTexts,
  moneyTexts,
  needsMoveCash,
  needsShares,
  nextTrades,
  nextTradeWords,
  parseMoney,
  PRESET_NAMES,
  presetTexts,
  settingsNow,
  sizingSentence,
  sizingWords,
  worthLabel,
  worthOf,
} from "./money"

const { openedTs: _, ...USUAL } = DEFAULT_MONEY
const { openedTs: _real, ...REAL } = REAL_MONEY
const SIZINGS: MoneySizing[] = [
  { kind: "kelly", fraction: 0.29 },
  { kind: "percent", percent: 12.34 },
  { kind: "dollars", dollars: 75_500_000 },
  { kind: "contracts", contracts: 250 },
]
const form = (changes: Partial<MoneyTexts> = {}): MoneyTexts => ({
  ...moneyTexts(USUAL, PAPER_LIMITS),
  ...changes,
})
/** A bot from before there were shares of the account and a setting for the measured edge. */
const OLD = { mayBeShare: false }
const SHARE_PROBLEM =
  "Enter a share of the account from 0.01% to 100%, with at most 2 digits after the point."

describe("the trading settings as they are typed", () => {
  it.each(SIZINGS)("come back as they were for %j", (sizing) => {
    for (const maxTrade of [null, 300 * DOLLAR]) {
      const money: MoneySettings = { ...USUAL, sizing, maxTrade }
      const texts = moneyTexts(money, PAPER_LIMITS)
      // An older bot gets back exactly what it had.
      expect(parseMoney(texts, OLD)).toEqual({
        ok: true,
        money,
        limits: PAPER_LIMITS,
      })
      // A newer one gets the setting for the measured edge as the form showed it.
      expect(parseMoney(texts)).toEqual({
        ok: true,
        money: { ...money, edge: DEFAULT_EDGE },
        limits: PAPER_LIMITS,
      })
      expect(moneyProblem(money)).toBeNull()
      expect(moneyProblem({ ...money, edge: DEFAULT_EDGE })).toBeNull()
    }
  })

  it("name every field that is wrong", () => {
    const parsed = parseMoney(
      form({
        bankroll: "lots",
        amounts: { ...form().amounts, kelly: "0" },
        minTrade: "20",
        maxTrade: "10",
        limits: { ...form().limits, maxDailyLoss: "some" },
        priorOrders: "-1",
        halfLifeDays: "0",
      })
    )
    expect(parsed).toEqual({
      ok: false,
      problems: {
        bankroll: "Enter a number, such as 25 or 2.5.",
        amount: "Enter at least 0.01%.",
        maxTrade: "The largest trade is below the smallest one.",
        priorOrders: "Enter at least 0.",
        halfLifeDays: "Enter at least 1.",
        limits: { maxDailyLoss: "Enter a number, such as 25 or 2.5." },
      },
    })
    expect(parseMoney(form({ minTrade: "0", maxTrade: "" })).ok).toBe(true)
  })

  it("take every sum up to what can be counted exactly, and say how much that is", () => {
    const [most, more] = ["9,007,199,254.74", "9007199254.75"]
    const all = { bankroll: most, minTrade: most, maxTrade: most }
    const sizing = "dollars" as const
    const amounts = { ...form().amounts, dollars: most }
    expect(parseMoney(form({ ...all, sizing, amounts }))).toMatchObject({
      ok: true,
      money: {
        bankroll: MOST_CASH,
        minTrade: MOST_CASH,
        maxTrade: MOST_CASH,
        sizing: { kind: "dollars", dollars: MOST_CASH },
      },
    })
    const problem = "Enter at most $9,007,199,254.74."
    expect(
      parseMoney(
        form({
          bankroll: more,
          minTrade: more,
          maxTrade: more,
          sizing,
          amounts: { ...amounts, dollars: more },
        })
      )
    ).toMatchObject({
      ok: false,
      problems: {
        bankroll: problem,
        amount: problem,
        minTrade: problem,
        maxTrade: problem,
      },
    })
  })

  it("take as many contracts for each trade as every bot can read", () => {
    const sized = (contracts: string) =>
      parseMoney(
        form({ sizing: "contracts", amounts: { ...form().amounts, contracts } })
      )
    const most = sized("2,147,483,647")
    expect(most).toMatchObject({
      ok: true,
      money: { sizing: { kind: "contracts", contracts: 2_147_483_647 } },
    })
    expect(sized("2147483648")).toMatchObject({
      ok: false,
      problems: { amount: "Enter at most 2,147,483,647." },
    })
    // What the bot checks its commands with. One number that it does not take, and it can read none of them.
    expect(most.ok && isMoney({ ...most.money, openedTs: 1 })).toBe(true)
  })

  it.each([1, 100, 400_000, 500_000, 900_000_000, MOST_CASH / DOLLAR])(
    "can be saved as every preset fills them in for an account of $%d",
    (account) => {
      // A cap on the contracts in one order grows with the largest trade, where the bot reads sums only.
      const limits = limitTexts(DEFAULT_LIMITS)
      const typed = form({ bankroll: String(account), limits })
      for (const rules of [{}, OLD])
        for (const { name } of PRESET_NAMES) {
          const texts = presetTexts(name, typed, DEFAULT_LIMITS, rules)
          const saved = texts && parseMoney(texts, rules)
          expect(saved, name).toMatchObject({ ok: true })
          if (!saved?.ok) continue
          expect(isMoney({ ...saved.money, openedTs: 1 }), name).toBe(true)
          expect(isLimits(saved.limits), name).toBe(true)
        }
    }
  )

  it("take any share of the Kelly stake above nothing", () => {
    for (const [typed, fraction] of [
      ["0.01", 0.0001],
      ["100", 1],
      ["101", 1.01],
      ["250", 2.5],
    ] as const) {
      const sizing: MoneySizing = { kind: "kelly", fraction }
      expect(
        parseMoney(form({ amounts: { ...form().amounts, kelly: typed } }))
      ).toMatchObject({ ok: true, money: { sizing } })
      expect(moneyProblem({ ...USUAL, sizing })).toBeNull()
    }
    expect(sizingWords({ kind: "kelly", fraction: 2.5 }).note).toBe(
      "250% of the Kelly stake"
    )
    // A share of the account in each trade is all of the account at most.
    expect(
      parseMoney(
        form({
          sizing: "percent",
          amounts: { ...form().amounts, percent: "101" },
        })
      )
    ).toMatchObject({ ok: false, problems: { amount: "Enter at most 100%." } })
  })

  it("take a share of the account for the smallest trade, the largest trade, and a loss limit", () => {
    const texts = form({
      minTrade: "2%",
      maxTrade: " 10 % ",
      limits: { ...form().limits, maxDailyLoss: "20%", maxDrawdown: "12.5%" },
    })
    const parsed = parseMoney(texts)
    // A share takes the place of the sum of the same name, so that sum is not set.
    const money: MoneySettings = {
      ...USUAL,
      minTrade: 0,
      maxTrade: null,
      shares: {
        minTrade: 0.02,
        maxTrade: 0.1,
        maxDailyLoss: 0.2,
        maxDrawdown: 0.125,
      },
      edge: DEFAULT_EDGE,
    }
    const limits = { ...PAPER_LIMITS, maxDailyLoss: null, maxDrawdown: null }
    expect(parsed).toEqual({ ok: true, money, limits })
    expect(moneyProblem(money)).toBeNull()
    expect(needsShares(money)).toBe(true)
    // And the form shows them again as they were typed.
    expect(moneyTexts(money, limits)).toMatchObject({
      minTrade: "2%",
      maxTrade: "10%",
      limits: { maxDailyLoss: "20%", maxDrawdown: "12.5%", maxMarketLoss: "" },
    })
  })

  it("compare the smallest and the largest trade only where both are sums or both are shares", () => {
    const crossed = { maxTrade: "The largest trade is below the smallest one." }
    expect(parseMoney(form({ minTrade: "10%", maxTrade: "2%" }))).toMatchObject(
      { ok: false, problems: crossed }
    )
    expect(parseMoney(form({ minTrade: "2%", maxTrade: "2%" })).ok).toBe(true)
    // Nobody knows here what the account is worth, so a sum and a share are not held against each other.
    expect(parseMoney(form({ minTrade: "50", maxTrade: "1%" })).ok).toBe(true)
    expect(parseMoney(form({ minTrade: "50%", maxTrade: "1" })).ok).toBe(true)
  })

  it("say what is wrong with a share", () => {
    expect(parseMoney(form({ maxTrade: "0%" }))).toMatchObject({
      ok: false,
      problems: { maxTrade: "Enter at least 0.01%." },
    })
    expect(parseMoney(form({ minTrade: "150%" }))).toMatchObject({
      ok: false,
      problems: { minTrade: "Enter at most 100%." },
    })
  })

  it("are sums only, and without a setting for the measured edge, for a bot that reads neither", () => {
    expect(
      parseMoney(
        form({
          minTrade: "2%",
          maxTrade: "10%",
          limits: { ...form().limits, maxDailyLoss: "20%" },
          // Nothing of this is read, so nothing of it can be wrong.
          priorOrders: "many",
          halfLifeDays: "",
        }),
        OLD
      )
    ).toEqual({
      ok: false,
      problems: {
        minTrade: SUMS_ONLY,
        maxTrade: SUMS_ONLY,
        limits: { maxDailyLoss: SUMS_ONLY },
      },
    })
    const parsed = parseMoney(form({ follows: false }), OLD)
    expect(parsed).toEqual({ ok: true, money: USUAL, limits: PAPER_LIMITS })
    expect(parsed.ok && needsShares(parsed.money)).toBe(false)
  })

  it("hold how the stake follows the measured edge", () => {
    expect(form()).toMatchObject({
      follows: true,
      priorOrders: "1000",
      halfLifeDays: "30",
    })
    const edge = { follows: false, priorOrders: 250, halfLifeDays: 7 }
    const parsed = parseMoney(
      form({ follows: false, priorOrders: "250", halfLifeDays: "7" })
    )
    expect(parsed).toEqual({
      ok: true,
      money: { ...USUAL, edge },
      limits: PAPER_LIMITS,
    })
    expect(moneyTexts({ ...USUAL, edge }, PAPER_LIMITS)).toMatchObject({
      follows: false,
      priorOrders: "250",
      halfLifeDays: "7",
    })
    // Without the strategy's own estimate the trades alone decide.
    expect(parseMoney(form({ priorOrders: "0" }))).toMatchObject({
      ok: true,
      money: { edge: { priorOrders: 0 } },
    })
    expect(parseMoney(form({ halfLifeDays: "1.5" }))).toMatchObject({
      ok: false,
      problems: { halfLifeDays: "Enter a whole number." },
    })
  })

  it("keep what was typed for a limit that a preset leaves alone, also while another one is wrong", () => {
    const typed = form({
      limits: {
        ...form().limits,
        maxOpenOrders: "3",
        minSecondsToClose: "x",
        maxDailyLoss: "abc",
      },
    })
    expect(presetTexts("bold", typed, PAPER_LIMITS)?.limits).toMatchObject({
      maxOpenOrders: "3",
      minSecondsToClose: "x",
      maxDailyLoss: "50%",
    })
  })

  it("are filled in by a preset as shares of the account", () => {
    const typed = form({
      bankroll: "20,000",
      sizing: "contracts",
      amounts: { ...form().amounts, contracts: "7" },
      limits: { ...form().limits, maxOrderContracts: "40", maxOpenOrders: "3" },
      follows: false,
      priorOrders: "250",
    })
    const filled = presetTexts("bold", typed, PAPER_LIMITS)
    expect(filled).toEqual({
      // A preset says nothing about the account, the other ways to size, the measured edge, or moving cash.
      bankroll: "20,000",
      sizing: "kelly",
      amounts: { ...typed.amounts, kelly: "50" },
      minTrade: "1%",
      maxTrade: "25%",
      limits: {
        ...typed.limits,
        // Shares grow with the account, so no order is capped at a number of contracts.
        maxOrderContracts: "",
        maxMarketLoss: "25%",
        maxOpenLoss: "50%",
        maxDailyLoss: "50%",
        maxTotalLoss: "100%",
        maxDrawdown: "100%",
      },
      follows: false,
      priorOrders: "250",
      halfLifeDays: "30",
      movesCash: true,
    })
    expect(filled && parseMoney(filled)).toMatchObject({
      ok: true,
      money: {
        bankroll: 20_000 * DOLLAR,
        sizing: { kind: "kelly", fraction: 0.5 },
        minTrade: 0,
        maxTrade: null,
        shares: { minTrade: 0.01, maxTrade: 0.25, maxTotalLoss: 1 },
      },
      limits: { maxMarketLoss: null, maxOpenOrders: 3 },
    })
    // Shares need no account value, so real money has them too, and a field that is still wrong does not stand in the way.
    const real = presetTexts(
      "steady",
      moneyTexts(REAL, REAL_LIMITS),
      REAL_LIMITS,
      {
        hasAccount: false,
      }
    )
    expect(real).toMatchObject({
      amounts: { kelly: "25" },
      minTrade: "1%",
      maxTrade: "10%",
      limits: { maxDailyLoss: "20%", maxOpenOrders: "" },
    })
    expect(
      presetTexts("all_in", form({ bankroll: "" }), DEFAULT_LIMITS)
    ).toMatchObject({
      bankroll: "",
      amounts: { kelly: "100" },
      maxTrade: "100%",
    })
  })

  it("are filled in by a preset as sums for a bot that reads sums only", () => {
    const typed = form({
      bankroll: "20,000",
      sizing: "contracts",
      amounts: { ...form().amounts, contracts: "7" },
      limits: { ...form().limits, maxOpenOrders: "3" },
    })
    const filled = presetTexts("bold", typed, PAPER_LIMITS, OLD)
    // 1% and 25% of $20,000.
    expect(filled).toMatchObject({
      bankroll: "20,000",
      sizing: "kelly",
      amounts: { kelly: "50", contracts: "7" },
      minTrade: "200",
      maxTrade: "5000",
      limits: { maxMarketLoss: "5000", maxOpenOrders: "3" },
    })
    expect(filled && parseMoney(filled, OLD).ok).toBe(true)
    // A sum is worked out from the account value, so there has to be one.
    expect(
      presetTexts("bold", form({ bankroll: "" }), DEFAULT_LIMITS, OLD)
    ).toBeNull()
  })

  it("go back to what a new account starts with by the preset without limits", () => {
    expect(PRESET_NAMES[0]).toEqual({ name: "no_limits", label: "No limits" })
    const typed = form({
      sizing: "dollars",
      minTrade: "5",
      maxTrade: "10%",
      limits: {
        ...form().limits,
        maxOrderContracts: "10",
        maxDailyLoss: "60",
        maxDrawdown: "25%",
      },
    })
    for (const rules of [{}, OLD]) {
      const filled = presetTexts("no_limits", typed, PAPER_LIMITS, rules)
      expect(filled).toEqual(form())
    }
  })

  it("are said in words", () => {
    expect(SIZINGS.map(sizingWords)).toEqual([
      { value: "By the edge", note: "29% of the Kelly stake" },
      { value: "12.34%", note: "Of the account, each time" },
      { value: "$75.50", note: "The same each time" },
      { value: "250", note: "Contracts each time" },
    ])
    expect(SIZINGS.map(sizingSentence)).toEqual([
      "The edge picks the size of each trade, at 29% of the Kelly stake.",
      "Each trade is for 12.34% of the account.",
      "Each trade is for $75.50.",
      "Each trade is for 250 contracts.",
    ])
    expect(sizingSentence({ kind: "contracts", contracts: 1 })).toBe(
      "Each trade is for 1 contract."
    )
  })

  it("say the smallest and the largest trade as sums, as shares, or as none", () => {
    expect(boundsSentence(USUAL)).toBe(
      "There is no smallest and no largest trade."
    )
    expect(boundsSentence({ minTrade: 10 * DOLLAR, maxTrade: null })).toBe(
      "A trade is $10.00 at least."
    )
    expect(boundsSentence({ minTrade: 0, maxTrade: 250 * DOLLAR })).toBe(
      "A trade is $250.00 at most."
    )
    expect(
      boundsSentence({
        minTrade: 0,
        maxTrade: null,
        shares: { minTrade: 0.01, maxTrade: 0.1 },
      })
    ).toBe(
      "A trade is 1% of the account at least and 10% of the account at most."
    )
    // The share counts where both are stored.
    expect(
      boundsSentence({
        minTrade: 10 * DOLLAR,
        maxTrade: 250 * DOLLAR,
        shares: { maxTrade: 0.1 },
      })
    ).toBe("A trade is $10.00 at least and 10% of the account at most.")

    // Whether there is a bound at all: a sum or a share, at either end.
    expect(hasBounds(USUAL)).toBe(false)
    expect(hasBounds({ minTrade: 10 * DOLLAR, maxTrade: null })).toBe(true)
    expect(hasBounds({ minTrade: 0, maxTrade: 250 * DOLLAR })).toBe(true)
    for (const shares of [{ minTrade: 0.01 }, { maxTrade: 0.1 }])
      expect(hasBounds({ minTrade: 0, maxTrade: null, shares })).toBe(true)
    // A share of something else bounds no trade.
    expect(
      hasBounds({ minTrade: 0, maxTrade: null, shares: { maxDailyLoss: 0.2 } })
    ).toBe(false)

    expect(boundWords("minTrade", USUAL, "None")).toEqual({ value: "None" })
    expect(boundWords("maxTrade", USUAL, "No cap")).toEqual({ value: "No cap" })
    const set: MoneySettings = {
      ...USUAL,
      minTrade: 10 * DOLLAR,
      maxTrade: 250 * DOLLAR,
    }
    expect(boundWords("minTrade", set, "None")).toEqual({ value: "$10.00" })
    expect(boundWords("maxTrade", set, "No cap")).toEqual({ value: "$250.00" })
    expect(
      boundWords("maxTrade", { ...set, shares: { maxTrade: 0.1 } }, "No cap")
    ).toEqual({ value: "10%", note: "Of the account" })
  })

  it("say whether the stake follows the measured edge", () => {
    const follows =
      "The stake follows the edge that the bot's own trades bring in."
    expect(followsSentence(USUAL)).toBe(follows)
    expect(followsSentence({ ...USUAL, edge: DEFAULT_EDGE })).toBe(follows)
    expect(
      followsSentence({ ...USUAL, edge: { ...DEFAULT_EDGE, follows: false } })
    ).toBe("")
    // Only a size by the edge follows it.
    expect(
      followsSentence({ ...USUAL, sizing: { kind: "percent", percent: 5 } })
    ).toBe("")
  })

  it("have no account value for real money, whatever its field says", () => {
    const texts = moneyTexts(REAL, REAL_LIMITS)
    // Real money starts like paper: half of the Kelly stake, with no smallest and no largest trade.
    expect(texts).toMatchObject({
      sizing: "kelly",
      amounts: { kelly: "50" },
      minTrade: "0",
      maxTrade: "",
    })
    for (const bankroll of [texts.bankroll, "5000", ""]) {
      const parsed = parseMoney({ ...texts, bankroll }, { hasAccount: false })
      expect(parsed).toEqual({
        ok: true,
        money: { ...REAL, edge: DEFAULT_EDGE },
        limits: REAL_LIMITS,
      })
    }
    expect(moneyProblem(REAL, false)).toBeNull()
    const filled = { ...REAL, bankroll: 5_000 * DOLLAR }
    expect(moneyProblem(filled, false)).toContain("Account value")
    // On paper there is no account without money.
    expect(moneyProblem(REAL)).toContain("Account value")
  })

  it("hold that the bot leaves cash where it is, only when somebody chose that for a bot with real money that can move it", () => {
    const rules = { hasAccount: false, mayMoveCash: true }
    const texts = moneyTexts(REAL, REAL_LIMITS)
    expect(texts.movesCash).toBe(true)
    const on = parseMoney(texts, rules)
    expect(on.ok && on.money).not.toHaveProperty("moveCash")
    const off = parseMoney({ ...texts, movesCash: false }, rules)
    if (!off.ok) throw new Error("The form was refused.")
    expect(off.money.moveCash).toBe(false)
    expect(needsMoveCash(off.money)).toBe(true)
    expect(moneyTexts(off.money, off.limits).movesCash).toBe(false)
    // A preset leaves it alone.
    const filled = presetTexts(
      "bold",
      { ...texts, movesCash: false },
      REAL_LIMITS,
      rules
    )
    expect(filled?.movesCash).toBe(false)
    const older = { hasAccount: false, mayMoveCash: false }
    const left = parseMoney({ ...texts, movesCash: false }, older)
    expect(left.ok && left.money).not.toHaveProperty("moveCash")
  })

  it("have the switch for that where Kalshi lets the bot move cash, and else only while it is off", () => {
    const off = { moveCash: false }
    const numbered = { movesCash: false }
    expect(hasMoveCash(numbered, {})).toBe(false)
    expect(hasMoveCash(numbered, off)).toBe(true)
    for (const money of [{}, off]) {
      expect(hasMoveCash({ movesCash: true }, money)).toBe(true)
      // An older bot moves none, and reads no setting for it.
      expect(hasMoveCash({}, money)).toBe(false)
    }
  })

  it("need every limit for a bot that is too old to read an empty one", () => {
    const texts = form({ limits: { ...form().limits, maxDailyLoss: "" } })
    expect(parseMoney(texts)).toMatchObject({
      ok: true,
      limits: { maxDailyLoss: null },
    })
    expect(parseMoney(texts, { mayBeOff: false })).toMatchObject({
      ok: false,
      problems: { limits: { maxDailyLoss: "Enter a number." } },
    })
  })

  it("start real money out with its own sizes, and paper with what an arm sets", () => {
    const live = { mode: "live", money: null, limits: REAL_LIMITS } as const
    expect(settingsNow({ control: live })).toEqual({
      money: REAL_MONEY,
      limits: REAL_LIMITS,
    })
    const paper = {
      mode: "paper",
      money: null,
      limits: DEFAULT_LIMITS,
    } as const
    expect(settingsNow({ control: paper })).toEqual({
      money: DEFAULT_MONEY,
      limits: PAPER_LIMITS,
    })
  })
})

describe("money settings that arrive over the network", () => {
  it("may hold shares of the account", () => {
    const shares = { minTrade: 0.01, maxTrade: 0.1, maxDailyLoss: 0.2 }
    expect(moneyProblem({ ...USUAL, shares })).toBeNull()
    expect(moneyProblem({ ...USUAL, shares: {} })).toBeNull()
    expect(moneyProblem({ ...REAL, shares }, false)).toBeNull()
  })

  it.each([
    [[], "The shares of the account are damaged."],
    [null, "The shares of the account are damaged."],
    [
      { other: 0.1 },
      '"other" is no amount that can be a share of the account.',
    ],
    [{ maxTrade: 1.5 }, `Largest trade: ${SHARE_PROBLEM}`],
    [{ minTrade: 0 }, `Smallest trade: ${SHARE_PROBLEM}`],
    [{ maxDailyLoss: "20%" }, `Loss in a day: ${SHARE_PROBLEM}`],
    [{ maxDrawdown: 0.00005 }, `Fall from the best point: ${SHARE_PROBLEM}`],
    [
      { minTrade: 0.2, maxTrade: 0.1 },
      "The largest trade is below the smallest one.",
    ],
  ])("refuses the shares %j", (shares, problem) => {
    expect(moneyProblem({ ...USUAL, shares })).toBe(problem)
  })

  it("may hold the setting for the measured edge", () => {
    expect(moneyProblem({ ...USUAL, edge: DEFAULT_EDGE })).toBeNull()
    expect(
      moneyProblem({
        ...USUAL,
        edge: { follows: false, priorOrders: 0, halfLifeDays: 1 },
      })
    ).toBeNull()
  })

  it.each([
    [null, "The setting for the measured edge is incomplete."],
    [
      { follows: true, priorOrders: 1_000 },
      "The setting for the measured edge is incomplete.",
    ],
    [
      { follows: "yes", priorOrders: 1_000, halfLifeDays: 30 },
      "The setting for the measured edge is incomplete.",
    ],
    [
      { ...DEFAULT_EDGE, more: 1 },
      "The setting for the measured edge is incomplete.",
    ],
    [
      { ...DEFAULT_EDGE, priorOrders: 1.5 },
      "Orders that the strategy's estimate counts for: Enter a number.",
    ],
    [
      { ...DEFAULT_EDGE, priorOrders: -1 },
      "Orders that the strategy's estimate counts for: Enter at least 0.",
    ],
    [
      { ...DEFAULT_EDGE, halfLifeDays: 0 },
      "Days until a result counts half: Enter at least 1.",
    ],
    [
      { ...DEFAULT_EDGE, halfLifeDays: 36_501 },
      "Days until a result counts half: Enter at most 36,500.",
    ],
  ])("refuses the edge setting %j", (edge, problem) => {
    expect(moneyProblem({ ...USUAL, edge })).toBe(problem)
  })

  it("may hold whether cash is moved, with real money only", () => {
    expect(moneyProblem({ ...REAL, moveCash: false }, false)).toBeNull()
    const problem =
      "Only a bot with real money moves cash, and the setting is on or off."
    expect(moneyProblem({ ...REAL, moveCash: "no" }, false)).toBe(problem)
    expect(moneyProblem({ ...USUAL, moveCash: false })).toBe(problem)
  })

  it("refuses anything else beside the settings", () => {
    expect(moneyProblem({ ...USUAL, more: 1 })).toBe(
      "The money settings are incomplete."
    )
    const { minTrade: _least, ...short } = USUAL
    expect(moneyProblem(short)).toBe("The money settings are incomplete.")
  })
})

describe("what the account behind the page is worth", () => {
  const control: BotControl = {
    revision: 1,
    updatedTs: 1,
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
  const status: BotStatus = {
    runId: "run-1",
    heartbeatTs: 1,
    revision: 1,
    mode: "paper",
    state: "running",
    stopReason: null,
    note: "",
    limits: DEFAULT_LIMITS,
    cash: 40 * DOLLAR,
    atRisk: 0,
    pnlToday: 0,
    pnlTotal: 0,
    feesTotal: 0,
    drawdown: 0,
    openOrders: [],
    positions: [
      { ticker: "A", qty: 1_000, cost: 6_500_000, realized: 0, fees: 0 },
      { ticker: "B", qty: -500, cost: 1_250_000, realized: 0, fees: 0 },
    ],
    armedUntil: 0,
    rule: null,
    shift: { holder: "one", startedTs: 1, endsTs: null, leaseUntil: 90_001 },
    signals: { seq: 0, hash: "0".repeat(64) },
    problem: null,
  }

  it("is the cash and what is open at what it cost, by the bot's last word", () => {
    // $40.00 in cash, and $6.50 and $1.25 in open positions.
    expect(worthOf({ side: "paper", status, control })).toBe(47_750_000)
    expect(
      worthOf({ side: "real", status, control: { ...control, mode: "live" } })
    ).toBe(47_750_000)
  })

  it("is the sum that the bot works its stakes out from, with the cash that it is bringing", () => {
    const worth = 87_750_000
    expect(
      worthOf({
        side: "real",
        status: { ...status, worth },
        control: { ...control, mode: "live" },
      })
    ).toBe(worth)
  })

  it("is called the account only when it is all of the predictions balance", () => {
    const label = (more: Partial<BotStatusDetails>) =>
      worthLabel({
        side: "real",
        status: { ...status, ...more },
        control: { ...control, mode: "live" },
      })
    const accounts = { used: 0, usable: null, isBound: false }
    const cashElsewhere = 20 * DOLLAR
    expect(label({})).toBe("The account now")
    expect(label({ cashElsewhere, worth: 67_750_000 })).toBe("The account now")
    expect(label({ cashElsewhere })).toBe("What the bot can use now")
    expect(label({ accounts })).toBe("What the bot can use now")
    expect(label({ capital: { all: 100 * DOLLAR, of: 1, whole: 2 } })).toBe(
      "Its share now"
    )
    expect(worthLabel({ side: "real", status: null, control })).toBe(
      "An account of"
    )
  })

  it("is what a paper account starts with while the bot has said nothing", () => {
    expect(worthOf({ side: "paper", status: null, control })).toBe(
      DEFAULT_MONEY.bankroll
    )
    const money = { ...DEFAULT_MONEY, bankroll: 2_500 * DOLLAR }
    expect(
      worthOf({ side: "paper", status: null, control: { ...control, money } })
    ).toBe(2_500 * DOLLAR)
  })

  it("is not known for real money until the bot has read the account", () => {
    expect(
      worthOf({
        side: "real",
        status: null,
        control: { ...control, mode: "live" },
      })
    ).toBeNull()
  })
})

/*
 * The example is made up: YES is offered at 80 cents, and the strategy puts it at
 * 85%. A contract costs 80 cents and a fee of 0.07 x 0.80 x 0.20 = 1.12 cents,
 * so 81.12 cents. The Kelly stake is (0.85 - 0.8112) / (1 - 0.8112) = 20.55% of
 * the account, and half of it is 10.275%.
 */
describe("the next trade with the settings", () => {
  it("is worked out for the account now, and for ten and a hundred times that", () => {
    // At 0.8112 cents a hundredth, $10.275 buys 1,266 hundredths, $102.75 buys 12,666, and $1,027.54 buys 126,669.
    expect(nextTrades(USUAL, PAPER_LIMITS, 100 * DOLLAR, EVERY_MINUTE)).toEqual(
      [
        { worth: 100 * DOLLAR, contracts: 12.66, cost: 10_269_792, cut: null },
        {
          worth: 1_000 * DOLLAR,
          contracts: 126.66,
          cost: 102_746_592,
          cut: null,
        },
        {
          worth: 10_000 * DOLLAR,
          contracts: 1_266.69,
          cost: 1_027_538_928,
          cut: null,
        },
      ]
    )
  })

  it("is a part of a contract in an account whose stake is less than a contract costs", () => {
    // Half of the Kelly stake on $1 is 10.275 cents, which buys 12 hundredths. On $10 it is $1.0275, which buys 126.
    expect(nextTrades(REAL, REAL_LIMITS, DOLLAR, FAVORITES_PAY_MORE)).toEqual([
      { worth: DOLLAR, contracts: 0.12, cost: 97_344, cut: null },
      { worth: 10 * DOLLAR, contracts: 1.26, cost: 1_022_112, cut: null },
      { worth: 100 * DOLLAR, contracts: 12.66, cost: 10_269_792, cut: null },
    ])
  })

  it("leaves out an account that is too large to be counted", () => {
    const settings: MoneySettings = {
      ...USUAL,
      sizing: { kind: "percent", percent: 100 },
    }
    for (const [account, lines] of [
      [90_000_000, 3],
      [900_000_000, 2],
      [9_000_000_000, 1],
    ] as const) {
      const worth = account * DOLLAR
      const trades = nextTrades(settings, PAPER_LIMITS, worth, EVERY_MINUTE)
      expect(trades).toHaveLength(lines)
      for (const trade of trades) expect(trade.contracts).toBeGreaterThan(0)
    }
  })

  it("follows the share of the edge that arrived", () => {
    const at = (edge: number) =>
      nextTrades(USUAL, PAPER_LIMITS, 100 * DOLLAR, EVERY_MINUTE, edge)[0]
    // Half of $10.275 is $5.1377, which buys 633 hundredths.
    expect(at(0.5)).toMatchObject({ contracts: 6.33, cost: 5_134_896 })
    // With nothing of the edge the bot still buys a hundredth of a contract.
    expect(at(0)).toMatchObject({ contracts: 0.01, cost: 8_112 })
    // A size that is no Kelly stake does not follow it.
    const fixed: MoneySettings = {
      ...USUAL,
      sizing: { kind: "contracts", contracts: 5 },
    }
    expect(
      nextTrades(fixed, PAPER_LIMITS, 100 * DOLLAR, EVERY_MINUTE, 0)[0]
    ).toMatchObject({ contracts: 5, cost: 4_056_000 })
  })

  it("says which limit cuts it", () => {
    const limits = { ...PAPER_LIMITS, maxMarketLoss: 25 * DOLLAR }
    // 3,080 hundredths cost $24.985, with one cent of room for rounding $24.995. One more would come to $25.003.
    expect(nextTrades(USUAL, limits, 100 * DOLLAR, EVERY_MINUTE)).toEqual([
      { worth: 100 * DOLLAR, contracts: 12.66, cost: 10_269_792, cut: null },
      {
        worth: 1_000 * DOLLAR,
        contracts: 30.8,
        cost: 24_984_960,
        cut: "This could bring the loss on this market to $102.76. The limit is $25.00.",
      },
      {
        worth: 10_000 * DOLLAR,
        contracts: 30.8,
        cost: 24_984_960,
        cut: "This could bring the loss on this market to $1,027.55. The limit is $25.00.",
      },
    ])
    // The same limit as a share grows with the account: 2.5% is $2.50 of $100, $25 of $1,000 and $250 of $10,000.
    // With one cent of room, that pays for 306, 3,080 and 30,817 hundredths.
    const shared: MoneySettings = {
      ...USUAL,
      shares: { maxMarketLoss: 0.025 },
    }
    expect(
      nextTrades(shared, PAPER_LIMITS, 100 * DOLLAR, EVERY_MINUTE).map(
        ({ contracts }) => contracts
      )
    ).toEqual([3.06, 30.8, 308.17])
  })

  it("is said in words", () => {
    expect(nextTradeWords({ contracts: 12, cost: 9_734_400, cut: null })).toBe(
      "12 contracts for $9.73"
    )
    expect(nextTradeWords({ contracts: 1, cost: 811_200, cut: null })).toBe(
      "1 contract for $0.81"
    )
    expect(
      nextTradeWords({ contracts: 1_266, cost: 1_026_979_200, cut: null })
    ).toBe("1,266 contracts for $1,026.98")
    expect(
      nextTradeWords({ contracts: 1_266.69, cost: 1_027_538_928, cut: null })
    ).toBe("1,266.69 contracts for $1,027.54")
    expect(nextTradeWords({ contracts: 0.12, cost: 97_344, cut: null })).toBe(
      "0.12 contracts for $0.10"
    )
    // A hundredth at 80 cents costs less than a cent, which is not nothing.
    expect(nextTradeWords({ contracts: 0.01, cost: 8_112, cut: null })).toBe(
      "0.01 contracts for under 1¢"
    )
    expect(nextTradeWords({ contracts: 0, cost: 0, cut: "No." })).toBe(
      "No trade"
    )
  })

  it("names the example, and what an order of the strategy may pay", () => {
    const made = "Example: YES at 80¢, worth 85% to the strategy"
    expect(exampleWords(EVERY_MINUTE)).toBe(made)
    expect(exampleWords(FAVORITES_PAY_MORE)).toBe(`${made}, pays up to 90¢`)
  })
})
