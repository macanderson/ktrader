import type { TradedLeg } from "@ktrader/core/plan-legs"
import type { Numbers } from "@ktrader/core/pricing/nightly"
import { LADDER_ABOVE_98 } from "@ktrader/core/rules/ladder-above-98"
import { ruleWith } from "@ktrader/core/sim/testing"
import { StepClock } from "@ktrader/kalshi/testing/step-clock"
import type { JobRun } from "@ktrader/live/jobs/runs"
import type {
  SelfLearningOrder,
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
  LONG_PAUSE_MS,
  PAUSE_MS,
  TURN_MS,
} from "./self-learning"
import type { LearnedSoFar } from "./self-learning"
import type { SelfLearningEnd } from "./self-learning-process"

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const MIDNIGHT = Date.UTC(2026, 11, 29)
const [WINDOWS, HOURS, ETHER] = ["KXBTC15M", "KXBTCD", "KXETH15M"]
/** The first look comes a minute after the start of a bot. */
const FOUND_LATE_MS = MINUTE + FIRST_WAIT_MS + MINUTE

interface Turn {
  order: SelfLearningOrder
  startedTs: number
  /** What it was told, and when. */
  told: { what: "end" | "kill"; ts: number }[]
  finish: (end: Partial<SelfLearningReport> | null, detail?: string) => void
}

/** A bot at `start` that looks once a minute. A test changes `soFar` and `runs`, and ends the turns. */
function botAt(start: number, soFar: Partial<LearnedSoFar>) {
  const clock = new StepClock(start)
  const lines: { level: string; message: string; detail?: string }[] = []
  const turns: Turn[] = []
  const asked: string[] = []
  const state = {
    soFar: { usual: {}, nightly: {}, nights: {}, ...soFar },
    runs: {} as Record<string, JobRun | null>,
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
    readRun(job) {
      asked.push(job)
      return Promise.resolve(state.runs[job] ?? null)
    },
  })
  const settle = () => new Promise((done) => setImmediate(done))
  return Object.assign(state, {
    clock,
    lines,
    turns,
    asked,
    learning,
    settle,
    /** Lets time pass, with a look every minute. Whoever changes `soFar` in `each` is one of the jobs. */
    async pass(ms: number, each?: () => void): Promise<void> {
      for (const until = clock.now() + ms; clock.now() < until;) {
        clock.runUntil(Math.min(until, clock.now() + MINUTE))
        each?.()
        learning.look(clock.now(), state.soFar)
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
  it("starts nothing and asks for nothing more while the jobs work", async () => {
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
    expect(bot.asked).toEqual([])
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
    expect(bot.asked).toEqual([])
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
      const ts = MIDNIGHT - days * DAY
      bot.soFar = { ...bot.soFar, usual: { [WINDOWS]: ts } }
      bot.turn().finish({
        state: "behind",
        moved: { usual: { [WINDOWS]: ts }, nightly: {}, nights: {} },
      })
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
    const learnUntil = (ts: number) => {
      bot.soFar = { ...bot.soFar, usual: { [WINDOWS]: ts } }
      return { usual: { [WINDOWS]: ts }, nightly: {}, nights: {} }
    }
    bot
      .turn()
      .finish({ state: "behind", moved: learnUntil(MIDNIGHT - 2 * DAY) })
    await bot.pass(MINUTE)
    // The job died before that turn. Another bot's turn can move things too.
    bot.runs.minute = {
      lastTs: MIDNIGHT - DAY,
      goodTs: MIDNIGHT - DAY,
      failed: null,
    }
    await bot.pass(MINUTE)
    learnUntil(MIDNIGHT - 1.5 * DAY)
    await bot.pass(MINUTE)
    expect(bot.asked).toEqual(["minute"])
    expect(bot.lines).toHaveLength(1)
    // It is far behind still, but somebody works on it, whatever else goes wrong there.
    bot.runs.minute = {
      lastTs: bot.clock.now(),
      goodTs: MIDNIGHT - DAY,
      failed: "The journal could not be copied into the database.",
    }
    learnUntil(MIDNIGHT - DAY)
    await bot.pass(3 * HOUR)
    expect(bot.turns).toHaveLength(1)
    expect(bot.lines.slice(1)).toEqual([
      {
        level: "info",
        message:
          "The web app's scheduled jobs learn again. The bot's server has stopped doing it.",
      },
    ])
    await bot.pass(LATE_MS, () => learnUntil(windowAt(bot.clock.now())))
    expect(bot.turns).toHaveLength(1)
    expect(bot.lines).toHaveLength(2)
    expect(bot.asked).toEqual(["minute", "minute"])
  })

  it("asks after the nights job by its note, because a night comes only once a day", async () => {
    const bot = botAt(MIDNIGHT + 12 * HOUR, { nights: { BTC: MIDNIGHT - DAY } })
    await bot.pass(FOUND_LATE_MS)
    expect(bot.asked).toEqual([])
    bot.soFar = { ...bot.soFar, nights: { BTC: MIDNIGHT } }
    bot.turn().finish({
      moved: { usual: {}, nightly: {}, nights: { BTC: MIDNIGHT } },
    })
    await bot.pass(3 * MINUTE)
    expect(bot.asked).toEqual(["nights", "nights"])
    bot.runs.nights = {
      lastTs: bot.clock.now(),
      goodTs: bot.clock.now(),
      failed: null,
    }
    await bot.pass(3 * MINUTE)
    expect(bot.asked).toHaveLength(3)
    expect(bot.lines.at(-1)?.message).toMatch(
      /^The web app's scheduled jobs learn again/
    )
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

  it("leaves the work to whoever holds the lease, without a word", async () => {
    const bot = await late()
    bot.turn().finish({ state: "busy" })
    await bot.pass(LONG_PAUSE_MS - MINUTE)
    expect(bot.turns).toHaveLength(1)
    await bot.pass(2 * MINUTE)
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
        { state: "behind", moved: { usual, nightly, nights } },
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
        moved: {
          usual: { [ETHER]: MIDNIGHT - days * DAY },
          nightly: {},
          nights: {},
        },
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
          legOn(HOURS),
          legOn("KXSOL15M"),
          legOn(ETHER, "nightly"),
          legOn("KXXRP15M", "nightly"),
          // Nothing is learned about ranges, and their odds need the night all the same.
          legOn("KXBTC", "nightly"),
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
        [leg]
      )
    ).toEqual({ usual: {}, nightly: {}, nights: { BTC: null } })
  })
})
