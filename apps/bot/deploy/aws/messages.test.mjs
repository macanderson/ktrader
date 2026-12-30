import { DEFAULT_LIMITS, SIGNAL_GENESIS } from "@ktrader/core"
import { DAY_PAUSE } from "@ktrader/core/bot"
import { describe, expect, it } from "vitest"

import { newsFor, readMemory } from "./messages.mjs"

const NOW = Date.UTC(2026, 11, 28, 15)
const MINUTE = 60_000
const HOUR = 60 * MINUTE
const COMMIT = "a".repeat(40)

const status = (changes = {}) => ({
  runId: "r1",
  heartbeatTs: NOW,
  revision: 1,
  mode: "paper",
  state: "running",
  stopReason: null,
  note: "Trading.",
  limits: DEFAULT_LIMITS,
  cash: 0,
  atRisk: 0,
  pnlToday: 0,
  pnlTotal: 0,
  feesTotal: 0,
  drawdown: 0,
  armedUntil: null,
  rule: null,
  shift: { holder: "a", startedTs: 0, endsTs: null, leaseUntil: 0 },
  signals: { seq: 0, hash: SIGNAL_GENESIS },
  problem: null,
  openOrders: [],
  positions: [],
  ...changes,
})

/** Looks a minute apart, with one memory that goes from each to the next through the disk. */
function owner(start = NOW) {
  let memory = readMemory("")
  let now = start - MINUTE
  const look = (facts = {}, after = MINUTE) => {
    now += after
    const news = newsFor(memory, {
      now,
      bots: {},
      server: null,
      release: null,
      ...facts,
    })
    memory = readMemory(JSON.stringify(news.memory))
    return news.messages
  }
  /** What the paper bot says, and what else is known about it. */
  const paper = (changes = {}, { before = null, startedTs = 0 } = {}, after) =>
    look(
      { bots: { paper: { status: status(changes), before, startedTs } } },
      after
    )
  return { look, paper }
}
const subjects = (messages) => messages.map(({ subject }) => subject)

const LOST = {
  state: "halted",
  stopReason: "total_loss",
  note: "The loss of the run reached your limit.",
}
const DIFFERS = {
  state: "starting",
  stopReason: "position_mismatch",
  note: "The exchange holds something else.",
}

describe("the end of a run", () => {
  it("is told once, with the bot's own words and what to do", () => {
    const { paper } = owner()
    expect(paper()).toEqual([])
    const [message, ...rest] = paper(LOST)
    expect(rest).toEqual([])
    expect(message?.id).toBe("paper-ended-r1")
    expect(message?.subject).toBe("ktrader: the paper bot has ended its run")
    expect(message?.text).toContain(LOST.note)
    expect(message?.text).toContain("start it on the Bot page")
    expect(paper(LOST)).toEqual([])
  })

  it("is not told when the owner stopped the bot", () => {
    const { paper } = owner()
    paper()
    expect(paper({ state: "off", stopReason: "stopped_by_owner" })).toEqual([])
  })

  it("is told by the name of the bot, also when both end at once", () => {
    const { look } = owner()
    const both = { status: status(LOST), before: null, startedTs: 0 }
    expect(subjects(look({ bots: { real: both, paper: both } }))).toEqual([
      "ktrader: the bot with real money has ended its run",
      "ktrader: the paper bot has ended its run",
    ])
  })

  it("is told on the first look too, because the bot stands still", () => {
    expect(owner().paper(LOST)).toHaveLength(1)
  })
})

describe("a run that the bot started by itself", () => {
  it("is told after the end was told", () => {
    const { paper } = owner()
    paper()
    expect(paper(DIFFERS)[0]?.text).toContain("Another message says so")
    // The words change with every try, and that is no news.
    expect(paper({ ...DIFFERS, note: "The 2nd try comes later." })).toEqual([])
    expect(subjects(paper({ runId: "r2", state: "starting" }))).toEqual([
      "ktrader: the paper bot trades again",
    ])
    expect(paper({ runId: "r2" })).toEqual([])
  })

  it("is told together with the end when both fell between two looks", () => {
    const { paper } = owner()
    paper()
    const before = { reason: "unknown_order", note: "An order got lost." }
    const [message, ...rest] = paper({ runId: "r2" }, { before })
    expect(rest).toEqual([])
    expect(message?.subject).toBe(
      "ktrader: the paper bot ended a run and trades again"
    )
    expect(message?.text).toContain("An order got lost.")
    expect(paper({ runId: "r2" })).toEqual([])
  })

  it("is not told when the owner chose another strategy", () => {
    const { paper } = owner()
    paper()
    const before = { reason: "stopped_by_owner", note: "Another strategy." }
    expect(paper({ runId: "r2" }, { before })).toEqual([])
  })

  it("is not told when the owner pressed Start", () => {
    const { paper } = owner()
    paper()
    paper(LOST)
    const startedTs = NOW + 90_000
    expect(paper({ runId: "r2", state: "starting" }, { startedTs })).toEqual([])
    expect(paper({ runId: "r2" }, { startedTs })).toEqual([])
  })
})

