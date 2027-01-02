import {
  type BotControl,
  type BotStatus,
  type BotStatusDetails,
  DAY_PAUSE,
  DEFAULT_EDGE,
  DEFAULT_LIMITS,
  DEFAULT_MONEY,
  defaultPlan,
  type OwnChoice,
  type EdgeStatus,
  PAPER_LIMITS,
  planFor,
  REAL_LIMITS,
  REAL_MONEY,
  type SignalCost,
  type SignalEntry,
  type SignalLine,
} from "@ktrader/core"
import {
  countMarket,
  openPaperRecord,
} from "@ktrader/core/go-live/paper-record"
import {
  PAPER_RUN_LIMITS,
  PAPER_RUN_PLAN,
  paperRunMoney,
} from "@ktrader/core/go-live/paper-run"
import { WAITING_AT_TARGET } from "@ktrader/core/orders"
import { LEARNED_ODDS } from "@ktrader/core/rules/learned-odds"
import { bodyHash, versionOf } from "@ktrader/core/strategy/catalog"
import { describe, expect, it } from "vitest"

import type { BotReading, CommandEntry, LogCheck } from "./api"
import { LIMIT_FIELDS } from "./limits"
import { choosesSale, keepsPaperRun, paperRunOf, readingOf } from "./reading"
import {
  actionWords,
  askedWords,
  canStart,
  canStop,
  checkWords,
  commandWords,
  edgeWords,
  elsewhereWords,
  headline,
  isBehind,
  limitChangeWords,
  limitLine,
  logWords,
  lostWords,
  mustStartWait,
  noBotForReal,
  OLD_FOR_EDGE,
  OLD_SIZES,
  PAPER_RUN_TERMS,
  paperRunWords,
  readingProblems,
  type Reported,
  runningWords,
  SIDE_WORDS,
  spanWords,
  startStrategyName,
  strategyNow,
  priceWords,
  updateCommand,
  verdictWords,
  watchWords,
} from "./words"

const SECOND = 1_000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
/** Monday 28 December 2026, 2:22:30 PM in New York. */
const NOW = Date.UTC(2026, 11, 28, 19, 22, 30)
const ZEROS = "0".repeat(64)
const TICKER = "KXBTC15M-26DEC281430-30"

const CONTROL: BotControl = {
  revision: NOW - HOUR,
  updatedTs: NOW - HOUR,
  enabled: true,
  mode: "paper",
  plan: defaultPlan(),
  limits: DEFAULT_LIMITS,
  money: null,
  armedTs: NOW - HOUR,
  armedUntil: NOW + 3 * HOUR,
  flattenOnStop: false,
  clearedOrders: [],
}

const STATUS: BotStatus = {
  runId: "run-1",
  heartbeatTs: NOW - 3 * SECOND,
  revision: NOW - HOUR,
  mode: "paper",
  state: "running",
  stopReason: null,
  note: "Trading on paper money.",
  limits: DEFAULT_LIMITS,
  cash: 992_050_000,
  atRisk: 3_870_000,
  pnlToday: -4_250_000,
  pnlTotal: -4_250_000,
  feesTotal: 610_000,
  drawdown: 6_460_000,
  openOrders: [],
  positions: [],
  armedUntil: NOW + 3 * HOUR,
  rule: null,
  shift: {
    holder: "shift-1",
    startedTs: NOW - 12 * MINUTE,
    endsTs: null,
    leaseUntil: NOW + 87 * SECOND,
  },
  signals: { seq: 0, hash: ZEROS },
  problem: null,
}

const reading = (
  status: Partial<BotStatus & BotStatusDetails> | null = {},
  control: Partial<BotControl> = {}
): BotReading =>
  readingOf({
    sample: null,
    now: NOW,
    storage: "blob",
    commit: null,
    control: { ...CONTROL, ...control },
    controlProblem: null,
    status: status === null ? null : { ...STATUS, ...status },
    statusUnreachable: false,
  })

const said = (
  status: Partial<BotStatus & BotStatusDetails> = {},
  control: Partial<BotControl> = {},
  now = NOW
) => headline(reading(status, control) as Reported, now)

describe("the command that updates an older bot", () => {
  it("names the whole commit, which the server insists on", () => {
    const commit = "0123456789abcdef0123456789abcdef01234567"
    expect(updateCommand(commit)).toBe(`sudo ktrader-bot update ${commit}`)
  })

  it("leaves a gap that is plain to see when the commit is not known", () => {
    expect(updateCommand(null)).toBe("sudo ktrader-bot update <commit>")
  })
})

describe("a start right after another command", () => {
  const behind = { revision: NOW - SECOND }

  it("waits while a bot with a run has not read that command", () => {
    expect(mustStartWait(reading({ state: "running" }, behind), NOW)).toBe(true)
    expect(mustStartWait(reading({ state: "starting" }, behind), NOW)).toBe(
      true
    )
  })

  it("does not wait once it is read, without a run, or for a bot that is not running", () => {
    expect(mustStartWait(reading(), NOW)).toBe(false)
    expect(mustStartWait(reading({ state: "off" }, behind), NOW)).toBe(false)
    expect(mustStartWait(reading({ state: "halted" }, behind), NOW)).toBe(false)
    expect(mustStartWait(reading(null, behind), NOW)).toBe(false)
    expect(mustStartWait(reading({}, behind), NOW + 2 * MINUTE)).toBe(false)
  })
})

describe("the headline", () => {
  it("is the bot's own word and note while it is heard", () => {
    expect(said()).toEqual({
      word: "Running",
      dot: "live",
      trouble: false,
      silent: false,
      stop: null,
      lines: [
        "Trades Learned odds 5: favorites, pays up to 10¢ more with paper money, until Dec 28, 5:22 PM.",
        "Trading on paper money.",
      ],
    })
  })

  it("says that something held cannot be sold, and not that the bot stopped buying", () => {
    const unsold =
      "What is held on TEST-1 cannot be sold. Nobody bids for it right now."
    expect(said({ unsold }).lines.slice(1)).toEqual([
      "Trading on paper money.",
      unsold,
    ])
    const halted = said({ state: "halted", unsold }).lines
    expect(halted).toContain(unsold)
    expect(halted.join(" ")).not.toContain("the last ones it knew")
  })

  it("says that a run of the older version goes on with its old sizes, and what takes the new ones", () => {
    expect(said({ oldSizes: true }).lines).toContain(OLD_SIZES)
    expect(said({}).lines).not.toContain(OLD_SIZES)
  })

  it("says which coins have no nightly numbers yet, and not beside a problem that holds up everything", () => {
    const nights = { KXBTC15M: NOW - HOUR, KXETH15M: null }
    const without =
      "There are no nightly numbers for Ethereum yet, so a strategy that goes by them buys nothing there."
    expect(said({ nights }).lines.slice(1)).toEqual([
      "Trading on paper money.",
      without,
    ])
    const problem = "No prices have arrived for 20 seconds."
    expect(said({ nights, problem }).lines.slice(1)).toEqual([
      "Trading on paper money.",
      `It opens nothing new right now. ${problem}`,
    ])
  })

  it("says plainly that a silent bot is not running, whatever it said last", () => {
    const quiet = said({}, {}, NOW + 2 * MINUTE)
    expect(quiet).toMatchObject({
      word: "Not running",
      dot: "down",
      trouble: true,
      silent: true,
    })
    expect(quiet.lines).toEqual([
      "The bot is not running. Its last sign of life was 2 min ago, and a bot that runs gives one at least every 30 seconds.",
      "It was trading with paper money, so nothing real is at stake.",
      "Start its program again. What you tell it here waits in file storage until a bot reads it.",
    ])
  })

  it("is not alarmed by a bot that was off when it fell silent", () => {
    expect(said({ state: "off" }, {}, NOW + 2 * MINUTE)).toMatchObject({
      word: "Not running",
      dot: "connecting",
      trouble: false,
    })
  })

  it("says what to look at when a silent bot traded on an exchange", () => {
    expect(said({ mode: "demo" }, {}, NOW + 2 * MINUTE).lines[1]).toBe(
      "Orders that still wait expire within seconds, but whatever it holds stays open until the result. Look at your demo account."
    )
  })

  it("says that a command has not reached the bot yet", () => {
    const behind = reading({}, { revision: NOW, enabled: false })
    expect(isBehind(behind)).toBe(true)
    expect(headline(behind as Reported, NOW).lines).toContain(
      "Your last command has not reached the bot yet. It reads its commands every five seconds."
    )
    expect(isBehind(reading())).toBe(false)
  })

  it("gives the reason of a stop once, in the kit's words", () => {
    const stopped = said({
      state: "halted",
      stopReason: "daily_loss",
      note: "It lost as much as you allowed for one day, so it stopped.",
    })
    expect(stopped).toMatchObject({
      word: "Stopped itself",
      trouble: true,
      stop: "daily_loss",
    })
    expect(stopped.lines).toEqual([
      "Nothing trades now. A start trades Learned odds 5: favorites, pays up to 10¢ more with paper money.",
      "It trades again only after you have looked into this and started it again.",
    ])
  })

  it("says that a start is all it takes after an end the bot could not foresee", () => {
    const note =
      "On TEST-1 the exchange shows 0 contracts and the bot's books show 5. The bot is switched off."
    const stopped = said({
      state: "halted",
      stopReason: "position_mismatch",
      note,
    })
    expect(stopped).toMatchObject({
      word: "Stopped itself",
      stop: "position_mismatch",
    })
    expect(stopped.lines.slice(1)).toEqual([
      note,
      "It trades again after you start it. It then reads the exchange again and puts its books right by itself.",
    ])
  })

  it("calls a bot that waits for the next day paused, and not stopped", () => {
    const paused = said({
      state: "halted",
      stopReason: null,
      note: DAY_PAUSE,
      problem: DAY_PAUSE,
    })
    expect(paused).toMatchObject({ word: "Paused for today", trouble: false })
    expect(paused.lines).toEqual([
      "Trades Learned odds 5: favorites, pays up to 10¢ more with paper money, until Dec 28, 5:22 PM.",
      DAY_PAUSE,
    ])
  })

  it("does not repeat what the bot says it trades", () => {
    for (const note of [
      "Trading the rule r1-abc on paper money.",
      "Trading 5 strategies on paper money.",
    ])
      expect(said({ note }).lines).toEqual([
        "Trades Learned odds 5: favorites, pays up to 10¢ more with paper money, until Dec 28, 5:22 PM.",
      ])
  })

  it("calls a bot with real money what it calls one on paper", () => {
    const word = (state: BotStatus["state"]) =>
      said({ mode: "live", state }, { mode: "live" }).word
    expect(word("starting")).toBe(said({ state: "starting" }).word)
    expect(word("running")).toBe("Running")
  })

  it("says what keeps the bot from trading", () => {
    expect(
      said({ state: "off" }, { armedUntil: NOW - MINUTE }).lines
    ).toContain("The permission to trade has run out. Start the bot again.")
  })
})

