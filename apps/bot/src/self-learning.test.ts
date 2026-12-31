import type { TradedLeg } from "@ktrader/core/plan-legs"
import type { Numbers } from "@ktrader/core/pricing/nightly"
import { LADDER_ABOVE_98 } from "@ktrader/core/rules/ladder-above-98"
import { ruleWith } from "@ktrader/core/sim/testing"
import { StepClock } from "@ktrader/kalshi/testing/step-clock"
import type {
  SelfLearningOrder,
  SelfLearningProgress,
  SelfLearningReport,
} from "@ktrader/live/jobs/self-learning"
import { describe, expect, it } from "vitest"

import {
  createSelfLearning,
  FIRST_WAIT_MS,
  GRACE_MS,
  KILL_MS,
  LATE_MS,
  learnedSoFar,
  namesLearned,
  LONG_PAUSE_MS,
  PAUSE_MS,
  TURN_MS,
} from "./self-learning"
import type { LearnedSoFar, StandInFrom } from "./self-learning"
import type { SelfLearningEnd } from "./self-learning-process"

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const MIDNIGHT = Date.UTC(2026, 11, 29)
const [WINDOWS, HOURS, ETHER] = ["KXBTC15M", "KXBTCD", "KXETH15M"]
/** The first look comes a minute after the start of a bot. */
const FOUND_LATE_MS = MINUTE + FIRST_WAIT_MS + MINUTE
const JOBS_ARE_BACK = {
  level: "info",
  message:
    "The web app's scheduled jobs learn again what the bots trade by. The bot's server has stopped doing it.",
}

interface Turn {
  order: SelfLearningOrder
  startedTs: number
  /** What it was told, and when. */
  told: { what: "end" | "kill"; ts: number }[]
  finish: (end: Partial<SelfLearningReport> | null, detail?: string) => void
}

/** A bot at `start` that looks once a minute. A test changes `soFar`, by hand or with `learns` and `jobLearns`, and ends the turns. */
function botAt(start: number, soFar: Partial<LearnedSoFar>) {
  const clock = new StepClock(start)
  const lines: { level: string; message: string; detail?: string }[] = []
  const turns: Turn[] = []
  const state = {
    soFar: { usual: {}, nightly: {}, nights: {}, ...soFar },
    standInFrom: { usual: {}, nightly: {}, nights: {} },
    /** What starting a process throws. */
    failure: null as Error | null,
  }
  const learning = createSelfLearning({
    clock: { now: clock.now, after: clock.timers.after },
    log: (level, message, { event, detail }) => {
      expect(event).toBe("self_learning")
      lines.push({ level, message, detail })
    },
    start(order) {
      if (state.failure) throw state.failure
      const told: Turn["told"] = []
      let hearEnd: (end: SelfLearningEnd) => void = () => undefined
      const ended = new Promise<SelfLearningEnd>((done) => (hearEnd = done))
      turns.push({
        order,
        startedTs: clock.now(),
        told,
        finish(end, detail = "") {
          const moved = { usual: {}, nightly: {}, nights: {} }
          const report: SelfLearningReport | null = end && {
            state: "up_to_date",
            problem: null,
            moved,
            daysRead: 0,
            ...end,
          }
          hearEnd({ report, detail })
        },
      })
      return {
        ended,
        end: () => told.push({ what: "end", ts: clock.now() }),
        kill: () => told.push({ what: "kill", ts: clock.now() }),
      }
    },
  })
  /** What `runSelfLearning` leaves when it moves these things, or a job of the web app when that does. */
  const move = (
    moved: Partial<SelfLearningProgress>,
    isStandIn: boolean
  ): SelfLearningProgress => {
    const all = { usual: {}, nightly: {}, nights: {}, ...moved }
    const { soFar: before, standInFrom } = state
    const from = (side: keyof StandInFrom): Record<string, number> => {
      const next = new Map<string, number>(Object.entries(standInFrom[side]))
      for (const [name, ts] of Object.entries(all[side]))
        if (isStandIn)
          next.set(name, next.get(name) ?? before[side][name] ?? ts)
        else next.delete(name)
      return Object.fromEntries(next)
    }
    state.standInFrom = {
      usual: from("usual"),
      nightly: from("nightly"),
      nights: from("nights"),
    }
    state.soFar = {
      usual: { ...before.usual, ...all.usual },
      nightly: { ...before.nightly, ...all.nightly },
      nights: { ...before.nights, ...all.nights },
    }
    return all
  }
  const settle = () => new Promise((done) => setImmediate(done))
  return Object.assign(state, {
    clock,
    lines,
    turns,
    learning,
    settle,
    /** The bot's server learns this. Answers with what its report then says was moved. */
    learns: (moved: Partial<SelfLearningProgress>) => move(moved, true),
    /** A job of the web app does. */
    jobLearns: (moved: Partial<SelfLearningProgress>) => move(moved, false),
    /** Lets time pass, with a look every minute. Whoever changes `soFar` in `each` is one of the jobs. */
    async pass(ms: number, each?: () => void): Promise<void> {
      for (const until = clock.now() + ms; clock.now() < until;) {
        clock.runUntil(Math.min(until, clock.now() + MINUTE))
        each?.()
        learning.look(clock.now(), state.soFar, state.standInFrom)
        await settle()
      }
    },
    /** The newest one. */
    turn(): Turn {
      const last = turns.at(-1)
      if (!last) throw new Error("no turn has begun")
      return last
    },
  })
}