describe("a bot that halts", () => {
  const BLOCKED = { state: "halted", note: "The books cannot be read." }

  it("is told once, and once more when it goes on", () => {
    const { paper } = owner()
    paper()
    const [message] = paper(BLOCKED)
    expect(message?.subject).toBe("ktrader: the paper bot opens no new trades")
    expect(message?.text).toContain(BLOCKED.note)
    expect(paper(BLOCKED)).toEqual([])
    expect(subjects(paper())).toEqual(["ktrader: the paper bot trades again"])
    expect(paper()).toEqual([])
  })

  it("is told when something new stands in the way after the end of a run", () => {
    const { paper } = owner()
    paper(LOST)
    const note = "The books cannot be read."
    expect(paper({ ...LOST, note, problem: note })).toHaveLength(1)
  })

  it("tells the pause of a day once a day, however often a win ends it", () => {
    const paused = { state: "halted", note: DAY_PAUSE, problem: DAY_PAUSE }
    const { paper } = owner()
    paper()
    expect(subjects(paper(paused))).toEqual([
      "ktrader: the paper bot has paused for the day",
    ])
    expect(paper()).toEqual([])
    expect(paper(paused)).toEqual([])
    expect(paper(paused, {}, 24 * HOUR)).toHaveLength(1)
  })
})

describe("the permission to trade", () => {
  const armedUntil = NOW + 25 * HOUR

  it("is told a day before its end, and at its end", () => {
    const { paper } = owner()
    expect(paper({ armedUntil })).toEqual([])
    const [soon] = paper({ armedUntil }, {}, HOUR)
    expect(soon?.subject).toBe(
      "ktrader: the paper bot may trade for less than a day"
    )
    expect(soon?.text).toContain("Dec 29, 2026, 11:00 AM in New York")
    expect(paper({ armedUntil })).toEqual([])
    const over = { state: "off", stopReason: "expired", note: "It ran out." }
    expect(subjects(paper({ ...over, armedUntil }, {}, 24 * HOUR))).toEqual([
      "ktrader: the paper bot may no longer trade",
    ])
    expect(paper({ ...over, armedUntil })).toEqual([])
  })

  it("is told when it runs out while the bot puts its books right", () => {
    const { paper } = owner()
    paper({ ...DIFFERS, armedUntil: NOW + HOUR })
    const after = { ...DIFFERS, state: "halted", armedUntil: NOW + HOUR }
    expect(subjects(paper(after, {}, HOUR))).toEqual([
      "ktrader: the paper bot may no longer trade",
    ])
    expect(paper(after)).toEqual([])
  })

  it("says nothing about one without an end, or of a bot that is off", () => {
    const { paper } = owner()
    expect(paper()).toEqual([])
    expect(
      paper({
        state: "off",
        stopReason: "stopped_by_owner",
        armedUntil: NOW + HOUR,
      })
    ).toEqual([])
  })
})

describe("the process and the server", () => {
  const server = { boot: "one", place: "a", restarts: 0 }

  it("tells a start that nobody asked for, and not each one of a row", () => {
    const { look } = owner()
    expect(look({ server })).toEqual([])
    expect(look({ server: { ...server, restarts: 1 } })).toHaveLength(1)
    expect(look({ server: { ...server, restarts: 7 } })).toEqual([])
    expect(look({ server: { ...server, restarts: 8 } }, 2 * HOUR)).toHaveLength(
      1
    )
  })

  it("says nothing about a move to the other place or a start by hand", () => {
    const { look } = owner()
    look({ server: { ...server, restarts: 3 } })
    expect(look({ server: { ...server, place: "b", restarts: 4 } })).toEqual([])
    expect(look({ server: { ...server, place: "b" } })).toEqual([])
  })

  it("tells that the server has started again", () => {
    const { look } = owner()
    look({ server })
    expect(subjects(look({ server: { ...server, boot: "two" } }))).toEqual([
      "ktrader: the bot's server has started again",
    ])
  })
})

describe("the versions", () => {
  const release = {
    checkedTs: NOW,
    current: { commit: "b".repeat(40), ts: 0 },
    ready: null,
    previous: null,
    strategies: {},
    move: null,
    problem: null,
  }
  const ready = {
    commit: COMMIT,
    ts: 0,
    readyTs: NOW,
    changes: ["Trade better", "Look faster"],
    count: 2,
  }

  it("tells a new version once, with what changed and that the owner decides", () => {
    const { look } = owner()
    expect(look({ release })).toEqual([])
    const [message] = look({ release: { ...release, ready } })
    expect(message?.id).toBe(`ready-${COMMIT}`)
    expect(message?.text).toContain("- Trade better\n- Look faster")
    expect(message?.text).toContain('press "Move both bots"')
    expect(look({ release: { ...release, ready } })).toEqual([])
  })

  it("tells a move that failed once, and one that went well not at all", () => {
    const { look } = owner()
    const move = {
      id: "click-1",
      commit: COMMIT,
      strategies: { paper: null, real: null },
      askedTs: NOW,
      state: "failed",
      ts: NOW,
      problem: "The other version did not start.",
    }
    const [message] = look({ release: { ...release, move } })
    expect(message?.text).toContain("The other version did not start.")
    expect(look({ release: { ...release, move } })).toEqual([])
    const done = { ...move, id: "click-2", state: "done", problem: null }
    expect(look({ release: { ...release, move: done } })).toEqual([])
  })
})

it("begins anew when its memory cannot be read", () => {
  expect(readMemory("{ half a").bots).toEqual({})
  expect(readMemory("null").bots).toEqual({})
})

it("keeps every subject short and plain, because AWS refuses others", () => {
  const { look } = owner()
  const facts = { status: status(LOST), before: null, startedTs: 0 }
  for (const { subject, id } of look({ bots: { real: facts, paper: facts } })) {
    expect(subject).toMatch(/^[ -~]{1,99}$/)
    expect(id).toMatch(/^[\w.-]+$/)
  }
})