describe("the line that says what the bot is doing", () => {
  const plan = { ...defaultPlan(), rule: LEARNED_ODDS, counted: true }
  const line = (...parts: Parameters<typeof reading>) =>
    runningWords(reading(...parts))

  it("names the strategy, the money and the end", () => {
    expect(line()).toBe(
      "Trades Learned odds 5: favorites, pays up to 10¢ more with paper money, until Dec 28, 5:22 PM."
    )
    expect(
      line({ mode: "live" }, { mode: "live", plan, armedUntil: null })
    ).toBe(
      "Trades Learned odds 1: once a window with real money, until you stop it."
    )
    expect(line({}, { mode: "demo", plan })).toContain(
      "Learned odds 1: once a window with play money on Kalshi's demo exchange"
    )
    const own = { ...plan, rule: { ...LEARNED_ODDS, cooldown: 77 } }
    expect(line({}, { plan: own })).toContain("Trades a rule of your own with")
  })

  it("says what a start would trade while nothing trades", () => {
    const words =
      "Nothing trades now. A start trades Learned odds 5: favorites, pays up to 10¢ more with paper money."
    expect(line({ state: "off" }, { enabled: false })).toBe(words)
    expect(line({ state: "off" }, { enabled: false, plan: null })).toBe(words)
    expect(line({ state: "stopping" }, { armedUntil: NOW })).toBe(words)
    // Its run ended although it may trade.
    expect(line({ state: "off" })).toBe(words)
  })

  it("names what a run under way still trades", () => {
    expect(line({ strategy: bodyHash(LEARNED_ODDS) })).toContain(
      "Trades Learned odds 1: once a window"
    )
  })

  it("says nothing when it is not known, or when a start would not help", () => {
    for (const controlProblem of ["damaged", "unreachable"] as const)
      expect(runningWords({ ...reading(), controlProblem })).toBeNull()
    expect(
      line({ state: "halted", problem: "The books do not match." })
    ).toBeNull()
  })
})

describe("the two buttons", () => {
  const buttons = (now: BotReading, at = NOW) => ({
    start: canStart(now, at),
    stop: canStop(now, at),
  })

  it("offer a stop while the bot may trade, and a start while it may not", () => {
    expect(buttons(reading())).toEqual({ start: false, stop: true })
    expect(buttons(reading({}, { armedUntil: null }))).toEqual({
      start: false,
      stop: true,
    })
    const off = { enabled: false }
    for (const state of ["off", "halted"] as const)
      expect(buttons(reading({ state }, off))).toEqual({
        start: true,
        stop: false,
      })
    expect(buttons(reading(null, off))).toEqual({ start: true, stop: false })
    // Its permission has run out, and it still cancels orders.
    expect(
      buttons(reading({ state: "stopping" }, { armedUntil: NOW }))
    ).toEqual({
      start: true,
      stop: true,
    })
  })

  it("offer a start again when the run of a bot that may trade has ended", () => {
    expect(buttons(reading({ state: "off" }))).toEqual({
      start: true,
      stop: true,
    })
    // Not before the bot has read the last start.
    expect(buttons(reading({ state: "off" }, { revision: NOW })).start).toBe(
      false
    )
  })

  it("offer a stop when nobody can tell what the bot is told", () => {
    for (const controlProblem of ["damaged", "unreachable"] as const)
      expect(
        buttons({
          ...reading({ state: "off" }, { enabled: false }),
          controlProblem,
        }).stop
      ).toBe(true)
  })
})

describe("the strategy that a bot is assigned", () => {
  const once = planFor(LEARNED_ODDS)

  it("has its name and its note, also while nothing is chosen", () => {
    const every = {
      name: "Learned odds 5: favorites, pays up to 10¢ more",
      note: versionOf(defaultPlan().rule)?.note,
      isChosen: true,
      running: null,
    }
    expect(strategyNow(reading())).toEqual(every)
    expect(strategyNow(reading({}, { plan: null }))).toEqual({
      ...every,
      isChosen: false,
    })
    expect(strategyNow(reading({}, { plan: once })).name).toBe(
      "Learned odds 1: once a window"
    )
  })

  it("is the same one whatever its size, and a rule of the owner's own has no name", () => {
    const size = { kind: "contracts", contracts: 25 } as const
    const sized = planFor({ ...LEARNED_ODDS, size })
    expect(strategyNow(reading({}, { plan: sized })).name).toBe(
      "Learned odds 1: once a window"
    )
    const own = planFor({ ...LEARNED_ODDS, cooldown: 77 })
    expect(strategyNow(reading({}, { plan: own }))).toMatchObject({
      name: "A rule of your own",
      note: null,
    })
  })

  it("says what a run under way still trades until the bot has changed over", () => {
    const strategy = bodyHash(LEARNED_ODDS)
    const running = (status: Partial<BotStatus & BotStatusDetails>) =>
      strategyNow(reading(status)).running
    expect(running({ strategy })).toBe("Learned odds 1: once a window")
    expect(running({ strategy: "another" })).toBe("A rule of your own")
    expect(running({ strategy: bodyHash(defaultPlan().rule) })).toBeNull()
    // The last run is no run under way, and an older bot does not say.
    expect(running({ strategy, state: "off" })).toBeNull()
    expect(running({})).toBeNull()
  })
})