/** The close of the last window. */
const windowAt = (ts: number): number =>
  Math.floor(ts / (15 * MINUTE)) * 15 * MINUTE

describe("when the bot's server learns by itself", () => {
  it("starts nothing while the jobs work", async () => {
    const bot = botAt(MIDNIGHT, {
      usual: { [WINDOWS]: MIDNIGHT, [HOURS]: MIDNIGHT },
      nightly: { [WINDOWS]: MIDNIGHT },
      nights: { BTC: MIDNIGHT - DAY },
    })
    await bot.pass(2 * DAY, () => {
      const now = bot.clock.now()
      const night = Math.floor((now - 10 * MINUTE) / DAY) * DAY
      // Results can take three hours, and the hourly contracts wait for theirs.
      bot.soFar = {
        usual: {
          [WINDOWS]: windowAt(now),
          [HOURS]: Math.floor(now / HOUR) * HOUR - 3 * HOUR,
        },
        nightly: { [WINDOWS]: Math.min(windowAt(now), night + DAY) },
        nights: { BTC: night },
      }
    })
    expect(bot.turns).toEqual([])
    expect(bot.lines).toEqual([])
  })

  it("steps in four hours after the last thing that the jobs could have learned", async () => {
    const through = windowAt(MIDNIGHT + 10 * HOUR)
    const bot = botAt(through, {
      usual: { [WINDOWS]: through, [HOURS]: through },
      nightly: { [WINDOWS]: through },
      nights: { BTC: MIDNIGHT },
    })
    const late = 15 * MINUTE + LATE_MS
    await bot.pass(late)
    expect(bot.turns).toEqual([])
    await bot.pass(MINUTE)
    // The hourly contracts have waited for three hours and go along. The night of today is there.
    const now = through + late + MINUTE
    expect(bot.turn().order).toEqual({
      now,
      until: now + TURN_MS,
      usual: [WINDOWS, HOURS],
      nightly: [WINDOWS],
      nights: [],
    })
    // One turn at a time.
    await bot.pass(5 * MINUTE)
    expect(bot.turns).toHaveLength(1)
  })

  it("gives the jobs a quarter of an hour when it finds something old at its start", async () => {
    const bot = botAt(MIDNIGHT + 12 * HOUR, {
      usual: { [WINDOWS]: MIDNIGHT - 3 * DAY, [ETHER]: null },
      nights: { BTC: MIDNIGHT - DAY },
    })
    await bot.pass(FOUND_LATE_MS - MINUTE)
    expect(bot.turns).toEqual([])
    await bot.pass(MINUTE)
    // Nobody can say for how long something is missing that has never been there.
    expect(bot.turn().order).toMatchObject({
      usual: [WINDOWS],
      nights: ["BTC"],
    })
    bot.turn().finish({})
    await bot.pass(LATE_MS)
    expect(bot.turn().order).toMatchObject({ usual: [WINDOWS, ETHER] })
  })

  it("leaves it to the jobs when they are only far behind", async () => {
    const bot = botAt(MIDNIGHT, {
      usual: { [WINDOWS]: MIDNIGHT - 45 * DAY },
    })
    // A day more every few minutes, for hours.
    await bot.pass(8 * HOUR, () => {
      const steps = Math.floor((bot.clock.now() - MIDNIGHT) / (12 * MINUTE))
      bot.soFar = {
        ...bot.soFar,
        usual: { [WINDOWS]: MIDNIGHT + (steps - 45) * DAY },
      }
    })
    expect(bot.turns).toEqual([])
  })

  it("goes on after a short pause until all is learned, and then waits as long as before", async () => {
    const bot = botAt(MIDNIGHT, { usual: { [WINDOWS]: MIDNIGHT - 3 * DAY } })
    await bot.pass(FOUND_LATE_MS)
    for (const days of [2, 1]) {
      expect(bot.turns).toHaveLength(3 - days)
      await bot.pass(6 * MINUTE)
      const usual = { [WINDOWS]: MIDNIGHT - days * DAY }
      bot.turn().finish({ state: "behind", moved: bot.learns({ usual }) })
      await bot.pass(PAUSE_MS - MINUTE)
      expect(bot.turns).toHaveLength(3 - days)
      await bot.pass(2 * MINUTE)
    }
    expect(bot.turns).toHaveLength(3)
    const ended = bot.clock.now()
    // Nothing new was there to be learned, so nothing has moved.
    bot.turn().finish({})
    await bot.settle()
    await bot.pass(LATE_MS)
    expect(bot.turns).toHaveLength(3)
    await bot.pass(2 * MINUTE)
    expect(bot.turns).toHaveLength(4)
    expect(bot.turn().startedTs - ended).toBeGreaterThan(LATE_MS)
  })

  it("stops when the jobs are back, and says so once", async () => {
    const bot = botAt(MIDNIGHT, { usual: { [WINDOWS]: MIDNIGHT - 3 * DAY } })
    await bot.pass(FOUND_LATE_MS)
    bot.turn().finish({
      state: "behind",
      moved: bot.learns({ usual: { [WINDOWS]: MIDNIGHT - 2 * DAY } }),
    })
    await bot.pass(MINUTE)
    // Another bot's server can go on with it too, and that is no sign of the jobs.
    bot.learns({ usual: { [WINDOWS]: MIDNIGHT - 1.5 * DAY } })
    await bot.pass(MINUTE)
    expect(bot.lines).toHaveLength(1)
    // It is far behind still, but somebody works on it.
    bot.jobLearns({ usual: { [WINDOWS]: MIDNIGHT - DAY } })
    await bot.pass(3 * HOUR)
    expect(bot.turns).toHaveLength(1)
    expect(bot.lines.slice(1)).toEqual([JOBS_ARE_BACK])
    await bot.pass(LATE_MS, () =>
      bot.jobLearns({ usual: { [WINDOWS]: windowAt(bot.clock.now()) } })
    )
    expect(bot.turns).toHaveLength(1)
    expect(bot.lines).toHaveLength(2)
  })

  it("does not take the jobs for well because all is learned", async () => {
    // Every run of the minute job fails to learn. The nights job finds the night of the bot's server and has nothing to do, day after day.
    const bot = botAt(MIDNIGHT + 12 * HOUR, {
      usual: { [WINDOWS]: MIDNIGHT },
      nights: { BTC: MIDNIGHT - DAY },
    })
    let ends = 0
    await bot.pass(3 * DAY, () => {
      if (bot.turns.length === ends) return
      ends = bot.turns.length
      const now = bot.clock.now()
      const { usual, nights } = bot.turn().order
      const moved = bot.learns({
        ...(usual.length > 0 && { usual: { [WINDOWS]: windowAt(now) } }),
        ...(nights.length > 0 && {
          nights: { BTC: Math.floor(now / DAY) * DAY },
        }),
      })
      bot.turn().finish({ moved })
    })
    expect(ends).toBeGreaterThan(15)
    expect(bot.lines[0]?.level).toBe("warn")
    expect(bot.lines).not.toContainEqual(JOBS_ARE_BACK)
    // One of the two is well again. The other one is not.
    bot.jobLearns({ usual: { [WINDOWS]: windowAt(bot.clock.now()) } })
    await bot.pass(5 * MINUTE)
    expect(bot.lines).not.toContainEqual(JOBS_ARE_BACK)
    bot.jobLearns({ nights: { BTC: MIDNIGHT + 4 * DAY } })
    await bot.pass(5 * MINUTE)
    expect(bot.lines.at(-1)).toEqual(JOBS_ARE_BACK)
  })

  it("says nothing about the jobs when the bot trades something else by now, or nothing can be read", async () => {
    const bot = botAt(MIDNIGHT + 12 * HOUR, {
      usual: { [WINDOWS]: MIDNIGHT + 12 * HOUR },
      nights: { BTC: MIDNIGHT - DAY },
    })
    await bot.pass(FOUND_LATE_MS)
    bot.turn().finish({ moved: bot.learns({ nights: { BTC: MIDNIGHT } }) })
    await bot.pass(MINUTE)
    expect(bot.lines).toHaveLength(1)
    // The document is damaged, and with it the word of who made the night.
    const { soFar, standInFrom } = bot
    bot.soFar = { ...soFar, nights: { BTC: null } }
    bot.standInFrom = { usual: {}, nightly: {}, nights: {} }
    await bot.pass(MINUTE)
    bot.standInFrom = standInFrom
    // A plan without the nightly numbers. The nights job is as dead as before.
    bot.soFar = { ...soFar, nights: {} }
    await bot.pass(HOUR)
    expect(bot.lines).toHaveLength(1)
  })

  it("does not go by a reading that began before its turn had ended", async () => {
    const bot = botAt(MIDNIGHT, { usual: { [WINDOWS]: MIDNIGHT - 3 * DAY } })
    await bot.pass(FOUND_LATE_MS)
    const began = bot.clock.now() + MINUTE / 2
    const { soFar, standInFrom } = bot
    bot.clock.runUntil(began + MINUTE)
    bot.turn().finish({
      moved: bot.learns({ usual: { [WINDOWS]: MIDNIGHT } }),
    })
    await bot.settle()
    bot.learning.look(began, soFar, standInFrom)
    await bot.pass(5 * MINUTE)
    expect(bot.lines).toHaveLength(1)
  })

  it("forgets what the bot no longer trades", async () => {
    const bot = botAt(MIDNIGHT, { usual: { [WINDOWS]: MIDNIGHT - 3 * DAY } })
    await bot.pass(FIRST_WAIT_MS - MINUTE)
    bot.soFar = { usual: {}, nightly: {}, nights: {} }
    await bot.pass(DAY)
    expect(bot.turns).toEqual([])
  })

  it("starts nothing after the bot was told to stop, and tells the process that runs", async () => {
    const bot = botAt(MIDNIGHT, { usual: { [WINDOWS]: MIDNIGHT - 3 * DAY } })
    await bot.pass(FOUND_LATE_MS)
    bot.learning.stop()
    expect(bot.turn().told).toMatchObject([{ what: "end" }])
    bot.turn().finish(null)
    await bot.pass(DAY)
    expect(bot.turns).toHaveLength(1)
    expect(bot.lines).toEqual([])
  })
})

