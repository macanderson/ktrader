import {
  type BotControl,
  type BotStatus,
  type BotStatusDetails,
  DEFAULT_LIMITS,
  DEFAULT_MONEY,
  defaultPlan,
  PAPER_LIMITS,
  planFor,
  type SignalCost,
  type SignalEntry,
  type SignalLine,
} from "@ktrader/core"
import {
  PAPER_RUN_LIMITS,
  PAPER_RUN_PLAN,
  paperRunMoney,
} from "@ktrader/core/go-live/paper-run"
import { LEARNED_ODDS } from "@ktrader/core/rules/every-minute"
import { bodyHash, versionOf } from "@ktrader/core/strategy/catalog"
import { describe, expect, it } from "vitest"

import type { BotReading, CommandEntry, LogCheck } from "./api"
import { LIMIT_FIELDS } from "./limits"
import { choosesSale, keepsPaperRun, paperRunOf, readingOf } from "./reading"
import {
  actionWords,
  armedWords,
  askedWords,
  checkWords,
  commandWords,
  headline,
  isBehind,
  limitChangeWords,
  logWords,
  mustArmWait,
  nextArmWords,
  PAPER_RUN_OVER,
  PAPER_RUN_TERMS,
  paperRunWords,
  readingProblems,
  type Reported,
  SIDE_WORDS,
  spanWords,
  strategyNow,
  priceWords,
  updateCommand,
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

describe("an arm right after another command", () => {
  const behind = { revision: NOW - SECOND }

  it("waits while a bot with a run has not read that command", () => {
    expect(mustArmWait(reading({ state: "running" }, behind), NOW)).toBe(true)
    expect(mustArmWait(reading({ state: "starting" }, behind), NOW)).toBe(true)
  })

  it("does not wait once it is read, without a run, or for a bot that is not running", () => {
    expect(mustArmWait(reading(), NOW)).toBe(false)
    expect(mustArmWait(reading({ state: "off" }, behind), NOW)).toBe(false)
    expect(mustArmWait(reading({ state: "halted" }, behind), NOW)).toBe(false)
    expect(mustArmWait(reading(null, behind), NOW)).toBe(false)
    expect(mustArmWait(reading({}, behind), NOW + 2 * MINUTE)).toBe(false)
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
      lines: ["Trading on paper money."],
    })
  })

  it("says that something held cannot be sold, and not that the bot stopped buying", () => {
    const unsold =
      "What is held on TEST-1 cannot be sold. Nobody bids for it right now."
    expect(said({ unsold }).lines).toEqual(["Trading on paper money.", unsold])
    const halted = said({ state: "halted", unsold }).lines
    expect(halted).toContain(unsold)
    expect(halted.join(" ")).not.toContain("the last ones it knew")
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
      "It trades again only after you have looked into this and armed it again.",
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
    ).toContain("The permission to trade has run out. Arm the bot again.")
  })
})

describe("the permission in a line", () => {
  it("says until when the bot may trade", () => {
    expect(armedWords(reading())).toBe("May trade until Dec 28, 5:22 PM")
  })

  it("says that it is not armed", () => {
    expect(armedWords(reading({}, { armedUntil: 0 }))).toBe("Not armed")
  })

  it("says that a permission without an end lasts until the owner stops it", () => {
    const words = armedWords({
      control: { ...CONTROL, mode: "live", armedUntil: null },
      permission: { ok: true },
    })
    expect(words).toBe("May trade until you stop it")
  })
})

describe("the rule and the mode of the next arm", () => {
  const plan = { ...defaultPlan(), rule: LEARNED_ODDS, counted: true }

  it("names both, also when the arm itself puts the rule there", () => {
    const words =
      "The next arm trades Learned odds 2: every minute, with paper money."
    expect(nextArmWords(reading())).toBe(words)
    expect(nextArmWords(reading({}, { plan: null }))).toBe(words)
  })

  it("names the rule and the mode that were chosen", () => {
    expect(nextArmWords(reading({}, { mode: "demo", plan }))).toBe(
      "The next arm trades Learned odds 1: once a window, with play money on Kalshi's demo exchange."
    )
    const own = { ...plan, rule: { ...LEARNED_ODDS, cooldown: 77 } }
    const mine = reading({}, { plan: own })
    expect(nextArmWords(mine)).toBe(
      `The next arm trades ${mine.checksum}, with paper money.`
    )
  })

  it("names real money", () => {
    expect(nextArmWords(reading({}, { mode: "live", plan }))).toBe(
      "The next arm trades Learned odds 1: once a window, with real money."
    )
  })

  it("says nothing when the commands cannot be read", () => {
    expect(
      nextArmWords({ ...reading(), controlProblem: "unreachable" })
    ).toBeNull()
  })
})