describe("the paper run", () => {
  const DAY = 24 * HOUR
  const DOLLAR = 1_000_000
  const START = NOW - DAY
  const each = (orders: number, days: number, perContract: number) => ({
    orders,
    qty: orders * 10_000,
    days,
    pnl: orders * 100 * perContract,
    perContract,
    margin: 34_000,
  })
  const verdict = {
    ...each(1_003, 98, 14_200),
    ts: NOW,
    result: "passed" as const,
    fall: 1_900 * DOLLAR,
    lines: { perContract: 10_000, fall: 3_609 * DOLLAR },
    since: each(1_003, 98, 14_200),
  }
  const record = {
    openedTs: START,
    totals: each(1_240, 120, 12_000),
    fall: 1_900 * DOLLAR,
    nextLook: 2_500,
    verdicts: [verdict],
  }
  const begun = (
    status: Partial<BotStatus & BotStatusDetails> | null = {},
    control: Partial<BotControl> = {}
  ) => {
    const now = reading(
      status && {
        paperOpenedTs: START,
        paperRecord: record,
        pnlTotal: 310 * DOLLAR,
        ...status,
      },
      {
        plan: PAPER_RUN_PLAN,
        limits: PAPER_RUN_LIMITS,
        money: paperRunMoney(START),
        ...control,
      }
    )
    return { now, run: paperRunOf(now)! }
  }
  const words = (...parts: Parameters<typeof begun>) => {
    const { now, run } = begun(...parts)
    return paperRunWords(run, now)
  }
  const OLD = {
    limits: { ...PAPER_RUN_LIMITS, maxDrawdown: 3_609 * DOLLAR },
  }

  it("is read off the commands, and what it made off its own account only", () => {
    expect(paperRunOf(reading())).toBeNull()
    expect(begun().run).toEqual({
      isOpen: true,
      isOld: false,
      profit: 310 * DOLLAR,
      record,
    })
    // The bot still trades with the account before it.
    expect(begun({ paperOpenedTs: 0 }).run).toMatchObject({
      isOpen: false,
      profit: 0,
      record: null,
    })
  })

  it("cannot be kept by a bot that does not count it", () => {
    expect(keepsPaperRun(reading({ paperOpenedTs: 0 }))).toBe(false)
    expect(keepsPaperRun(reading(null))).toBe(false)
    expect(keepsPaperRun(reading({ paperRecord: null }))).toBe(true)
  })

  it("says when it is judged, and what it needs from the owner", () => {
    expect(PAPER_RUN_TERMS).toContain(
      "judged after 1,000, 2,500 and 5,000 orders, and then after every 5,000"
    )
    expect(PAPER_RUN_TERMS).toContain("more than 1.00¢ a contract after fees")
    expect(words()).toEqual([])
    expect(words({}, { armedUntil: 0 })[0]).toBe(
      "The bot is stopped. The run goes on when you start it again."
    )
    const before = { paperOpenedTs: 0 }
    expect(words(before, { armedUntil: 0 })[0]).toBe(
      "Its paper account opens when you start the bot."
    )
    expect(words(before)[0]).toBe(
      "Its paper account opens once everything the old one holds has its result."
    )
    expect(words({ pnlTotal: -9_950 * DOLLAR })[0]).toBe(
      "Only $50.00 is left in its paper account, so an order that costs more can no longer go out in full. For a new account, start the bot on a strategy and then on the paper run again."
    )
    expect(words({}, OLD)[0]).toContain("began with the lines of before")
  })

  it("tells a verdict as it was given, with its newest orders by themselves", () => {
    expect(verdictWords(verdict)).toEqual([
      "1,003 orders on 98 days. +1.42¢ a contract, give or take 3.40¢. Largest fall $1,900.",
    ])
    const since = { ...each(1_500, 1, -5_000), margin: null }
    expect(
      verdictWords({ ...verdict, ...each(2_503, 99, 2_700), since })[1]
    ).toBe("The 1,500 orders after the first 1,003: −0.50¢ a contract.")
  })

  it("counts the newest orders from the last verdict by orders, not from a deep fall", () => {
    /** The second lines of all verdicts. Each step is one market: its orders, and the cents that each contract made. */
    const newest = (...steps: [orders: number, cents: number][]) =>
      steps
        .reduce(
          (record, [orders, cents]) =>
            countMarket(record, {
              ts: NOW,
              closeTs: NOW,
              orders,
              qty: orders * 10_000,
              pnl: orders * cents * DOLLAR,
            }),
          openPaperRecord(START)
        )
        .verdicts.map((one) => [one.result, verdictWords(one)[1]])
    expect(newest([1_000, 2], [700, -6], [800, 2])).toEqual([
      ["passed", undefined],
      ["fell", "The 700 orders after the first 1,000: −6.00¢ a contract."],
      ["missed", "The 1,500 orders after the first 1,000: −1.73¢ a contract."],
    ])
    // The fall came first, so the verdict after it still looks at every order.
    expect(newest([700, -6], [300, 2])).toEqual([
      ["fell", undefined],
      ["missed", undefined],
    ])
  })

  it("is what the bot is on, or what waits for a start", () => {
    const line = (...parts: Parameters<typeof begun>) =>
      runningWords(begun(...parts).now)
    expect(line()).toBe(
      "On the paper run, with paper money. 1,240 of 2,500 orders for the next verdict."
    )
    expect(line({ state: "off" }, { enabled: false })).toBe(
      "The paper run is waiting until you start the bot. 1,240 of 2,500 orders for the next verdict."
    )
    // Its account is not open yet, so there is nothing to count.
    expect(line({ paperOpenedTs: 0, paperRecord: null })).toBe(
      "On the paper run, with paper money. No order has its result yet."
    )
  })

  it("does not say that there is no result where nobody knows", () => {
    // Without a status, as while file storage does not answer.
    const { now, run } = begun(null)
    expect(run).toMatchObject({ isOpen: null, profit: 0, record: null })
    const goesOn =
      "The bot goes on with the paper run in the same paper account."
    expect(actionWords("paper_run", now, NOW)[0]).toBe(goesOn)
    const unknown =
      "How the run stands is not known, because there is no status from the bot."
    expect(words(null)).toEqual([unknown])
    expect(words(null, { armedUntil: 0 })).toEqual([
      unknown,
      "The bot is stopped. The run goes on when you start it again.",
    ])
    // The bot does not count a run with the lines of before.
    expect(runningWords(begun({ paperRecord: null }, OLD).now)).toBe(
      "On the paper run, with paper money."
    )
  })

  it("says before a start what goes with the old account, and what goes on", () => {
    const start = actionWords("paper_run", reading({ openEnds: true }), NOW)
    expect(start[0]).toContain(
      "This opens a new paper account with $10,000 in place of the one there is."
    )
    expect(start[1]).toBe(PAPER_RUN_TERMS)
    expect(start).toHaveLength(3)
    expect(
      actionWords("paper_run", begun({ openEnds: true }).now, NOW)
    ).toEqual([
      "The bot goes on with the paper run in the same paper account. 1,240 of 2,500 orders for the next verdict.",
    ])
    // One that began with the lines of before is begun anew.
    expect(actionWords("paper_run", begun({}, OLD).now, NOW)[0]).toBe(start[0])
    expect(actionWords("paper_run", begun().now, NOW)[1]).toBe(
      "This version of the bot trades for 31 days at a time. Start it again after that."
    )
  })

  it("ends with a start on the assigned strategy, which says so", () => {
    const { now } = begun()
    expect(startStrategyName(now)).toBe(
      "Learned odds 5: favorites, pays up to 10¢ more"
    )
    // The limits of the paper run end with it, so nothing about them comes first.
    expect(actionWords("arm", now, NOW)[1]).toContain(
      "This ends the paper run, which cannot be taken up again, and opens a new paper account with $100 and the standard trading settings."
    )
    expect(actionWords("stop", now, NOW)).toContain(
      "The next start can go on with the paper run."
    )
  })
})

describe("whether a stop can be told to sell", () => {
  it("is so on paper only, where the bot is told to trade and where it last did", () => {
    expect(choosesSale(reading())).toBe(true)
    // No status, or a damaged one: nobody can tell where it trades.
    expect(choosesSale(reading(null))).toBe(false)
    for (const mode of ["demo", "live"] as const) {
      expect(choosesSale(reading({}, { mode }))).toBe(false)
      expect(choosesSale(reading({ mode }))).toBe(false)
    }
    expect(choosesSale({ ...reading(), statusUnreachable: true })).toBe(false)
    // Commands that cannot be read look like paper.
    for (const controlProblem of ["damaged", "unreachable"] as const)
      expect(choosesSale({ ...reading(), controlProblem })).toBe(false)
  })
})

/** What a start says of `DEFAULT_LIMITS`. */
const STANDARD_LIMITS =
  "An order is for 10 contracts at most. It stops for the day after losing $25.00."