describe("a turn that goes wrong", () => {
  const late = async () => {
    const bot = botAt(MIDNIGHT, { usual: { [WINDOWS]: MIDNIGHT - 3 * DAY } })
    await bot.pass(FOUND_LATE_MS)
    return bot
  }
  const failed = (why: string, detail: string) => ({
    level: "warn",
    message: `The bot's server tried to learn in place of the web app and could not do all of it. It tries again in 15 minutes, and the bot trades on with what was learned last. ${why}`,
    detail,
  })

  it("is ended when it takes too long, first with a word and then without", async () => {
    const bot = await late()
    const { startedTs, told, finish } = bot.turn()
    await bot.pass(TURN_MS + GRACE_MS + KILL_MS + MINUTE)
    expect(told).toEqual([
      { what: "end", ts: startedTs + TURN_MS + GRACE_MS },
      { what: "kill", ts: startedTs + TURN_MS + GRACE_MS + KILL_MS },
    ])
    // Whatever happens, no second one runs beside it.
    await bot.pass(HOUR)
    expect(bot.turns).toHaveLength(1)
    finish(null, "It ended with SIGKILL.")
    await bot.settle()
    expect(bot.lines).toEqual([
      failed("Its process did not end in time.", "It ended with SIGKILL."),
    ])
    await bot.pass(LONG_PAUSE_MS - MINUTE)
    expect(bot.turns).toHaveLength(1)
    await bot.pass(MINUTE)
    expect(bot.turns).toHaveLength(2)
  })

  it("is not told to end when it has ended", async () => {
    const bot = await late()
    const { told, finish } = bot.turn()
    finish({})
    await bot.pass(HOUR)
    expect(told).toEqual([])
  })

  it("is said once an hour at most, and tried again every quarter of an hour", async () => {
    const bot = await late()
    let ends = 0
    await bot.pass(3 * HOUR, () => {
      if (bot.turns.length === ends) return
      ends = bot.turns.length
      bot.turn().finish(null, "It ended with exit code 1.")
    })
    expect(bot.turns.length).toBeGreaterThanOrEqual(11)
    expect(bot.turns.length).toBeLessThanOrEqual(13)
    expect(bot.lines).toEqual(
      Array.from({ length: 3 }, () =>
        failed("Its process crashed.", "It ended with exit code 1.")
      )
    )
  })

  it("may be one that does not even start", async () => {
    const bot = botAt(MIDNIGHT, { usual: { [WINDOWS]: MIDNIGHT - 3 * DAY } })
    bot.failure = new Error("spawn ENOMEM")
    await bot.pass(FOUND_LATE_MS)
    expect(bot.lines).toEqual([failed("Its process crashed.", "spawn ENOMEM")])
    bot.failure = null
    await bot.pass(LONG_PAUSE_MS)
    expect(bot.turns).toHaveLength(1)
  })

  it("says once an hour that it waited for its turn in vain, and tries again every quarter of an hour", async () => {
    const bot = await late()
    let ends = 0
    await bot.pass(2 * HOUR, () => {
      if (bot.turns.length === ends) return
      ends = bot.turns.length
      bot.turn().finish({ state: "busy" }, "the report")
    })
    expect(bot.turns.length).toBeGreaterThanOrEqual(7)
    expect(bot.turns.length).toBeLessThanOrEqual(9)
    const line = {
      level: "info",
      message:
        "The bot's server waited in vain for its turn to learn in place of the web app: another job reads Kalshi's past. It keeps its place, tries again in 15 minutes, and the bot trades on with what was learned last.",
      detail: "the report",
    }
    expect(bot.lines).toEqual([line, line])
  })

  it("goes on soon, and complains about nothing, after a turn that only read days of the index", async () => {
    const bot = await late()
    bot.turn().finish({ state: "behind", daysRead: 3 })
    await bot.pass(PAUSE_MS + MINUTE)
    expect(bot.turns).toHaveLength(2)
    expect(bot.lines).toEqual([])
  })

  it("does not hurry when a whole turn was not enough for anything", async () => {
    const bot = await late()
    bot.turn().finish({ state: "behind" })
    await bot.pass(LONG_PAUSE_MS - MINUTE)
    expect(bot.turns).toHaveLength(1)
    expect(bot.lines).toEqual([
      failed("Its time was over before anything was learned.", ""),
    ])
  })
})