describe("the strategy that a bot is assigned", () => {
  const once = planFor(LEARNED_ODDS)

  it("has its name and its note, also while nothing is chosen", () => {
    const every = {
      name: "Learned odds 2: every minute",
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

describe("the 90-day paper run", () => {
  const DAY = 24 * HOUR
  const DOLLAR = 1_000_000
  const begun = (
    startedTs: number,
    status: Partial<BotStatus & BotStatusDetails> | null = {},
    control: Partial<BotControl> = {}
  ) => {
    const now = reading(
      { paperOpenedTs: startedTs, pnlTotal: 0, drawdown: 0, ...status },
      {
        plan: PAPER_RUN_PLAN,
        limits: PAPER_RUN_LIMITS,
        money: paperRunMoney(startedTs),
        ...control,
      }
    )
    return { now, run: paperRunOf(now, NOW)! }
  }
  const words = (...parts: Parameters<typeof begun>) => {
    const { now, run } = begun(...parts)
    return paperRunWords(run, now)
  }

  it("is read off the commands, and its profit off its own account only", () => {
    expect(paperRunOf(reading(), NOW)).toBeNull()
    const books = { pnlTotal: 310 * DOLLAR, drawdown: 120 * DOLLAR }
    expect(begun(NOW - 12 * DAY, books).run).toEqual({
      isOpen: true,
      profit: 310 * DOLLAR,
      fall: 120 * DOLLAR,
      state: "running",
      endsTs: NOW + 78 * DAY,
      daysLeft: 78,
      toPass: 2_244 * DOLLAR,
      toStop: 3_489 * DOLLAR,
    })
    // The bot still trades with the account before it.
    expect(
      begun(NOW - 12 * DAY, { ...books, paperOpenedTs: 0 }).run
    ).toMatchObject({ isOpen: false, profit: 0, fall: 0 })
  })

  it("cannot be kept by a bot that does not say which account it trades with", () => {
    expect(keepsPaperRun(reading())).toBe(false)
    expect(keepsPaperRun(reading(null))).toBe(false)
    expect(keepsPaperRun(reading({ paperOpenedTs: 0 }))).toBe(true)
  })

  it("says what it needs from the owner while it runs", () => {
    expect(words(NOW - DAY)).toEqual([PAPER_RUN_TERMS])
    expect(words(NOW - DAY, {}, { armedUntil: 0 })[1]).toBe(
      "The bot is not armed. The days go on without a trade until you arm it again."
    )
    const before = { paperOpenedTs: 0 }
    expect(words(NOW - DAY, before, { armedUntil: 0 })[1]).toBe(
      "Its paper account opens when you arm the bot. The days count already."
    )
    expect(words(NOW - DAY, before)[1]).toBe(
      "Its paper account opens once everything the old one holds has its result."
    )
    const low = { pnlTotal: -3_550 * DOLLAR, drawdown: 3_550 * DOLLAR }
    expect(words(NOW - DAY, low)[1]).toContain(
      "Only $59.00 is left above the stop line."
    )
  })

  it("says how it ended", () => {
    const over = NOW - 90 * DAY
    const [passed, ...rest] = words(over, { pnlTotal: 2_554 * DOLLAR })
    expect(passed).toContain("with the profit it needed")
    expect(rest).toEqual([])
    expect(words(over)[0]).toContain("without the profit it needed")
    const held = { ticker: TICKER, qty: 100, cost: 1, realized: 0, fees: 0 }
    expect(words(over, { positions: [held] })[1]).toBe(
      "The trades that are still open can change this."
    )
    const fallen = { pnlTotal: -3_608 * DOLLAR, drawdown: 3_608 * DOLLAR }
    expect(words(NOW - DAY, fallen)[0]).toContain("It fell to its stop line")
  })

  it("is what the next arm goes on with, until it is over", () => {
    expect(nextArmWords(begun(NOW - DAY).now)).toBe(
      "The next arm goes on with the 90-day run, with paper money."
    )
    expect(nextArmWords(begun(NOW - 90 * DAY).now)).toBe(PAPER_RUN_OVER)
  })

  it("says before the start and before the end what goes with the old account", () => {
    const start = actionWords("paper_run", reading(), NOW)
    expect(start[0]).toContain(
      "This opens a new paper account with $10,000 and ends the run under way now."
    )
    expect(start[1]).toBe(PAPER_RUN_TERMS)
    expect(start).toContain(
      "The rule and the limits are fixed until you end it. No real money is involved."
    )
    const end = actionWords("paper_run", begun(NOW - DAY).now, NOW)
    expect(end[0]).toBe(
      "This opens a new paper account with $1,000 and ends the 90-day run. It cannot be taken up again."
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

describe("what an action will do", () => {
  it("says that stop now ends the run and holds what is held", () => {
    expect(actionWords("stop", reading(), NOW)).toEqual([
      "Stop now switches the bot off. The run ends and every waiting order is canceled.",
      "What it holds stays open until the result.",
      "It trades again only after you arm it again.",
    ])
  })

  it("says that stop now sells what is held when that is switched on", () => {
    expect(
      actionWords("stop", reading({}, { flattenOnStop: true }), NOW)[1]
    ).toBe("It then sells what it holds, for up to 5¢ less than the best bid.")
    expect(
      actionWords("disarm", reading({}, { flattenOnStop: true }), NOW)[1]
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

  it("says whose money arming puts at stake, and which rule trades without a choice", () => {
    expect(actionWords("arm", reading(), NOW)).toEqual([
      "Arming lets the bot open positions with paper money for the time you choose, inside the limits on this page. No real money is involved.",
    ])
    expect(actionWords("arm", reading(null, { plan: null }), NOW)).toEqual([
      "Arming lets the bot open positions with paper money for the time you choose, inside the limits on this page. No real money is involved.",
      "No strategy is chosen yet, so it trades the rule Learned odds every minute, in a run that does not count as proof.",
      "There are no trading settings yet, so this arm sets them: $10.00 to $250.00 a trade. The limits change with them, to a loss of $250.00 on one market, $500.00 on everything open and $500.00 in a day.",
      "No bot has reported yet. The permission waits in file storage, and a bot that starts while it lasts begins to trade.",
    ])
    // Whatever was assigned stays: arming never puts another rule on duty.
    const chosen = { ...defaultPlan(), rule: LEARNED_ODDS }
    expect(actionWords("arm", reading({}, { plan: chosen }), NOW)).toHaveLength(
      1
    )
    expect(actionWords("arm", reading({}, { mode: "demo" }), NOW)[0]).toContain(
      "play money on Kalshi's demo exchange"
    )
  })

  it("says what the first arm sets, once, and only to a bot that reads it", () => {
    const line = (control: Partial<BotControl>, status = { money: null }) =>
      actionWords("arm", reading(status, control), NOW).slice(1)
    expect(line({})).toHaveLength(1)
    expect(line({})[0]).toContain("$10.00 to $250.00 a trade")
    const chosen = { ...DEFAULT_LIMITS, maxOrderContracts: 100 }
    expect(line({ limits: chosen })).toEqual([
      "There are no trading settings yet, so this arm sets them: $10.00 to $250.00 a trade. The limits stay as they are.",
    ])
    expect(line({ money: DEFAULT_MONEY, limits: PAPER_LIMITS })).toEqual([])
    expect(line({ mode: "demo" })).toEqual([])
    // An older bot leaves the money settings out of its status.
    expect(actionWords("arm", reading(), NOW)).toHaveLength(1)
    expect(
      actionWords("arm", reading({}, { money: DEFAULT_MONEY }), NOW).slice(1)
    ).toEqual([
      "This version of the bot cannot read the trading settings, so this arm removes them. Each trade then has the size in the rule.",
    ])
  })

  it("warns before an arm when a limit is smaller than one trade", () => {
    const limits = { ...PAPER_LIMITS, maxOrderContracts: 10 }
    expect(
      actionWords(
        "arm",
        reading({ money: DEFAULT_MONEY }, { money: DEFAULT_MONEY, limits }),
        NOW
      ).slice(1)
    ).toEqual(["The limit for contracts per order is smaller than one trade."])
  })

  it("says what clearing an order does, and where to look first", () => {
    expect(actionWords("clear", reading(), NOW)).toEqual([
      "Clearing tells the bot to count this order as over, with nothing more traded. Nothing is sent to the exchange.",
      "It was an order on paper, so no real money is in it.",
      "If a trade turns up later all the same, the bot still books it. It trades again only after you arm it again.",
    ])
    // The order went where the bot trades, not where the next run will.
    expect(
      actionWords("clear", reading({ mode: "demo" }, { mode: "paper" }), NOW)[1]
    ).toContain("Look at your demo account first")
    expect(actionWords("clear", reading(), NOW + 2 * MINUTE).at(-1)).toContain(
      "The bot is not running, so nobody carries this out now."
    )
  })

  it("says before an arm with real money what can be lost", () => {
    const arm = (limits: BotControl["limits"]) => {
      const armed = reading({ mode: "live" }, { mode: "live", limits })
      return actionWords("arm", armed, NOW)
    }
    const set = {
      ...DEFAULT_LIMITS,
      maxOrderContracts: 10,
      maxDailyLoss: 60_000_000,
    }
    expect(arm(set)[0]).toContain("with real money")
    expect(arm(set)[0]).toContain("you can lose what it pays")
    expect(arm(set)[1]).toBe(
      "Each trade is for 10 contracts. An order is for 10 contracts at most. It stops for the day after losing $60.00."
    )
    const off = { ...set, maxOrderContracts: null, maxDailyLoss: null }
    expect(arm(off)[1]).toBe(
      "Each trade is for 10 contracts. An order has no largest size. There is no limit on what it may lose in a day."
    )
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
    expect(settings(today)).toHaveLength(2)
    // An older bot cannot read an empty limit.
    expect(settings({ money: null })).toHaveLength(1)
  })

  it("says whose money each of the two bots trades", () => {
    expect(SIDE_WORDS.real).toContain("your money")
    expect(SIDE_WORDS.paper).toContain("No real money")
  })
})

describe("what could not be read", () => {
  it("is nothing when all was read", () => {
    expect(readingProblems(reading())).toEqual([])
  })

  it("says that damaged commands read as off", () => {
    expect(
      readingProblems({ controlProblem: "damaged", statusUnreachable: false })
    ).toEqual([
      "The bot's commands in file storage are damaged. They read as off, so the bot opens nothing. Arm the bot to write them anew.",
    ])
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
      title: "Signal: buy NO of 2:15 – 2:30 PM",
      detail:
        "The combined odds beat the price by 2.2¢ after the fee. Order for 10 contracts at 37¢.",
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
      after: { 60000: 3_700, 180000: 3_500, 300000: null },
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
      title: "Signal held back by a limit: buy YES of 2:15 – 2:30 PM",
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
      detail: "Bid 63¢, offer 65¢ for YES of 2:15 – 2:30 PM.",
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
  }

  it("says that it passed, how much was read and when", () => {
    expect(checkWords(passed, 13)).toEqual({
      ok: true,
      title: "The chain check passed",
      detail:
        "All 13 lines were read at 2:22:30 PM. Each follows the one before it and none was changed, and the log ends where the bot says it ends.",
    })
  })

  it("does not pass off lines written since as checked", () => {
    expect(checkWords(passed, 15).detail).toContain(
      "2 more lines were written since. Check again to include them."
    )
    expect(checkWords(passed, 14).detail).toContain(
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
        "Line 9 was changed after it was written. Checked at 2:22:30 PM. From there on the log cannot be trusted. Find out what changed it before you arm the bot again.",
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
      title: "Arm for 4 hours",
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
    const { openedTs: _, ...money } = DEFAULT_MONEY
    const set = { kind: "money", money, limits: DEFAULT_LIMITS } as const
    expect(commandWords(entry({ ...set, newAccount: false }, null)).title).toBe(
      "Change trading settings"
    )
    expect(commandWords(entry({ ...set, newAccount: true }, null)).title).toBe(
      "Open a new paper account with $1,000.00"
    )
    expect(commandWords(entry({ kind: "stop", sells: true }, null)).title).toBe(
      "Stop now, asked to sell what it holds"
    )
    expect(
      commandWords(entry({ kind: "stop", sells: false }, null)).title
    ).toBe("Stop now")
    expect(
      [true, false].map(
        (starts) =>
          commandWords(entry({ kind: "paper_run", starts }, null)).title
      )
    ).toEqual(["Start the 90-day run", "End the 90-day run"])
    // No longer given, and still in older lists.
    expect(
      commandWords(entry({ kind: "size", contracts: 5 }, null)).title
    ).toBe("Change the order size to 5 contracts")
    expect(commandWords(entry({ kind: "disarm" }, null))).toEqual({
      title: "Disarm",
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