describe("what an action will do", () => {
  it("says that stop now ends the run and holds what is held", () => {
    expect(actionWords("stop", reading(), NOW)).toEqual([
      "The bot opens nothing new, and every waiting order is canceled.",
      "What it holds stays open until the result.",
    ])
  })

  it("says that stop now sells what is held when that is switched on", () => {
    expect(
      actionWords("stop", reading({}, { flattenOnStop: true }), NOW)[1]
    ).toBe("It then sells what it holds, for up to 5¢ less than the best bid.")
  })

  it("says that nobody carries out a stop while the bot is not running", () => {
    expect(actionWords("stop", reading(), NOW + 2 * MINUTE).at(-1)).toBe(
      "The bot is not running, so nobody carries this out now. It waits in file storage until a bot starts and reads it. Orders that still wait at the exchange expire within seconds by themselves."
    )
    expect(actionWords("limits", reading(null), NOW).at(-1)).toBe(
      "No bot has reported yet, so nobody carries this out now. It waits in file storage until a bot starts and reads it."
    )
  })

  it("says what a start trades and with whose money, also without a choice", () => {
    const first =
      "The bot trades Learned odds 5: favorites, pays up to 10¢ more with paper money. No real money is involved."
    // This bot trades the size in the rule, within the limits that are stored.
    expect(actionWords("arm", reading(), NOW)).toEqual([first, STANDARD_LIMITS])
    expect(actionWords("arm", reading(null, { plan: null }), NOW)).toEqual([
      first,
      "There are no trading settings yet, so this start sets them. The edge picks the size of each trade, at 50% of the Kelly stake. The stake follows the edge that the bot's own trades bring in. There is no smallest and no largest trade. The limits change with them. There is no limit on a loss.",
      "No bot has reported yet. The start waits in file storage, and a bot that reads it while it lasts begins to trade.",
    ])
    // Whatever was assigned stays: a start never puts another rule on duty.
    const chosen = { ...defaultPlan(), rule: LEARNED_ODDS }
    expect(actionWords("arm", reading({}, { plan: chosen }), NOW)).toEqual([
      "The bot trades Learned odds 1: once a window with paper money. No real money is involved.",
      STANDARD_LIMITS,
    ])
    expect(actionWords("arm", reading({}, { mode: "demo" }), NOW)[0]).toContain(
      "play money on Kalshi's demo exchange"
    )
  })

  it("says what the first start sets, once, and only to a bot that reads it", () => {
    const line = (control: Partial<BotControl>, status = { money: null }) =>
      actionWords("arm", reading(status, control), NOW).slice(1)
    expect(line({})).toEqual([
      "There are no trading settings yet, so this start sets them. The edge picks the size of each trade, at 50% of the Kelly stake. The stake follows the edge that the bot's own trades bring in. There is no smallest and no largest trade. The limits change with them. There is no limit on a loss.",
    ])
    const chosen = { ...DEFAULT_LIMITS, maxOrderContracts: 100 }
    expect(line({ limits: chosen })).toEqual([
      "An order is for 100 contracts at most. It stops for the day after losing $25.00.",
      "There are no trading settings yet, so this start sets them. The edge picks the size of each trade, at 50% of the Kelly stake. The stake follows the edge that the bot's own trades bring in. There is no smallest and no largest trade. The limits stay as they are.",
    ])
    // Settings that are there stay, so the start says what they do.
    expect(line({ money: DEFAULT_MONEY, limits: PAPER_LIMITS })).toEqual([
      "The edge picks the size of each trade, at 50% of the Kelly stake. The stake follows the edge that the bot's own trades bring in. There is no smallest and no largest trade. There is no limit on what it may lose in a day.",
    ])
    expect(line({ mode: "demo" })).toEqual([STANDARD_LIMITS])
    // An older bot leaves the money settings out of its status. Its start removes them, with every share of the account in them.
    const shared = { ...DEFAULT_MONEY, shares: { maxDailyLoss: 0.2 } }
    expect(
      actionWords("arm", reading({}, { money: shared }), NOW).slice(1)
    ).toEqual([
      STANDARD_LIMITS,
      "This version of the bot cannot read the trading settings, so this start removes them. Each trade then has the size in the rule.",
    ])
  })

  it("says before a start with real money whether the bot moves the cash at Kalshi", () => {
    const lines = (status: Partial<BotStatusDetails>, moveCash?: boolean) => {
      const money = {
        ...DEFAULT_MONEY,
        bankroll: 0,
        ...(moveCash === false && { moveCash }),
      }
      const control = { mode: "live", money } as const
      return actionWords(
        "arm",
        reading({ money, mode: "live", ...status }, control),
        NOW
      ).join(" ")
    }
    expect(lines({ movesCash: true })).toContain(
      "The bot moves the account's cash to the part of Kalshi where it trades."
    )
    expect(lines({ movesCash: true }, false)).toContain(
      "The bot leaves the cash in other parts of the Kalshi account where it is."
    )
    // An older bot moves none, whatever is set, and Kalshi lets one in a numbered subaccount move none.
    expect(lines({})).not.toMatch(/cash/)
    expect(lines({ movesCash: false })).not.toMatch(/cash/)
  })

  it("says before a start when a limit is smaller than one trade", () => {
    // Ten contracts cost less than a smallest trade of $10 at any price.
    const limits = { ...PAPER_LIMITS, maxOrderContracts: 10 }
    const money = { ...DEFAULT_MONEY, minTrade: 10_000_000 }
    expect(
      actionWords("arm", reading({ money }, { money, limits }), NOW).slice(1)
    ).toEqual([
      "The edge picks the size of each trade, at 50% of the Kelly stake. The stake follows the edge that the bot's own trades bring in. A trade is $10.00 at least. An order is for 10 contracts at most. There is no limit on what it may lose in a day.",
      "The limit for contracts per order is smaller than one trade.",
    ])
    // What a new account starts with says nothing of the kind.
    expect(
      actionWords(
        "arm",
        reading({ money: DEFAULT_MONEY }, { money: DEFAULT_MONEY, limits }),
        NOW
      ).slice(1)
    ).toEqual([
      "The edge picks the size of each trade, at 50% of the Kelly stake. The stake follows the edge that the bot's own trades bring in. There is no smallest and no largest trade. An order is for 10 contracts at most. There is no limit on what it may lose in a day.",
    ])
  })

  it("holds a trade against what the account is worth now, not against what it began with", () => {
    const larger = "One trade is larger than the whole account."
    // $150 in each trade, in a paper account that began with $100.
    const money = {
      ...DEFAULT_MONEY,
      sizing: { kind: "dollars", dollars: 150_000_000 },
    } as const
    const size =
      "Each trade is for $150.00. There is no limit on what it may lose in a day."
    const control = { money, limits: PAPER_LIMITS }
    const start = (cash: number) =>
      actionWords("arm", reading({ money, cash }, control), NOW).slice(1)
    expect(start(100_000_000)).toEqual([size, larger])
    expect(start(200_000_000)).toEqual([size])
    // Before the bot has said anything, the account is worth what it starts with.
    expect(actionWords("arm", reading(null, control), NOW)).toContain(larger)
  })

  it("says what clearing an order does, and where to look first", () => {
    expect(actionWords("clear", reading(), NOW)).toEqual([
      "Clearing tells the bot to count this order as over, with nothing more traded. Nothing is sent to the exchange.",
      "It was an order on paper, so no real money is in it.",
      "If a trade turns up later all the same, the bot still books it. Once no order is left without an answer, the bot goes on by itself.",
    ])
    // The order went where the bot trades, not where the next run will.
    expect(
      actionWords("clear", reading({ mode: "demo" }, { mode: "paper" }), NOW)[1]
    ).toContain("Look at your demo account first")
    expect(actionWords("clear", reading(), NOW + 2 * MINUTE).at(-1)).toContain(
      "The bot is not running, so nobody carries this out now."
    )
  })

  it("says that real money cannot be started while no bot is there, and lets a start on paper wait", () => {
    const real = (status: Partial<BotStatus> | null): BotReading => ({
      ...reading(status, { mode: "live" }),
      side: "real",
    })
    const none =
      "No bot for real money has reported yet, so it cannot be started. Start or update the bot's program first."
    const gone =
      "The bot's program is not running, so real money cannot be started. Start the program first."
    expect(noBotForReal(real(null), NOW)).toBe(none)
    expect(actionWords("arm", real(null), NOW).at(-1)).toBe(none)
    expect(noBotForReal(real({}), NOW)).toBeNull()
    expect(noBotForReal(real({}), NOW + 2 * MINUTE)).toBe(gone)
    expect(actionWords("arm", real({}), NOW + 2 * MINUTE).at(-1)).toBe(gone)
    expect(
      noBotForReal({ ...real(null), statusUnreachable: true }, NOW)
    ).toContain("File storage does not answer")
    // A problem can be what ended the last run. The next start clears it.
    const problem = "Too many orders failed."
    expect(noBotForReal(real({ runId: "run-1", problem }), NOW)).toBeNull()
    expect(actionWords("arm", real({ runId: null }), NOW).at(-1)).toContain(
      "Whether the key at Kalshi may trade"
    )
    expect(noBotForReal(reading(null), NOW)).toBeNull()
    expect(actionWords("arm", reading({}), NOW + 2 * MINUTE).at(-1)).toContain(
      "The start waits in file storage"
    )
  })

  /** A start with real money, by a bot that reads the trading settings. */
  const startReal = (
    limits: BotControl["limits"],
    money: BotControl["money"] = REAL_MONEY,
    status: Partial<BotStatus> = {}
  ): string[] =>
    actionWords(
      "arm",
      {
        ...reading(
          { mode: "live", money, ...status },
          { mode: "live", limits, money }
        ),
        side: "real",
      },
      NOW
    )
  const REAL_START =
    "The bot buys and sells on your Kalshi account by itself, with real money. It trades Learned odds 5: favorites, pays up to 10¢ more."
  const BY_THE_EDGE =
    "The edge picks the size of each trade, at 50% of the Kelly stake. The stake follows the edge that the bot's own trades bring in."

  it("says before a start with real money how each trade is sized and what ends a day", () => {
    const set = {
      ...DEFAULT_LIMITS,
      maxOrderContracts: 10,
      maxDailyLoss: 60_000_000,
    }
    // It says what the settings do, and nothing else.
    expect(startReal(set)).toEqual([
      REAL_START,
      `${BY_THE_EDGE} There is no smallest and no largest trade. An order is for 10 contracts at most. It stops for the day after losing $60.00.`,
    ])
    expect(startReal(REAL_LIMITS)[1]).toBe(
      `${BY_THE_EDGE} There is no smallest and no largest trade. There is no limit on what it may lose in a day.`
    )
    const ten = {
      ...REAL_MONEY,
      sizing: { kind: "contracts", contracts: 10 },
      maxTrade: 25_000_000,
    } as const
    expect(startReal(set, ten)[1]).toBe(
      "Each trade is for 10 contracts. A trade is $25.00 at most. An order is for 10 contracts at most. It stops for the day after losing $60.00."
    )
    // Amounts that are shares of the account are said as shares.
    const shared = {
      ...REAL_MONEY,
      shares: { maxTrade: 0.1, maxDailyLoss: 0.2 },
    }
    expect(startReal(REAL_LIMITS, shared)[1]).toBe(
      `${BY_THE_EDGE} A trade is 10% of the account at most. It stops for the day after losing 20% of the account when the day began.`
    )
    // A size that is the same each time needs no word about bounds that are not there.
    const twenty = {
      ...REAL_MONEY,
      sizing: { kind: "contracts", contracts: 20 },
    } as const
    expect(
      startReal({ ...REAL_LIMITS, maxOrderContracts: 20 }, twenty)[1]
    ).toBe(
      "Each trade is for 20 contracts. An order is for 20 contracts at most. There is no limit on what it may lose in a day."
    )
    expect(
      startReal({ ...REAL_LIMITS, maxOrderContracts: 0.29 }, twenty)[1]
    ).toContain("An order is for 0.29 contracts at most.")
    // Where the stake does not follow the measured edge, nothing says that it does.
    const fixed = { ...REAL_MONEY, edge: { ...DEFAULT_EDGE, follows: false } }
    expect(startReal(REAL_LIMITS, fixed)[1]).toBe(
      "The edge picks the size of each trade, at 50% of the Kelly stake. There is no smallest and no largest trade. There is no limit on what it may lose in a day."
    )
  })

  it("starts a real account that holds $1 with what a new account starts with, and with no line about a problem", () => {
    for (const cash of [1_000_000, 0, 250_000_000_000])
      expect(startReal(REAL_LIMITS, REAL_MONEY, { cash })).toEqual([
        REAL_START,
        `${BY_THE_EDGE} There is no smallest and no largest trade. There is no limit on what it may lose in a day.`,
      ])
    // A sum that the account does not hold is said, once the bot has read what is there.
    const five = {
      ...REAL_MONEY,
      sizing: { kind: "dollars", dollars: 5_000_000 },
    } as const
    const larger = "One trade is larger than the whole account."
    expect(startReal(REAL_LIMITS, five, { cash: 1_000_000 })).toContain(larger)
    expect(startReal(REAL_LIMITS, five, { cash: 5_000_000 })).not.toContain(
      larger
    )
    // An account that the bot has not read yet looks empty, and nothing is said about it.
    expect(startReal(REAL_LIMITS, five, { cash: 0 })).not.toContain(larger)
  })

  it("says what a start with real money sets when there are no trading settings", () => {
    // Commands from before real money had settings, or after an older bot's start took them out.
    expect(startReal(REAL_LIMITS, null)).toEqual([
      REAL_START,
      "There is no limit on what it may lose in a day.",
      `${BY_THE_EDGE.replace("The edge", "There are no trading settings yet, so this start sets them. The edge")} There is no smallest and no largest trade. The limits stay as they are.`,
    ])
    // A bot that cannot read trading settings trades the size in the rule, so no size is named.
    const older = reading(
      { mode: "live" },
      { mode: "live", limits: REAL_LIMITS }
    )
    expect(actionWords("arm", { ...older, side: "real" }, NOW)).toEqual([
      REAL_START,
      "There is no limit on what it may lose in a day.",
    ])
    // Its start sets no limits, so the ones that nobody chose stay.
    const untouched = reading({ mode: "live" }, { mode: "live" })
    expect(actionWords("arm", { ...untouched, side: "real" }, NOW)).toEqual([
      REAL_START,
      STANDARD_LIMITS,
    ])
  })

  it("says what the trading settings change, and where the account is", () => {
    const today = { money: null, openEnds: true }
    const settings = (side: Partial<BotStatus & BotStatusDetails>) =>
      actionWords("money", reading(side, { mode: side.mode ?? "paper" }), NOW)
    expect(settings({ ...today, mode: "live" })).toEqual([
      "The strategy decides what to buy and when. You decide everything about the money, and the bot goes by these settings alone.",
      "The account is the one at Kalshi. New settings apply from the bot's next look, also to a run that is under way.",
      "Leave a limit empty for no limit.",
    ])
    // On paper only the account is another one.
    expect(settings(today)).toEqual([
      "The strategy decides what to buy and when. You decide everything about the money, and the bot goes by these settings alone.",
      "New settings apply from the bot's next look, also to a run that is under way.",
      "Leave a limit empty for no limit.",
    ])
    // An older bot cannot read an empty limit.
    expect(settings({ money: null })).toHaveLength(2)
  })

  it("says before a start on paper what the same settings do, in the words of a start with real money", () => {
    const five = { kind: "dollars", dollars: 5_000_000 } as const
    const cases = [
      { money: REAL_MONEY, limits: REAL_LIMITS },
      {
        money: { ...REAL_MONEY, sizing: five, maxTrade: 25_000_000 },
        limits: { ...REAL_LIMITS, maxOrderContracts: 10 },
      },
      {
        money: { ...REAL_MONEY, shares: { maxTrade: 0.1, maxDailyLoss: 0.2 } },
        limits: REAL_LIMITS,
      },
      {
        money: REAL_MONEY,
        limits: { ...REAL_LIMITS, maxDailyLoss: 60_000_000 },
      },
    ]
    const cash = 100_000_000
    for (const { money, limits } of cases) {
      const own = { ...money, bankroll: cash }
      const paper = actionWords(
        "arm",
        reading({ money: own, cash }, { money: own, limits }),
        NOW
      )
      const real = startReal(limits, money, { cash })
      expect(paper).toHaveLength(2)
      expect(paper.slice(1)).toEqual(real.slice(1))
    }
  })

  it("says before a first start on paper what a first start with real money says", () => {
    const first = `There are no trading settings yet, so this start sets them. ${BY_THE_EDGE} There is no smallest and no largest trade.`
    const cases = [
      // Limits that the owner set before the first start stay, and can end a day.
      {
        limits: { ...DEFAULT_LIMITS, maxOrderContracts: 100 },
        says: [
          "An order is for 100 contracts at most. It stops for the day after losing $25.00.",
          `${first} The limits stay as they are.`,
        ],
      },
      {
        limits: PAPER_LIMITS,
        says: [
          "There is no limit on what it may lose in a day.",
          `${first} The limits stay as they are.`,
        ],
      },
      // The start sets both, and says so once.
      {
        limits: DEFAULT_LIMITS,
        says: [
          `${first} The limits change with them. There is no limit on a loss.`,
        ],
      },
    ]
    for (const { limits, says } of cases) {
      const paper = reading({ money: null }, { money: null, limits })
      expect(actionWords("arm", paper, NOW).slice(1)).toEqual(says)
      expect(startReal(limits, null).slice(1)).toEqual(says)
    }
  })

  it("says whose money each of the two bots trades", () => {
    expect(SIDE_WORDS.real).toContain("your money")
    expect(SIDE_WORDS.paper).toContain("No real money")
  })
})

