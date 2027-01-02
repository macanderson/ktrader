import { DEFAULT_LIMITS, DOLLAR, SIGNAL_GENESIS } from "@ktrader/core"
import { DAY_PAUSE } from "@ktrader/core/bot"
import { describe, expect, it } from "vitest"

import { newsFor, readMemory } from "./messages.mjs"

const NOW = Date.UTC(2026, 11, 28, 15)
const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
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
function owner(start = NOW, saved = "") {
  let memory = readMemory(saved)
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

describe("an end that the bot cannot put right", () => {
  it("is told once when the bot is not back after ten minutes", () => {
    const { paper } = owner()
    paper()
    paper(DIFFERS)
    expect(paper(DIFFERS, {}, 9 * MINUTE)).toEqual([])
    const [late, ...rest] = paper(DIFFERS)
    expect(rest).toEqual([])
    expect(late?.subject).toBe("ktrader: the paper bot has not come back yet")
    expect(late?.text).toContain(DIFFERS.note)
    expect(paper(DIFFERS, {}, HOUR)).toEqual([])
    expect(subjects(paper({ runId: "r2" }))).toEqual([
      "ktrader: the paper bot trades again",
    ])
  })

  it("is told once more when it repeats, and then only when a run lasts", () => {
    const { paper } = owner()
    paper()
    expect(paper(DIFFERS)).toHaveLength(1)
    expect(paper({ runId: "r2" })).toHaveLength(1)
    expect(subjects(paper({ ...DIFFERS, runId: "r2" }))).toEqual([
      "ktrader: the paper bot keeps ending its runs",
    ])
    for (const [run, next] of [
      ["r3", "r4"],
      ["r4", "r5"],
    ]) {
      expect(paper({ runId: run })).toEqual([])
      expect(paper({ ...DIFFERS, runId: run })).toEqual([])
      // This one fell between two looks.
      const before = { reason: "too_many_errors", note: "Stopped." }
      expect(paper({ runId: next }, { before })).toEqual([])
    }
    expect(paper({ runId: "r5" }, {}, 50 * MINUTE)).toEqual([])
    expect(subjects(paper({ runId: "r5" }, {}, 10 * MINUTE))).toEqual([
      "ktrader: the paper bot trades again",
    ])
    expect(paper({ ...DIFFERS, runId: "r5" }, {}, 2 * HOUR)).toHaveLength(1)
  })

  it("does not hide the end over a loss", () => {
    const { paper } = owner()
    paper()
    paper(DIFFERS)
    paper({ runId: "r2" })
    paper({ ...DIFFERS, runId: "r2" })
    paper({ runId: "r3" })
    expect(subjects(paper({ ...LOST, runId: "r3" }))).toEqual([
      "ktrader: the paper bot has ended its run",
    ])
  })
})

describe("the health of the jobs and the recorder", () => {
  const WELL = {
    jobs: { status: 200, body: { ok: true, late: [], problems: [] } },
    recorder: { status: 200, body: { recording: true, server: { ok: true } } },
  }
  const late = (...names) => ({
    status: 503,
    body: {
      ok: false,
      late: names,
      problems: names.map((name) => `The ${name} job is late.`),
    },
  })
  /** Rounds five minutes apart. The server looks five times at each. */
  function rounds(start) {
    const { look } = owner(start)
    let ts = start ?? NOW
    return (changes = {}) => {
      ts += 5 * MINUTE
      const health = { ts, ...WELL, ...changes }
      return [1, 2, 3, 4, 5].flatMap(() => look({ health }))
    }
  }
  const quiet = { status: 0, body: null }

  it("is told when a job is late in two rounds, once, and when all is well", () => {
    const round = rounds()
    expect(round()).toEqual([])
    expect(round({ jobs: late("news") })).toEqual([])
    const [message, ...rest] = round({ jobs: late("news") })
    expect(rest).toEqual([])
    expect(message?.subject).toBe(
      "ktrader: a scheduled job of the web app needs a look"
    )
    expect(message?.text).toContain("The news job is late.")
    expect(round({ jobs: late("news") })).toEqual([])
    expect(subjects(round())).toEqual([
      "ktrader: the scheduled jobs are well again",
    ])
    expect(round()).toEqual([])
  })

  it("is not told over one bad round, such as a deployment", () => {
    const round = rounds()
    expect(round({ jobs: quiet })).toEqual([])
    expect(round()).toEqual([])
    expect(round({ jobs: quiet })).toEqual([])
  })

  it("is told again when another job is late as well", () => {
    const round = rounds()
    round({ jobs: late("news") })
    round({ jobs: late("news") })
    round({ jobs: late("news", "archive") })
    expect(round({ jobs: late("news", "archive") })).toHaveLength(1)
    expect(round({ jobs: late("news", "archive") })).toEqual([])
  })

  it("is told again when a job is late again while another one never got well", () => {
    const round = rounds()
    const stuck = late("shepherd")
    const both = late("shepherd", "news")
    round({ jobs: stuck })
    expect(round({ jobs: stuck })).toHaveLength(1)
    round({ jobs: both })
    expect(round({ jobs: both })).toHaveLength(1)
    // One good round, or a web app that does not answer, forgets nothing.
    for (const between of [stuck, quiet, quiet]) round({ jobs: between })
    expect(round({ jobs: both })).toEqual([])
    expect(round({ jobs: both })).toEqual([])
    round({ jobs: stuck })
    round({ jobs: stuck })
    expect(round({ jobs: both })).toEqual([])
    expect(round({ jobs: both })[0]?.text).toContain("The news job is late.")
  })

  const full = {
    status: 503,
    body: { ok: false, late: [], problems: ["The database is 80% full."] },
  }
  /** As `apps/web/app/api/jobs/health/health.ts` answers when it cannot read, and without file storage. */
  const unread = {
    status: 503,
    body: { ok: false, problems: ["The jobs' records could not be read."] },
  }
  const unstored = {
    status: 503,
    body: {
      ...{ ok: false, late: [], missing: ["file_storage"] },
      problems: ["File storage is not connected."],
    },
  }

  /** How many messages came in all, with each answer in two rounds. */
  const sent = (...answers) => {
    const round = rounds()
    return answers.flatMap((jobs) => [...round({ jobs }), ...round({ jobs })])
      .length
  }

  it("keeps a trouble without a job's name while a job is late as well", () => {
    const news = late("news")
    // The database, then the news job, which got well once and is late anew.
    expect(sent(full, news, full, news, full)).toBe(3)
  })

  it("forgets no job over an answer that cannot read the jobs' records", () => {
    const stuck = late("shepherd")
    for (const blind of [unread, unstored])
      expect(sent(stuck, blind, stuck)).toBe(2)
  })

  it.each([
    ["away", quiet],
    ["unread", unread],
  ])("needs two good rounds after one that is %s", (_name, blind) => {
    const round = rounds()
    const both = late("shepherd", "news")
    round({ jobs: both })
    expect(round({ jobs: both })).toHaveLength(1)
    round({ jobs: blind })
    round({ jobs: late("shepherd") })
    expect(round({ jobs: both })).toEqual([])
    expect(round({ jobs: both })).toEqual([])
  })

  it("calls all well also when every job that was told of is forgotten by then", () => {
    const round = rounds()
    round({ jobs: late("news") })
    round({ jobs: late("news") })
    // Each of the other two is late for one round, so neither is told.
    expect(round({ jobs: late("archive") })).toEqual([])
    expect(round({ jobs: late("scores") })).toEqual([])
    expect(subjects(round())).toEqual([
      "ktrader: the scheduled jobs are well again",
    ])
    expect(round()).toEqual([])
  })

  it("says nothing of the minute job in any week's maintenance while another job stays late", () => {
    const week = 7 * 24 * HOUR
    // Thursdays, 3:00 AM in New York.
    for (const first of [Date.UTC(2026, 11, 31, 8), Date.UTC(2027, 0, 7, 8)]) {
      const round = rounds(first - week)
      const stuck = late("shepherd")
      round({ jobs: stuck })
      expect(round({ jobs: stuck })).toHaveLength(1)
      const next = rounds(first)
      next({ jobs: stuck })
      next({ jobs: stuck })
      for (let count = 0; count < 4; count++)
        expect(next({ jobs: late("shepherd", "minute") })).toEqual([])
    }
    let memory = readMemory("")
    const told = []
    for (let count = 0; count < 3; count++)
      for (const [after, jobs] of [
        [0, late("shepherd")],
        [5, late("shepherd")],
        [10, late("shepherd", "minute")],
        [15, late("shepherd", "minute")],
        [150, late("shepherd")],
      ]) {
        const ts = Date.UTC(2026, 11, 31, 8) + count * week + after * MINUTE
        const health = { ts, jobs, recorder: null }
        const facts = { bots: {}, server: null, release: null, health }
        const news = newsFor(memory, { now: ts, ...facts })
        memory = readMemory(JSON.stringify(news.memory))
        told.push(...news.messages)
      }
    expect(told.map(({ text }) => text.split("\n")[0])).toEqual([
      "The shepherd job is late.",
    ])
  })

  it("does not count Kalshi's maintenance as a good round of the minute job", () => {
    // Thursday, 2:40 AM in New York.
    let memory = readMemory("")
    const look = (hour, minute, ...names) => {
      const ts = Date.UTC(2026, 11, 31, hour, minute)
      const health = { ts, jobs: late(...names), recorder: null }
      const facts = { bots: {}, server: null, release: null, health }
      const news = newsFor(memory, { now: ts, ...facts })
      memory = readMemory(JSON.stringify(news.memory))
      return news.messages.length
    }
    look(7, 40, "shepherd", "minute")
    expect(look(7, 45, "shepherd", "minute")).toBe(1)
    look(10, 15, "shepherd", "minute")
    look(10, 25, "shepherd")
    expect(look(10, 30, "shepherd", "minute")).toBe(0)
    expect(look(10, 35, "shepherd", "minute")).toBe(0)
  })

  it("is told when nothing is late and the jobs are not well all the same", () => {
    const round = rounds()
    round({ jobs: full })
    expect(round({ jobs: full })[0]?.text).toContain("80% full")
  })

  it("does not call the minute job late in Kalshi's weekly maintenance", () => {
    // Thursday, 3:00 AM in New York.
    const round = rounds(Date.UTC(2026, 11, 31, 8))
    for (let ts = 0; ts < 2 * HOUR; ts += 5 * MINUTE)
      expect(round({ jobs: late("minute") })).toEqual([])
    expect(round()).toEqual([])
    const other = rounds(Date.UTC(2026, 11, 31, 8))
    other({ jobs: late("minute", "news") })
    expect(other({ jobs: late("minute", "news") })).toHaveLength(1)
  })

  it("names the setting when the web app refuses the secret or is not there", () => {
    const refused = { status: 401, body: null }
    const round = rounds()
    round({ jobs: refused, recorder: refused })
    const messages = round({ jobs: refused, recorder: refused })
    expect(messages).toHaveLength(1)
    expect(messages[0]?.text).toContain("JOBS_SECRET")
    const other = rounds()
    other({ jobs: quiet, recorder: null })
    const [away, ...rest] = other({ jobs: quiet, recorder: null })
    expect(rest).toEqual([])
    expect(away?.text).toContain("WEB_ADDRESS")
  })

  it("is told when the recorder on a server is not well, and when it is again", () => {
    const round = rounds()
    const recorder = {
      status: 200,
      body: {
        recording: true,
        problems: ["No prices are arriving from kraken BTC."],
        server: { ok: false },
      },
    }
    round({ recorder })
    const [message] = round({ recorder })
    expect(message?.subject).toBe("ktrader: the recorder needs a look")
    expect(message?.text).toContain("from kraken BTC")
    expect(subjects(round())).toEqual(["ktrader: the recorder is well again"])
  })

  it("is told when no shift records, and not over an old problem of one", () => {
    const shifts = (recording) => ({
      recorder: {
        status: 200,
        body: { recording, problems: ["A shift was late."], server: null },
      },
    })
    const round = rounds()
    round(shifts(true))
    expect(round(shifts(true))).toEqual([])
    round(shifts(false))
    expect(round(shifts(false))).toHaveLength(1)
  })

  it("is told when the recorder on this server does not answer", () => {
    const round = rounds()
    round({ jobs: null, recorder: quiet })
    expect(round({ jobs: null, recorder: quiet })[0]?.text).toContain(
      "does not answer"
    )
  })

  it("says nothing while nobody asks", () => {
    const round = rounds()
    round({ jobs: null, recorder: null })
    expect(round({ jobs: null, recorder: null })).toEqual([])
    expect(owner().look({ health: null })).toEqual([])
  })
})

describe("what the web app has to tell", () => {
  const day = (id) => ({
    ...{ id: `books-real-${id}`, ts: 1 },
    title: "the books with real money differ from Kalshi's",
    text: `What ktrader booked on ${id} differs.`,
  })
  const [FIRST, SECOND] = [day("2026-12-26"), day("2026-12-27")]
  /** The other source: a sign of the watch. */
  const FADED = {
    id: "faded-results-paper-KXETH15M-abc-1",
    ts: 1,
    title: "an edge may have faded",
    text: "The orders lost more than chance explains.",
  }
  /** Rounds five minutes apart, each with what the web app says is news. */
  function rounds() {
    const { look } = owner()
    let ts = NOW
    return (body, status = 200) => {
      ts += 5 * MINUTE
      const health = { ts, jobs: { status, body }, recorder: null }
      return [1, 2, 3].flatMap(() => look({ health }))
    }
  }
  const well = (...news) => ({ ok: true, late: [], problems: [], news })

  it("is sent at once and once, and a second one also while the first one stands", () => {
    const round = rounds()
    expect(round(well())).toEqual([])
    expect(round(well(FIRST))).toEqual([
      {
        id: `web-${FIRST.id}`,
        subject: `ktrader: ${FIRST.title}`,
        text: FIRST.text,
      },
    ])
    expect(round(well(FIRST))).toEqual([])
    expect(round(well(FIRST, SECOND)).map(({ text }) => text)).toEqual([
      SECOND.text,
    ])
    expect(round(well(FIRST, SECOND))).toEqual([])
  })

  it("is sent once from each source: the books, and the signs of the watch", () => {
    const round = rounds()
    round(well(FIRST))
    expect(round(well(FIRST, FADED))).toEqual([
      {
        id: `web-${FADED.id}`,
        subject: "ktrader: an edge may have faded",
        text: FADED.text,
      },
    ])
    const doubt = { ...FADED, id: "doubt-1", title: "a sign is in doubt" }
    expect(subjects(round(well(FIRST, FADED, doubt)))).toEqual([
      "ktrader: a sign is in doubt",
    ])
    expect(round(well(FIRST, FADED, doubt))).toEqual([])
  })

  it("is not sent again after rounds in which the web app was away", () => {
    const round = rounds()
    round(well(FADED))
    round(null, 0)
    expect(subjects(round(null, 0))).toEqual([
      "ktrader: a scheduled job of the web app needs a look",
    ])
    expect(subjects(round(well(FADED)))).toEqual([
      "ktrader: the scheduled jobs are well again",
    ])
  })

  it("is never called over when the web app no longer names it, and not sent again", () => {
    const round = rounds()
    round(well(FIRST))
    for (let count = 0; count < 5; count++) expect(round(well())).toEqual([])
    expect(round(well(FIRST))).toEqual([])
  })

  it("is not sent again when a server from before the books had sent it under its older name", () => {
    const NEWER = { ...FADED, id: "faded-results-paper-KXETH15M-def-2" }
    let memory = readMemory(
      JSON.stringify({ heard: [`watch-${FADED.id}`, "watch-gone"] })
    )
    let ts = NOW
    const told = (...news) => {
      ts += 5 * MINUTE
      const health = {
        ...{ ts, recorder: null },
        jobs: { status: 200, body: well(...news) },
      }
      const facts = { bots: {}, server: null, release: null, health }
      const next = newsFor(memory, { now: ts, ...facts })
      memory = readMemory(JSON.stringify(next.memory))
      return next.messages.map(({ id }) => id)
    }
    expect(told(FADED, NEWER, FIRST)).toEqual([
      `web-${NEWER.id}`,
      `web-${FIRST.id}`,
    ])
    expect(told(FADED, NEWER, FIRST)).toEqual([])
    // From now on it is known by its own name as well.
    expect(memory.heard).toContain(`web-${FADED.id}`)
  })

  it("hides no fault of a job, and is none itself", () => {
    const round = rounds()
    const late = {
      ...well(FIRST),
      ok: false,
      late: ["news"],
      problems: ["The news job is late."],
    }
    expect(subjects(round(late))).toEqual([`ktrader: ${FIRST.title}`])
    expect(subjects(round(late))).toEqual([
      "ktrader: a scheduled job of the web app needs a look",
    ])
    expect(subjects(round(well(FIRST)))).toEqual([
      "ktrader: the scheduled jobs are well again",
    ])
  })

  it("takes an answer of an older web app and a memory of an older server", () => {
    const round = rounds()
    expect(round({ ok: true, late: [], problems: [] })).toEqual([])
    expect(round(null, 0)).toEqual([])
    expect(readMemory('{"healthTs":1}').heard).toEqual([])
  })

  it("leaves out what it cannot read, and cleans an id for the name of a file", () => {
    const round = rounds()
    expect(round(well(null, "x", { id: 4 }, { ...FIRST, text: 1 }))).toEqual([])
    expect(round(well({ ...FIRST, id: "a b/c" }))[0]?.id).toBe("web-a-b-c")
  })
})

describe("the learning that the bots trade by", () => {
  it("is told once when it is old, and once when it is fresh again", () => {
    const { look } = owner()
    const old = { learning: { problem: "Nothing new was learned." } }
    expect(look({ learning: { problem: null } })).toEqual([])
    const [message, ...rest] = look(old)
    expect(rest).toEqual([])
    expect(message?.subject).toBe(
      "ktrader: what the bots have learned is old or gone"
    )
    expect(message?.text).toContain("Nothing new was learned.")
    expect(look(old)).toEqual([])
    // Between two runs nobody can tell, and that is no good news.
    expect(look({ learning: null })).toEqual([])
    expect(look(old)).toEqual([])
    expect(subjects(look({ learning: { problem: null } }))).toEqual([
      "ktrader: the learning is up to date again",
    ])
    expect(look({ learning: { problem: null } })).toEqual([])
  })

  it("is told once a day that the bot's server has too little memory to learn", () => {
    const { look } = owner()
    const SHORT = "ktrader: the bot's server has too little memory to learn"
    /** What every bot of the server says of the process that ended so many hours after the first look. */
    const short = (hours) => {
      const learnerOutOfMemoryTs = NOW + hours * HOUR
      const one = {
        status: status({ learnerOutOfMemoryTs }),
        before: null,
        startedTs: 0,
      }
      return look({ bots: { real: one, paper: one } })
    }
    const [message, ...rest] = short(0)
    expect(rest).toEqual([])
    expect(message?.subject).toBe(SHORT)
    expect(message?.text).toContain(
      "its memory ran out on Dec 28, 2026, 10:00 AM in New York"
    )
    expect(short(0)).toEqual([])
    expect(short(0.25)).toEqual([])
    expect(short(24)).toEqual([])
    expect(subjects(short(24.25))).toEqual([SHORT])
  })

  const TOLD = "ktrader: the bot's server learns in place of the web app"
  const BACK = "ktrader: the web app learns again"
  /** What the bot's server learned last, each with the hours since the web app has. A name of letters alone is a coin's. */
  const byServer = (hours, { isTraded = true, problem = null } = {}) => ({
    learning: {
      problem,
      standIn: Object.entries(hours).map(([name, ago]) => {
        const job = /^KX/.test(name) ? "minute" : "nights"
        const ts = NOW - ago * HOUR
        return { key: `${job} ${name}`, job, name, ts, isTraded }
      }),
    },
  })
  const WELL = byServer({})
  const LONG = { KXBTC15M: 40, KXETH15M: 41 }
  const byNobody = (hours) =>
    byServer(hours, { problem: "Nothing new was learned." })

  it("is told once when the web app is a day and a half behind the bot's server, and once when it learns again", () => {
    const { look } = owner()
    expect(look(WELL)).toEqual([])
    expect(look(byServer({ KXBTC15M: 35 }))).toEqual([])
    const [message, ...rest] = look(byServer(LONG))
    expect(rest).toEqual([])
    expect(message?.subject).toBe(TOLD)
    expect(message?.text).toMatch(
      /^The web app's minute job has learned nothing about KXBTC15M and KXETH15M since 2026-12-26 23:00 UTC\.\n\n/
    )
    expect(look(byServer(LONG))).toEqual([])
    // Between two runs nobody can tell.
    expect(look({ learning: null })).toEqual([])
    expect(look(byServer(LONG))).toEqual([])
    // It has learned about one of them by itself, and not about the other.
    expect(look(byServer({ KXETH15M: 41 }))).toEqual([])
    const [back, ...more] = look(WELL)
    expect(more).toEqual([])
    expect(back).toMatchObject({
      subject: BACK,
      text: "The web app's minute job does its work again, and the bot's server has stopped doing it. You do not have to do anything.",
    })
    expect(look(WELL)).toEqual([])
  })

  it("is one message for each change, also when nobody learned for a while", () => {
    const { look } = owner()
    const next = (facts) => subjects(look(facts))
    const old = ["ktrader: what the bots have learned is old or gone"]
    const fresh = ["ktrader: the learning is up to date again"]
    expect(next(byNobody(LONG))).toEqual(old)
    expect(next(byServer(LONG))).toEqual([TOLD])
    expect(next(byNobody(LONG))).toEqual(old)
    // Who learns was told already.
    expect(next(byServer(LONG))).toEqual(fresh)
    expect(next(byNobody(LONG))).toEqual(old)
    expect(next(WELL)).toEqual(fresh)
    expect(next(WELL)).toEqual([])
  })

  it("names every job that has stopped, in one message when they stopped together", () => {
    const { look } = owner()
    // They stopped at ten in the evening. The newest night was that of the midnight before.
    expect(look(byServer({ Bitcoin: 51, KXBTC15M: 29 }))).toEqual([])
    const [both, ...rest] = look(byServer({ Bitcoin: 51.5, KXBTC15M: 29.5 }))
    expect(rest).toEqual([])
    expect(both?.text).toMatch(
      /^The web app's minute job has learned nothing about KXBTC15M since \S+ \S+ UTC\. The web app's nights job has made no nightly numbers for Bitcoin since those of 2026-12-26 11:30 UTC\.\n\n/
    )
    expect(look(byServer({ Bitcoin: 62, KXBTC15M: 40 }))).toEqual([])
    // The next night shows that the nights job works, a day after the minute job.
    expect(look(byServer({ Bitcoin: 62 }))).toEqual([])
    expect(look(WELL)).toMatchObject([
      {
        subject: BACK,
        text: expect.stringMatching(
          /^The web app's minute job and nights job do their work again, and/
        ),
      },
    ])
  })

  it("is told of the second job when that stops while the first one is still away", () => {
    const { look } = owner()
    expect(subjects(look(byServer({ Bitcoin: 52 })))).toEqual([TOLD])
    // The hourly contracts wait for hours for a result, so the server learns them along with the night.
    expect(look(byServer({ Bitcoin: 76, KXBTCD: 5 }))).toEqual([])
    const [second, ...rest] = look(byServer({ Bitcoin: 100, KXBTCD: 37 }))
    expect(rest).toEqual([])
    expect(second?.subject).toBe(TOLD)
    expect(second?.text).toContain(
      "minute job has learned nothing about KXBTCD"
    )
    expect(look(byServer({ Bitcoin: 101, KXBTCD: 38 }))).toEqual([])
  })

  it("is told nothing of a single night, which the web app could not make up for", () => {
    const { look } = owner()
    // The web app was away for a night. The day after nobody can tell whether it works by now.
    expect(look(byServer({ Bitcoin: 28 }))).toEqual([])
    expect(look(byServer({ Bitcoin: 48 }))).toEqual([])
    // It has made the next night in time.
    expect(look(WELL)).toEqual([])
  })

  it("says nothing about the web app when the bots trade something else by now", () => {
    const { look } = owner()
    expect(subjects(look(byServer({ Bitcoin: 900 })))).toEqual([TOLD])
    const untraded = byServer({ Bitcoin: 900 }, { isTraded: false })
    expect(look(untraded)).toEqual([])
    expect(look(untraded)).toEqual([])
    // The bots trade another coin whose nights the same job does not make.
    expect(look(byServer({ Ethereum: 900 }))).toEqual([])
    expect(subjects(look(WELL))).toEqual([BACK])
    // What no bot trades is no news by itself.
    expect(look(untraded)).toEqual([])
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

describe("an account with its cash on another of Kalshi's exchanges", () => {
  const STRANDED = { cash: 0, worth: 0, cashElsewhere: 60 * DOLLAR }

  it("is told once, with the amount and where to move it", () => {
    const { look } = owner()
    const real = (changes) =>
      look({
        bots: { real: { status: status(changes), before: null, startedTs: 0 } },
      })
    expect(real({ cash: 60 * DOLLAR, worth: 60 * DOLLAR })).toEqual([])
    const [message, ...rest] = real(STRANDED)
    expect(rest).toEqual([])
    expect(message?.subject).toBe(
      "ktrader: the bot with real money has no money where it trades"
    )
    expect(message?.text).toContain("$60.00")
    expect(message?.text).toContain("kalshi.com/account/exchange-indexes")
    expect(real(STRANDED)).toEqual([])
    // Somebody moved it, and later it is the same again.
    expect(real({ cash: 60 * DOLLAR, worth: 60 * DOLLAR })).toEqual([])
    expect(real(STRANDED)).toHaveLength(1)
  })

  it("is told of a bot that moves money by itself only when it does not, with the reason", () => {
    const { look } = owner()
    const real = (changes) =>
      look({
        bots: { real: { status: status(changes), before: null, startedTs: 0 } },
      })
    const moving = { ...STRANDED, movesCash: true }
    expect(real(moving)).toEqual([])
    // Cash on its way counts for the worth, and no more once it is stuck.
    expect(real({ ...moving, worth: 60 * DOLLAR })).toEqual([])
    const cashStuck = "Moving it is switched off in the trading settings."
    const [message] = real({ ...moving, cashStuck })
    expect(message?.text).toContain(`${cashStuck} It buys nothing until`)
    expect(message?.text).toContain("kalshi.com/account/exchange-indexes")
  })

  it("is not told while the bot has something to trade with, or no run is on", () => {
    for (const changes of [
      // All of its cash is in what it bought.
      { ...STRANDED, worth: 5 * DOLLAR },
      { ...STRANDED, cash: DOLLAR, worth: undefined },
      { ...STRANDED, cashElsewhere: undefined },
      { ...STRANDED, runId: null },
    ])
      expect(owner().paper(changes)).toEqual([])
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

  it("tells a new private package once, by its version, also on the same commit", () => {
    const { look } = owner()
    expect(look({ release: { ...release, ready } })).toHaveLength(1)
    const more = { ...ready, package: "0.2.0", changes: [], count: 0 }
    const [message] = look({ release: { ...release, ready: more } }, DAY)
    expect(message?.id).toBe(`ready-${COMMIT}-0.2.0`)
    expect(message?.text).toContain("version 0.2.0 of the private package")
    expect(message?.text).not.toContain("0 changes")
    expect(look({ release: { ...release, ready: more } })).toEqual([])
  })

  /** The nth version of a day, with all that changed since the version that trades. */
  const nth = (n) => ({
    ...ready,
    commit: n.toString(16).padStart(40, "0"),
    changes: Array.from({ length: n }, (_, k) => `Change ${n - k}`),
    count: n,
  })
  const at = (n) => ({ release: { ...release, ready: n && nth(n) } })

  it("sends one message about 20 versions in a day, and one about a failed job at once", () => {
    const { look } = owner()
    const well = { status: 200, body: { ok: true, late: [], problems: [] } }
    const failed = {
      status: 503,
      body: { ok: false, late: ["news"], problems: ["The news job is late."] },
    }
    const sent = []
    for (let minute = 0; minute <= DAY / MINUTE; minute += 1) {
      // A version every hour, and a round of the health every five minutes. The job fails in the tenth hour.
      const n = Math.min(20, 1 + Math.floor(minute / 60))
      const round = Math.floor(minute / 5)
      const jobs = round >= 120 ? failed : well
      const health = { ts: NOW + round * 5 * MINUTE, jobs, recorder: null }
      for (const message of look({ ...at(n), health }))
        sent.push({ minute, ...message })
    }
    expect(sent.map(({ minute, subject }) => `${minute} ${subject}`)).toEqual([
      "0 ktrader: a new version of the bot is ready",
      // The second round that shows it.
      "605 ktrader: a scheduled job of the web app needs a look",
      // The next day begins.
      "1440 ktrader: a new version of the bot is ready",
    ])
    // Everything since the version that trades, and not since the last message.
    const last = sent.at(-1)
    expect(last?.text).toContain(`Version ${nth(20).commit.slice(0, 7)} is`)
    expect(last?.text).toContain("It has 20 changes since the version that")
    for (const change of nth(20).changes)
      expect(last?.text).toContain(`- ${change}\n`)
    expect(last?.text).not.toContain("more.")
  })

  it("tells of a bot and of a failed move at once while a version waits for its day", () => {
    const { look } = owner()
    expect(look(at(1))).toHaveLength(1)
    const move = {
      ...{ id: "click-1", commit: COMMIT, askedTs: NOW, ts: NOW },
      ...{ strategies: { paper: null, real: null }, state: "failed" },
      problem: "The other version did not start.",
    }
    const paper = { status: status(LOST), before: null, startedTs: 0 }
    const facts = { release: { ...at(2).release, move }, bots: { paper } }
    expect(subjects(look(facts))).toEqual([
      "ktrader: the paper bot has ended its run",
      "ktrader: the bots were not moved to the other version",
    ])
  })

  it("names every change of a day with more versions than a page shows", () => {
    const { look } = owner()
    expect(look(at(1))).toHaveLength(1)
    const [message] = look(at(60), DAY)
    expect(message?.text).toContain("It has 60 changes")
    for (const change of nth(60).changes)
      expect(message?.text).toContain(`- ${change}\n`)
    expect(message?.text).not.toContain("more.")
  })

  it("says how many changes the server's list leaves out", () => {
    const { look } = owner()
    const long = { ...nth(20), count: 57 }
    const [message] = look({ release: { ...release, ready: long } })
    expect(message?.text).toContain("It has 57 changes")
    expect(message?.text).toContain("- Change 1\n- And 37 more.")
  })

  it("tells of no version that is gone, was told already or changes nothing of the bot", () => {
    const { look } = owner()
    expect(look(at(1))).toHaveLength(1)
    // Another one came and was taken back while it waited.
    expect(look(at(2))).toEqual([])
    expect(look(at(1), 2 * DAY)).toEqual([])
    // The bots have moved to the newest.
    expect(look(at(null), DAY)).toEqual([])
    const same = { ...nth(3), changes: [], count: 0 }
    expect(look({ release: { ...release, ready: same } })).toEqual([])
    // What changes nothing does not use up the day.
    expect(look(at(4))).toHaveLength(1)
  })

  it("goes on from the memory of a server that told of every version, with none twice and none lost", () => {
    // As that server wrote it: what it told last, and no moment.
    const { readyToldTs, ...old } = { ...readMemory(""), ready: nth(1).commit }
    expect(readyToldTs).toBeNull()
    const { look } = owner(NOW, JSON.stringify(old))
    expect(look(at(1))).toEqual([])
    expect(look(at(2))).toEqual([])
    expect(look(at(3), DAY - 2 * MINUTE)).toEqual([])
    const [message, ...rest] = look(at(3))
    expect(rest).toEqual([])
    expect(message?.id).toBe(`ready-${nth(3).commit}`)
    expect(look(at(3))).toEqual([])
    // One that has told of none yet tells of the first at once.
    const fresh = owner(NOW, JSON.stringify({ ...old, ready: null }))
    expect(fresh.look(at(1))).toHaveLength(1)
  })

  it("leaves a memory from which a server of before tells what still waits", () => {
    const { memory } = newsFor(
      { ...readMemory(""), ready: nth(1).commit, readyToldTs: NOW },
      { now: NOW + HOUR, bots: {}, server: null, ...at(2) }
    )
    // It compares this name with the version that is ready.
    expect(memory.ready).toBe(nth(1).commit)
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

describe("Kalshi's messages that come late", () => {
  /** Late from one minute to another, all of that time unless told otherwise. */
  const late = (sinceMin, lastMin, heartbeatMin = lastMin, lateMs) => ({
    heartbeatTs: NOW + heartbeatMin * MINUTE,
    lateMessages: {
      longestPauseMs: 9_000,
      spell: {
        sinceTs: NOW + sinceMin * MINUTE,
        lastTs: NOW + lastMin * MINUTE,
        lateMs: lateMs ?? (lastMin - sinceMin) * MINUTE,
        worstMs: 35_000,
        busy: 99,
        processor: 48,
      },
    },
  })

  it("are told once after more than a minute, and once when an hour went well", () => {
    const { paper } = owner()
    expect(paper(late(0, 0))).toEqual([])
    expect(paper(late(0, 1))).toEqual([])
    const [message, ...rest] = paper(late(0, 2))
    expect(rest).toEqual([])
    expect(message?.subject).toBe("ktrader: the paper bot hears Kalshi late")
    expect(message?.text).toContain(
      "late for 120 seconds in all, by up to 35.0 seconds"
    )
    expect(message?.text).toContain("work for 99%")
    expect(message?.text).toContain("a processor for 48%")
    expect(paper(late(0, 17))).toEqual([])
    // Short ones belong to the same trouble, and so does another long one.
    expect(paper(late(40, 40))).toEqual([])
    expect(paper(late(60, 65))).toEqual([])
    expect(paper(late(60, 65, 124))).toEqual([])
    expect(subjects(paper(late(60, 65, 125)))).toEqual([
      "ktrader: the paper bot hears Kalshi in time again",
    ])
    expect(paper(late(60, 65, 126))).toEqual([])
    expect(subjects(paper(late(130, 132)))).toEqual([
      "ktrader: the paper bot hears Kalshi late",
    ])
  })

  it("are no news when they were late for less than a minute in all, however long it went on and off", () => {
    const { paper } = owner()
    expect(paper(late(0, 20, 20, 60_000))).toEqual([])
    expect(subjects(paper(late(0, 21, 21, 61_000)))).toEqual([
      "ktrader: the paper bot hears Kalshi late",
    ])
  })

  it("are told for each bot, because one with real money has a thread of its own", () => {
    const { look } = owner()
    const one = (changes) => ({
      status: status(changes),
      before: null,
      startedTs: 0,
    })
    const fine = { lateMessages: { longestPauseMs: 3, spell: null } }
    expect(
      subjects(look({ bots: { real: one(fine), paper: one(late(0, 5)) } }))
    ).toEqual(["ktrader: the paper bot hears Kalshi late"])
  })

  it("are never called over by a bot that is silent or too old to say it", () => {
    const { paper } = owner()
    expect(paper(late(0, 5))).toHaveLength(1)
    // Its last status stands still while the hours pass.
    expect(paper(late(0, 5), {}, 3 * HOUR)).toEqual([])
    expect(paper({ heartbeatTs: NOW + 5 * HOUR }, {}, HOUR)).toEqual([])
  })

  it("are no news from a version that does not measure it", () => {
    const { paper } = owner()
    expect(paper()).toEqual([])
    expect(paper({ heartbeatTs: NOW + 2 * HOUR }, {}, 2 * HOUR)).toEqual([])
  })
})