describe("what the owner reads", () => {
  it("names what was learned and until when, first as a warning", async () => {
    const bot = botAt(MIDNIGHT, {
      usual: { [WINDOWS]: MIDNIGHT - 3 * DAY, [ETHER]: MIDNIGHT - 3 * DAY },
      nightly: { [WINDOWS]: MIDNIGHT - 3 * DAY },
      nights: { BTC: MIDNIGHT - 3 * DAY, ETH: MIDNIGHT - 3 * DAY },
    })
    await bot.pass(FOUND_LATE_MS)
    const usual = { [WINDOWS]: MIDNIGHT - DAY, [ETHER]: MIDNIGHT - 2 * DAY }
    const nightly = { [WINDOWS]: MIDNIGHT - DAY }
    const nights = { BTC: MIDNIGHT, ETH: MIDNIGHT }
    bot
      .turn()
      .finish(
        { state: "behind", moved: bot.learns({ usual, nightly, nights }) },
        "what it used"
      )
    await bot.settle()
    expect(bot.lines).toEqual([
      {
        level: "warn",
        message:
          "The bot's server has learned in place of the web app, whose scheduled jobs have not done it for hours: about KXBTC15M and KXETH15M until 2026-12-27 00:00 UTC, and the nightly numbers for Bitcoin and Ethereum. It goes on until they work again. Look at the web app's scheduled jobs.",
        detail: "what it used",
      },
    ])
    // After that a line an hour at most, and a problem has one of its own.
    for (const days of [1, 0.5, 0]) {
      await bot.pass(25 * MINUTE)
      bot.turn().finish({
        state: "behind",
        problem: "KXETH15M: Kalshi answered 503.",
        moved: bot.learns({ usual: { [ETHER]: MIDNIGHT - days * DAY } }),
      })
      await bot.settle()
    }
    expect(
      bot.lines.slice(1).map(({ level, message }) => [level, message])
    ).toEqual([
      [
        "warn",
        "The bot's server tried to learn in place of the web app and could not do all of it. It tries again in 15 minutes, and the bot trades on with what was learned last. KXETH15M: Kalshi answered 503.",
      ],
      [
        "info",
        "The bot's server has learned in place of the web app again: about KXETH15M until 2026-12-29 00:00 UTC.",
      ],
    ])
  })

  it("fits on the page whatever the bot trades", async () => {
    const all = Object.fromEntries(
      ["BTC", "ETH", "SOL", "XRP", "DOGE", "BNB", "HYPE"].map((coin) => [
        `KX${coin}15M`,
        MIDNIGHT - 3 * DAY,
      ])
    )
    const bot = botAt(MIDNIGHT, {
      usual: all,
      nightly: all,
      nights: { BTC: 0, ETH: 0, SOL: 0, XRP: 0, DOGE: 0, BNB: 0, HYPE: 0 },
    })
    await bot.pass(FOUND_LATE_MS)
    bot.turn().finish({
      moved: {
        usual: all,
        nightly: all,
        nights: bot
          .turn()
          .order.nights.reduce(
            (sum, coin) => ({ ...sum, [coin]: MIDNIGHT }),
            {}
          ),
      },
    })
    await bot.settle()
    // `ActivityLog` cuts a line there.
    expect(bot.lines[0]?.message.length).toBeLessThan(600)
  })
})