describe("cash that the bot cannot use", () => {
  it("is named with its sum and the reason", () => {
    expect(elsewhereWords({ cashElsewhere: 25_500_000 })).toBe(
      "The bot can't use $25.50 of your balance yet: Kalshi keeps it ready for other contracts."
    )
  })

  it("says that the bot moves it, or why it does not, for a bot that can", () => {
    const there = { cashElsewhere: 25_500_000, movesCash: true }
    expect(elsewhereWords(there)).toBe(
      "The bot is getting $25.50 of your balance ready for its contracts."
    )
    const cashStuck = "The bot moves it once it trades."
    expect(elsewhereWords({ ...there, cashStuck })).toBe(
      `The bot can't use $25.50 of your balance yet: Kalshi keeps it ready for other contracts. ${cashStuck}`
    )
  })

  it("is not mentioned while there is less than a cent, or a bot does not say", () => {
    expect(elsewhereWords({ cashElsewhere: 9_900 })).toBeNull()
    expect(elsewhereWords({ cashElsewhere: 0 })).toBeNull()
    expect(elsewhereWords({})).toBeNull()
  })
})

describe("what could not be read", () => {
  it("is nothing when all was read", () => {
    expect(readingProblems(reading())).toEqual([])
  })

  it("says that a running bot goes on with its last commands when they are damaged", () => {
    expect(
      readingProblems({
        controlProblem: "damaged",
        lost: ["plan", "money", "limits"],
        statusUnreachable: false,
      })
    ).toEqual([
      "The bot's commands in file storage are damaged. A bot that is running goes on with the last ones it read, until you stop it. The strategy, the trade size and the limits that you chose are lost. Assign a strategy on the Strategies page and save the trading settings again. Then start the bot.",
    ])
  })

  it("says what is still lost once a part of it is saved again", () => {
    const problems = (lost: OwnChoice[]) =>
      readingProblems({ controlProblem: null, lost, statusUnreachable: false })
    expect(problems(["plan"])).toEqual([
      "The bot's commands in file storage were damaged. The strategy that you chose is lost. Assign a strategy on the Strategies page. Then start the bot.",
    ])
    expect(problems(["money"])).toEqual([
      "The bot's commands in file storage were damaged. The trade size that you chose is lost. Save the trading settings again. Then start the bot.",
    ])
    expect(problems([])).toEqual([])
  })

  it("does not say that a start trades the standard settings while the owner's are lost", () => {
    const off = { enabled: false, plan: null }
    const live = { ...off, mode: "live" as const }
    for (const lost of [["plan", "money", "limits"], ["limits"]] as const)
      for (const damaged of [
        reading({ state: "off" }, live),
        reading({}, off),
      ]) {
        const one = { ...damaged, lost }
        expect(runningWords(one)).toBeNull()
        expect(actionWords("arm", one, NOW)).toEqual([lostWords(lost)])
      }
    // The form starts from the standard settings, and says so.
    const settings = (lost: OwnChoice[]) =>
      actionWords("money", { ...reading({}, live), lost }, NOW).join(" ")
    expect(settings(["money"])).toContain("the fields start from the standard")
    expect(settings(["plan"])).not.toContain("the standard")
  })

  it("says once that file storage did not answer", () => {
    expect(
      readingProblems({
        controlProblem: "unreachable",
        statusUnreachable: true,
      })
    ).toHaveLength(1)
  })
})

const entryOf = (seq: number, line: SignalLine): SignalEntry => ({
  seq,
  prev: ZEROS,
  hash: ZEROS,
  line,
})

const QUOTE = {
  ts: NOW - 400,
  bid: 6_300,
  bidQty: 4_200,
  ask: 6_500,
  askQty: 3_100,
}

const SIGNAL: Extract<SignalLine, { kind: "signal" }> = {
  kind: "signal",
  ts: NOW,
  runId: "run-1",
  ticker: TICKER,
  closeTs: NOW + 8 * MINUTE,
  side: "no",
  reason: "The combined odds beat the price by 2.2¢ after the fee",
  quote: QUOTE,
  book: null,
  model: 0.58,
  blended: 0.598,
  index: 88_455.9,
  order: {
    clientId: "run-1-2",
    book: "ask",
    price: 6_300,
    qty: 1_000,
    expiresTs: NOW + 3 * SECOND,
  },
  refused: null,
}

describe("a line of the signal log", () => {
  it("says what a signal bought, at the price of the side that was bought", () => {
    expect(logWords(entryOf(9, SIGNAL))).toEqual({
      title: "Signal: buy NO of Bitcoin, 2:15 – 2:30 PM",
      detail:
        "The combined odds beat the price by 2.2¢ after the fee. Order for 10 contracts at 37¢.",
    })
  })

  it("says what a sale offers that waits at the target, and not that it buys the other side", () => {
    const sale = { ...SIGNAL, reason: WAITING_AT_TARGET }
    expect(logWords(entryOf(9, sale))).toEqual({
      title: "Signal: sell YES of Bitcoin, 2:15 – 2:30 PM",
      detail: "Waiting at the profit target. Order for 10 contracts at 63¢.",
    })
    expect(
      logWords(
        entryOf(9, { ...sale, order: null, refused: "The market is closed." })
      )
    ).toEqual({
      title: "Signal held back by a limit: sell YES of Bitcoin, 2:15 – 2:30 PM",
      detail: "Waiting at the profit target. The market is closed.",
    })
  })

  it("adds what the signal cost and what it was worth three minutes later", () => {
    const cost: SignalCost = {
      seq: 9,
      ts: NOW,
      ticker: TICKER,
      side: "no",
      quoted: 3_700,
      filledQty: 1_000,
      paid: 3_700,
      paidWithFee: 3_870,
      rounding: 0,
      after: { 60000: 3_700, 180000: 3_500, 300000: null },
      after3m: "both_sides",
      gain3m: -370,
    }
    expect(logWords(entryOf(9, SIGNAL), cost).detail).toBe(
      "The combined odds beat the price by 2.2¢ after the fee. Order for 10 contracts at 37¢. It saw 37¢ on offer. It paid 38.7¢ a contract with the fee. Three minutes later the contract stood at 35.0¢: −3.7¢."
    )
  })

  it("says which limit held a signal back", () => {
    expect(
      logWords(
        entryOf(8, {
          ...SIGNAL,
          side: "yes",
          order: null,
          refused: "The price is 2.4 seconds old. The limit is 2 seconds.",
        })
      )
    ).toEqual({
      title: "Signal held back by a limit: buy YES of Bitcoin, 2:15 – 2:30 PM",
      detail:
        "The combined odds beat the price by 2.2¢ after the fee. The price is 2.4 seconds old. The limit is 2 seconds.",
    })
  })

  it("words the other kinds of line", () => {
    expect(
      logWords(
        entryOf(1, {
          kind: "run",
          ts: NOW,
          runId: "run-1",
          mode: "paper",
          rule: { checksum: "r1-abc", counted: false },
          limits: DEFAULT_LIMITS,
        })
      )
    ).toEqual({
      title: "A run started",
      detail:
        "With paper money, on the rule r1-abc. It does not count as proof.",
    })
    expect(
      logWords(
        entryOf(10, {
          kind: "fill",
          ts: NOW,
          signal: 9,
          clientId: "run-1-2",
          price: 6_300,
          qty: 1_000,
          fee: 170_000,
          maker: false,
          fillTs: NOW - 40,
        })
      )
    ).toEqual({
      title: "Filled 10 contracts for the signal in line 9",
      detail: "YES price 63¢, fee $0.17, as the order that took.",
    })
    // 0.07 x 0.63 x 0.37 x 0.16 is a quarter of a cent.
    expect(
      logWords(
        entryOf(10, {
          kind: "fill",
          ts: NOW,
          signal: 9,
          clientId: "run-1-2",
          price: 6_300,
          qty: 16,
          fee: 2_611,
          maker: false,
          fillTs: NOW - 40,
        })
      )
    ).toEqual({
      title: "Filled 0.16 contracts for the signal in line 9",
      detail: "YES price 63¢, fee under 1¢, as the order that took.",
    })
    expect(
      logWords(
        entryOf(11, {
          kind: "order",
          ts: NOW,
          signal: 9,
          clientId: "run-1-2",
          status: "rejected",
          filledQty: 0,
          error: "The exchange said no.",
        })
      )
    ).toEqual({
      title: "Order of line 9 is over: refused by the exchange",
      detail: "0 contracts filled. The exchange said no.",
    })
    expect(
      logWords(
        entryOf(12, {
          kind: "quote",
          ts: NOW,
          signal: 9,
          ticker: TICKER,
          afterMs: 180_000,
          quote: QUOTE,
          why: null,
        })
      )
    ).toEqual({
      title: "Price 3 minutes after the signal in line 9",
      detail: "Bid 63¢, offer 65¢ for YES of Bitcoin, 2:15 – 2:30 PM.",
    })
    expect(
      logWords(
        entryOf(13, {
          kind: "quote",
          ts: NOW,
          signal: 9,
          ticker: TICKER,
          afterMs: 300_000,
          quote: null,
          why: "Nobody was bidding at that moment.",
        })
      ).detail
    ).toBe("Nobody was bidding at that moment.")
    expect(
      logWords(
        entryOf(14, {
          kind: "stop",
          ts: NOW,
          runId: "run-1",
          reason: "expired",
          note: "The time you allowed it to trade is over.",
        })
      )
    ).toEqual({
      title: "The run ended: permission ran out",
      detail: "The time you allowed it to trade is over.",
    })
    const changed = logWords(
      entryOf(15, {
        kind: "limits",
        ts: NOW,
        runId: "run-1",
        limits: { ...DEFAULT_LIMITS, maxOpenOrders: 2 },
      })
    )
    expect(changed.title).toBe("The limits changed")
    expect(changed.detail).toMatch(
      /^From here on: most contracts in one order /
    )
    expect(changed.detail).toContain(", waiting orders 2, ")
  })
})

describe("the limit changes of a run", () => {
  it("name every limit that is new, against the one before it", () => {
    const first = {
      ...DEFAULT_LIMITS,
      maxOpenOrders: 2,
      maxDailyLoss: 25_000_000,
    }
    const limits = {
      ...DEFAULT_LIMITS,
      maxOpenOrders: 5,
      maxDailyLoss: 500_000_000,
    }
    expect(
      limitChangeWords({
        limits,
        limitChanges: [
          { ts: NOW, limits: first },
          { ts: NOW + MINUTE, limits: { ...first, maxOpenOrders: 3 } },
        ],
      })
    ).toEqual([
      {
        ts: NOW,
        words: "Loss in a day: $25.00, was $500.00. Waiting orders: 2, was 5.",
      },
      { ts: NOW + MINUTE, words: "Waiting orders: 3, was 2." },
    ])
  })
})