describe("how far all has come that a bot trades by", () => {
  it("is taken from what the bot reads anyway, and null where there is nothing", () => {
    const night = (ts: number) => ({ ts, hours: [], minutes: [], horizons: [] })
    const legOn = (series: string, numbers?: Numbers): TradedLeg => ({
      id: series,
      rule: ruleWith({
        entry: {
          kind: "edge",
          minEdge: 5,
          odds: "blended",
          ...(numbers && { numbers }),
        },
      }),
      markets: [{ series, share: 1 }],
    })
    expect(
      learnedSoFar(
        { through: { [WINDOWS]: 1, [HOURS]: 2, [ETHER]: 3 } },
        {
          numbers: {
            nights: { BTC: [night(4), night(5)], SOL: [night(6)] },
            learned: {},
          },
          through: { [WINDOWS]: 7, [ETHER]: 8 },
        },
        [
          namesLearned([
            legOn(HOURS),
            legOn(ETHER, "nightly"),
            legOn("KXXRP15M", "nightly"),
          ]),
          // Another bot.
          namesLearned([
            legOn("KXSOL15M"),
            legOn(ETHER, "nightly"),
            // Nothing is learned about ranges, and their odds need the night all the same.
            legOn("KXBTC", "nightly"),
          ]),
        ]
      )
    ).toEqual({
      usual: { [HOURS]: 2, KXSOL15M: null },
      nightly: { [ETHER]: 8, KXXRP15M: null },
      nights: { BTC: 5, ETH: null, XRP: null },
    })
  })

  it("is the night alone where a ladder rule trades, whatever is learned there", () => {
    const leg: TradedLeg = {
      id: "hour",
      rule: LADDER_ABOVE_98,
      markets: [{ series: HOURS, share: 1 }],
    }
    expect(
      learnedSoFar(
        { through: { [HOURS]: 1 } },
        {
          numbers: { nights: {}, learned: {} },
          through: { [HOURS]: 2 },
        },
        [namesLearned([leg])]
      )
    ).toEqual({ usual: {}, nightly: {}, nights: { BTC: null } })
  })
})