describe("the result of the chain check", () => {
  const head = { seq: 13, hash: "a".repeat(64) }
  const passed: LogCheck = {
    ts: NOW,
    ok: true,
    count: 13,
    head,
    expected: head,
    at: null,
    problem: null,
    checkpoint: null,
    notes: [],
  }

  it("says that it passed, how much was read and when", () => {
    expect(checkWords(passed, 13)).toEqual({
      ok: true,
      title: "The chain check passed",
      detail:
        "All 13 lines were read at 2:22:30 PM. Each follows the one before it and none was changed, and the log ends where the bot says it ends.",
      open: null,
    })
  })

  it("does not pass off lines that an earlier check read as read again", () => {
    expect(checkWords({ ...passed, count: 3, checkpoint: 12_000 }, 13)).toEqual(
      {
        ok: true,
        title: "The chain check passed",
        detail:
          "The newest 3 lines were read at 2:22:30 PM. Each follows the one before it and none was changed, and the log ends where the bot says it ends. The lines up to 12,000 were read by earlier checks.",
        open: null,
      }
    )
  })

  it("says what else was not as it should be", () => {
    const notes = ["The checkpoint does not fit."]
    expect(checkWords({ ...passed, notes }, 13).open).toBe(notes[0])
    expect(checkWords({ ...passed, ok: false, notes }, 13).detail).toMatch(
      / The checkpoint does not fit\.$/
    )
  })

  it("does not pass off lines written since as checked", () => {
    expect(checkWords(passed, 15).open).toBe(
      "2 more lines were written since. Check again to include them."
    )
    expect(checkWords(passed, 14).open).toContain(
      "1 more line was written since."
    )
  })

  it("says that there was no status to compare the end with", () => {
    expect(checkWords({ ...passed, expected: null }, null).detail).toContain(
      "There is no status to compare its end with."
    )
  })

  it("says that an empty log is empty", () => {
    expect(
      checkWords(
        { ...passed, count: 0, head: { seq: 0, hash: ZEROS }, expected: null },
        null
      )
    ).toMatchObject({ ok: true, title: "The signal log is empty" })
  })

  it("says where it is broken, why, and what to do", () => {
    expect(
      checkWords(
        {
          ...passed,
          ok: false,
          at: 9,
          problem: "Line 9 was changed after it was written.",
        },
        13
      )
    ).toEqual({
      ok: false,
      title: "The signal log is broken at line 9",
      detail:
        "Line 9 was changed after it was written. Checked at 2:22:30 PM. From there on the log cannot be trusted. Find out what changed it before you start the bot again.",
      open: null,
    })
  })

  it("says that lines are missing at the end", () => {
    expect(
      checkWords(
        { ...passed, ok: false, at: null, problem: "The log ends too early." },
        15
      ).title
    ).toBe("The signal log is broken: lines are missing at the end")
  })
})

describe("what was asked for and what the bot goes by", () => {
  const most = LIMIT_FIELDS.find(({ key }) => key === "maxOrderContracts")
  if (!most) throw new Error("There is no such limit.")
  const asked = (maxOrderContracts: number, revision = CONTROL.revision) => ({
    control: {
      ...CONTROL,
      revision,
      limits: { ...DEFAULT_LIMITS, maxOrderContracts },
    },
    status: STATUS,
  })

  it("names the server's limit once the bot has read the newest limits", () => {
    expect(askedWords(asked(10), most)).toBeNull()
    expect(askedWords(asked(100), most)).toBe(
      "You asked for 100. The bot's server allows 10"
    )
    expect(askedWords(asked(100, NOW), most)).toBe("You asked for 100")
    expect(askedWords({ ...asked(100), status: null }, most)).toBeNull()
  })

  it("knows a limit that is off from one that is not known", () => {
    const daily = LIMIT_FIELDS.find(({ key }) => key === "maxDailyLoss")
    if (!daily) throw new Error("The field is not there.")
    const limited = (maxDailyLoss: number | null) => ({
      ...DEFAULT_LIMITS,
      maxDailyLoss,
    })
    const both = (inForce: number | null, wanted: number | null) =>
      askedWords(
        reading(
          { mode: "live", limits: limited(inForce) },
          { mode: "live", limits: limited(wanted), revision: NOW }
        ),
        daily
      )
    expect(both(60_000_000, null)).toBe("You asked for no limit")
    expect(both(null, 60_000_000)).toBe("You asked for $60.00")
    expect(both(null, null)).toBeNull()
  })
})

describe("a limit as the Setup tab lists it", () => {
  const field = (key: string) => {
    const found = LIMIT_FIELDS.find((one) => one.key === key)
    if (!found) throw new Error("There is no such limit.")
    return found
  }
  const daily = field("maxDailyLoss")
  const most = field("maxOrderContracts")
  const limited = (changes: Partial<BotControl["limits"]>) => ({
    ...PAPER_LIMITS,
    ...changes,
  })

  it("is the sum the bot goes by, with what was asked for when that differs", () => {
    const set = limited({ maxDailyLoss: 60_000_000, maxOrderContracts: 100 })
    const same = reading({ limits: set }, { limits: set })
    expect(limitLine(same, daily)).toEqual({ value: "$60.00", note: null })
    expect(limitLine(same, most)).toEqual({ value: "100", note: null })
    const stricter = reading(
      { limits: limited({ maxOrderContracts: 10 }) },
      { limits: set }
    )
    expect(limitLine(stricter, most)).toEqual({
      value: "10",
      note: "You asked for 100. The bot's server allows 10",
    })
    const open = reading({ limits: PAPER_LIMITS }, { limits: PAPER_LIMITS })
    expect(limitLine(open, daily)).toEqual({ value: "No limit", note: null })
  })

  it("is the sum that a share of the account comes to right now, with the share below it", () => {
    const money = { ...DEFAULT_MONEY, shares: { maxDailyLoss: 0.2 } }
    const control = { money, limits: PAPER_LIMITS }
    // The bot worked it out: 20% of the $100 that the account was worth when the day began.
    const worked = reading(
      { money, limits: limited({ maxDailyLoss: 20_000_000 }) },
      control
    )
    expect(limitLine(worked, daily)).toEqual({
      value: "$20.00",
      note: "20% of the account when the day began",
    })
    // The other limits are no shares.
    expect(limitLine(worked, field("maxDrawdown"))).toEqual({
      value: "No limit",
      note: null,
    })
    // Until the bot has worked it out, the share itself is what there is to say.
    expect(limitLine(reading(null, control), daily)).toEqual({
      value: "20% of the account when the day began",
      note: null,
    })
  })

  it("says what the bot goes by until it has read a share, and the share as what was asked for", () => {
    const money = { ...DEFAULT_MONEY, shares: { maxDailyLoss: 0.2 } }
    // The settings are newer than the bot's last word.
    const control = { money, limits: PAPER_LIMITS, revision: NOW }
    const before = (maxDailyLoss: number | null) =>
      limitLine(
        reading({ money, limits: limited({ maxDailyLoss }) }, control),
        daily
      )
    expect(before(500_000_000)).toEqual({
      value: "$500.00",
      note: "You asked for 20% of the account when the day began",
    })
    expect(before(null)).toEqual({
      value: "No limit",
      note: "You asked for 20% of the account when the day began",
    })
  })

  it("is no share where the size in the rule trades", () => {
    const money = { ...DEFAULT_MONEY, shares: { maxDailyLoss: 0.2 } }
    const demo = reading(null, { mode: "demo", money, limits: PAPER_LIMITS })
    expect(limitLine(demo, daily)).toEqual({ value: "No limit", note: null })
  })
})

describe("the measured edge on the Setup tab", () => {
  const sentence =
    "The trades and the rule's own estimate together come to 65% of the edge the rule expected, so stakes are at 65%."
  // Made-up numbers: 1,000 settled orders that made $9.00 of the $30.00 the strategy expected.
  const edge: EdgeStatus = {
    share: 0.65,
    measured: 0.3,
    orders: 1_000,
    contracts: 1_000,
    expected: 30_000_000,
    made: 9_000_000,
    follows: true,
    sentence,
  }
  const SETTING =
    "The strategy's own estimate counts for 1,000 settled orders, and a result counts half after 30 days."
  const words = (
    status: Partial<BotStatus & BotStatusDetails> | null,
    control: Partial<BotControl> = {}
  ) =>
    edgeWords(
      reading(status === null ? null : { shares: true, ...status }, {
        money: DEFAULT_MONEY,
        limits: PAPER_LIMITS,
        ...control,
      })
    )

  it("shows what the trades made, what the strategy expected, and the settled orders behind it", () => {
    expect(words({ edge })).toEqual({
      figures: [
        {
          label: "Trades made",
          value: "+$9.00",
          note: "The strategy expected $30.00",
          amount: 9_000_000,
        },
        {
          label: "Settled orders",
          value: "1,000",
          note: "Older ones count less",
        },
        {
          label: "Stakes are at",
          value: "65%",
          note: "Of the size by your settings",
        },
      ],
      line: sentence,
      about: SETTING,
    })
  })

  it("says a loss with its sign, and a share at either end in words", () => {
    const lost = words({
      edge: { ...edge, share: 0, measured: -0.2, made: -6_000_000 },
    })
    expect(lost?.figures[0]).toMatchObject({
      value: "−$6.00",
      amount: -6_000_000,
    })
    // With none of the edge the bot still buys a hundredth of a contract on a signal.
    expect(lost?.figures[2]).toEqual({
      label: "Stakes are at",
      value: "0.01 contracts",
      note: "On each signal",
    })
    // The owner's smallest trade is more than that, and it holds for this stake too.
    for (const least of [
      { minTrade: 10_000_000 },
      { shares: { minTrade: 0.01 } },
    ])
      expect(
        words(
          { edge: { ...edge, share: 0, measured: -0.2 } },
          { money: { ...DEFAULT_MONEY, ...least } }
        )?.figures[2]?.value
      ).toBe("Your smallest trade")
    const stakes = (share: number) =>
      words({ edge: { ...edge, share, measured: share } })?.figures[2]?.value
    expect(stakes(1)).toBe("100%")
    // Close to an end is not the end.
    expect(stakes(0.999)).toBe("more than 99%")
    expect(stakes(0.001)).toBe("less than 1%")
    // Orders fade, so there can be less than one of them.
    const faded = words({ edge: { ...edge, orders: 0.25 } })
    expect(faded?.figures[1]?.value).toBe("Less than 1")
    expect(words({ edge: { ...edge, orders: 12.6 } })?.figures[1]?.value).toBe(
      "13"
    )
  })

  it("says how the stake follows it, by the owner's setting", () => {
    const own = {
      ...DEFAULT_MONEY,
      edge: { follows: true, priorOrders: 1, halfLifeDays: 1 },
    }
    expect(words({ edge }, { money: own })?.about).toBe(
      "The strategy's own estimate counts for 1 settled order, and a result counts half after 1 day."
    )
    const off = {
      ...DEFAULT_MONEY,
      edge: { ...DEFAULT_EDGE, follows: false },
    }
    const apart = { ...edge, follows: false, sentence: "Said by the bot." }
    expect(words({ edge: apart }, { money: off })).toMatchObject({
      figures: [
        {},
        {},
        {
          label: "Stakes are at",
          value: "100%",
          note: "They do not follow the measured edge",
        },
      ],
      line: "Said by the bot.",
      about:
        "Stakes do not follow the measured edge. The bot measures it all the same, so you can see how the strategy does.",
    })
    const fixed = {
      ...DEFAULT_MONEY,
      sizing: { kind: "contracts", contracts: 5 },
    } as const
    expect(words({ edge: apart }, { money: fixed })?.about).toBe(
      "Only a size by the edge follows the measured edge. Your trades have the size you set."
    )
  })

  it("says so while the bot has measured nothing", () => {
    const nothing = {
      figures: [],
      line: "The bot says what it measured once it trades a strategy.",
      about: SETTING,
    }
    expect(words(null)).toEqual(nothing)
    expect(words({ edge: null })).toEqual(nothing)
    expect(words({})).toEqual(nothing)
  })

  it("says that an older bot does not measure it", () => {
    expect(
      edgeWords(reading({ money: DEFAULT_MONEY }, { money: DEFAULT_MONEY }))
    ).toEqual({ figures: [], line: OLD_FOR_EDGE, about: null })
  })

  it("is not there where the size in the rule trades", () => {
    expect(words({ edge }, { mode: "demo" })).toBeNull()
  })
})

describe("where the prices come from", () => {
  const words = (
    prices: NonNullable<BotStatusDetails["prices"]> | undefined,
    now = NOW
  ) => priceWords(prices === undefined ? STATUS : { ...STATUS, prices }, now)

  it("names the exchange and how new the newest price is", () => {
    // The status is three seconds old. What came since is not known.
    expect(words({ source: "kalshi", lastTs: NOW - 4 * SECOND })).toBe(
      "Live prices from Kalshi: newest just now"
    )
    expect(words({ source: "kalshi_demo", lastTs: null })).toBe(
      "Made-up prices from Kalshi's demo exchange: none yet"
    )
    expect(
      words({ source: "kalshi", lastTs: NOW - 4 * SECOND }, NOW + HOUR)
    ).toContain("when the bot was last heard")
  })

  it("says nothing for a bot that does not say", () => {
    expect(words(undefined)).toBeNull()
  })
})

describe("what the bot watches", () => {
  const words = (
    status: Partial<Parameters<typeof watchWords>[0]>,
    now = NOW
  ) => watchWords({ ...STATUS, state: "running", ...status }, now)

  it("says when the positions were last compared with the exchange's", () => {
    // The status is three seconds old. What came since is not known.
    expect(words({ positionsCheckedTs: NOW - 23 * SECOND })).toEqual([
      "Positions checked 20 s ago",
    ])
    expect(words({ positionsCheckedTs: null })).toEqual([
      "Positions checked: not yet",
    ])
    expect(
      words({ positionsCheckedTs: NOW - 23 * SECOND }, NOW + HOUR)
    ).toEqual(["Positions checked 20 s ago when the bot was last heard"])
  })

  it("does not make up a time for a bot that does not send one", () => {
    expect(words({ positionsCheckedTs: undefined })).toEqual([
      "Positions checked: not known",
    ])
  })

  it("says since when no price has arrived, only while none does", () => {
    const positionsCheckedTs = NOW - 23 * SECOND
    expect(
      words({ positionsCheckedTs, quietSinceTs: NOW - 63 * SECOND })
    ).toEqual(["Positions checked 20 s ago", "Prices stopped 1 min ago"])
    expect(words({ positionsCheckedTs, quietSinceTs: null })).toHaveLength(1)
  })

  it("says nothing for a bot that is off", () => {
    expect(words({ state: "off", positionsCheckedTs: null })).toEqual([])
  })
})

describe("a line of the list of commands", () => {
  const entry = (
    command: CommandEntry["command"],
    outcome: CommandEntry["outcome"]
  ): CommandEntry => ({ id: "a", ts: NOW, userId: "owner", command, outcome })

  it("names the command and what came of it", () => {
    expect(
      commandWords(
        entry(
          { kind: "arm", forMs: 4 * HOUR },
          { kind: "done", ts: NOW, revision: 7 }
        )
      )
    ).toEqual({
      title: "Start for 4 hours",
      detail: "Written to the bot's commands.",
    })
    expect(
      commandWords(
        entry(
          { kind: "limits", limits: DEFAULT_LIMITS },
          { kind: "refused", ts: NOW, problem: "No." }
        )
      )
    ).toEqual({ title: "Change limits", detail: "Not carried out. No." })
    expect(
      commandWords(entry({ kind: "stop" }, { kind: "failed", ts: NOW })).detail
    ).toBe("File storage did not take it. It may or may not have arrived.")
    expect(
      commandWords(
        entry(
          { kind: "clear", clientId: "run-1-A-1" },
          { kind: "done", ts: NOW, revision: 8 }
        )
      ).title
    ).toBe("Clear a lost order")
    const move = {
      kind: "move",
      commit: "c0ffee0".padEnd(40, "0"),
      strategies: { paper: null, real: null },
    } as const
    expect(commandWords(entry(move, null)).title).toBe(
      "Move both bots to version c0ffee0"
    )
    const assigned = (strategy: string) =>
      commandWords(entry({ kind: "assign", strategy }, null)).title
    expect(assigned("version:learned-odds@2")).toBe(
      "Assign Learned odds 2: every minute"
    )
    expect(assigned("saved:mine")).toBe("Assign a rule of your own")
    const over = {
      kind: "start_over",
      strategy: "version:learned-odds@2",
    } as const
    expect(commandWords(entry(over, null)).title).toBe(
      "Start over with $100 on Learned odds 2: every minute"
    )
    const legs = ["KXBTC15M", "KXETH15M"].map((series, at) => ({
      id: `s${at}`,
      strategy: "version:learned-odds@2",
      markets: [{ series, share: 1 }],
    }))
    expect(commandWords(entry({ kind: "start_over", legs }, null)).title).toBe(
      "Start over with $100 on 2 strategies on Bitcoin and Ethereum"
    )
    const { openedTs: _, ...money } = DEFAULT_MONEY
    const set = { kind: "money", money, limits: DEFAULT_LIMITS } as const
    expect(commandWords(entry({ ...set, newAccount: false }, null)).title).toBe(
      "Change trading settings"
    )
    expect(commandWords(entry({ ...set, newAccount: true }, null)).title).toBe(
      "Open a new paper account with $100.00"
    )
    expect(commandWords(entry({ kind: "stop", sells: true }, null)).title).toBe(
      "Stop, asked to sell what it holds"
    )
    expect(
      commandWords(entry({ kind: "stop", sells: false }, null)).title
    ).toBe("Stop")
    expect(
      [true, false].map(
        (starts) =>
          commandWords(entry({ kind: "paper_run", starts }, null)).title
      )
    ).toEqual(["Start the paper run", "End the paper run"])
    // No longer given, and still in older lists.
    expect(
      commandWords(entry({ kind: "size", contracts: 5 }, null)).title
    ).toBe("Change the order size to 5 contracts")
    expect(commandWords(entry({ kind: "disarm" }, null))).toEqual({
      title: "Take the permission to trade back",
      detail:
        "What came of it was not written down. It may or may not have reached the bot's commands.",
    })
  })

  it("words a length of time as it was chosen", () => {
    expect(spanWords(HOUR)).toBe("1 hour")
    expect(spanWords(12 * HOUR)).toBe("12 hours")
    expect(spanWords(24 * HOUR)).toBe("1 day")
    expect(spanWords(7 * 24 * HOUR)).toBe("7 days")
    expect(spanWords(45 * MINUTE)).toBe("45 minutes")
  })
})
