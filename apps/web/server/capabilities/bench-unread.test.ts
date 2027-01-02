/**
 * What the bench says when it could not read all that it is made of: a damaged document, a
 * storage or a database that does not answer, a bot that fell silent. Not known is never zero,
 * and a bot with real money is never told as off because of it. Every number is made up.
 */
import { BENCH_STATES, type BenchSource } from "@ktrader/core/bench/states"
import { afterEach, describe, expect, it, vi } from "vitest"

import {
  barAt,
  benchWorld,
  ETHER,
  JUDGED,
  legOf,
  ON_NO_BOT,
  ON_PAPER,
  runOf,
  SOLANA,
  WITH_MONEY,
} from "../testing/bench"
import { NOW } from "../testing/tools"
import type { StrategyBench } from "./bench"

/** The made-up results here lie in the sealed weeks. */
vi.mock("@ktrader/live/jobs/seal-lifted", () => ({
  JANUARY_TEST_RESULT: "made up",
}))
afterEach(() => vi.restoreAllMocks())

const HOUR = 3_600_000
const { world, says, bench, asPerson, makeBot, makeBoth, ...make } =
  benchWorld()
const { fileOf, writeDown, judge, trade } = make

const damage = (name: string) => world.tools.store.write(name, "not json")
/** The storage does not answer for a document with this in its name. */
const silence = (part: string): void => {
  const { store } = world.tools
  const read = store.read.bind(store)
  vi.spyOn(store, "read").mockImplementation((name, ...more) =>
    name.includes(part)
      ? Promise.reject(new Error("The storage of the test is down."))
      : read(name, ...more)
  )
}
/** The states that are counted, and whether the trades are. An agent and the page are told the same. */
async function counted(): Promise<{
  read: StrategyBench
  states: string[]
  trades: boolean
}> {
  const read = await bench()
  expect(await asPerson()).toEqual(read)
  const { states, arrived, legs } = read.totals
  expect(legs === null).toBe(read.unread.length > 0)
  return {
    read,
    states: BENCH_STATES.filter((state) => states[state] !== null),
    trades: arrived.paper !== null && arrived.real !== null,
  }
}
const unread = (...sources: BenchSource[]): BenchSource[] => sources

describe("a bot with real money", () => {
  it("is neither on nor off while its commands cannot be read, and trades on while it says so", async () => {
    const { heron } = await makeBoth()
    const bot = { id: heron, side: "real" } as const
    await damage(fileOf(bot, "control.json"))
    await says(bot, runOf(WITH_MONEY, ETHER, 0.35))
    const { read, states } = await counted()
    expect(read.unread).toEqual(unread("real_bots"))
    expect(read.problems).toEqual([
      'The commands of the bot "Heron" could not be read, so it is not known what it trades.',
    ])
    // Any leg could be one that it has.
    expect(states).toEqual([])
    expect(legOf(read, WITH_MONEY, ETHER)).toMatchObject({
      state: "live",
      bots: [{ isOn: true, isRunning: true, stakePercent: 35, note: null }],
    })

    // Silent for long: what it said last is the newest there is.
    await says(bot, {
      ...runOf(WITH_MONEY, ETHER, 0.35),
      heartbeatTs: NOW - 30 * HOUR,
    })
    const leg = legOf(await bench(), WITH_MONEY, ETHER)
    expect(leg).toMatchObject({
      ...{ state: "idle", bots: [{ isOn: null, isRunning: false }] },
      also: [{ condition: "real_bot_is_not_known" }],
    })
    expect(leg.because.text).toBe(
      "Whether a bot trades it now is not known. Not every bot with real money could be read, so it may be live."
    )
  })

  it("leaves no leg on no bot for sure while nobody knows what it has", async () => {
    const { heron } = await makeBoth()
    await damage(fileOf({ id: heron, side: "real" }, "control.json"))
    const { legs } = await bench()
    // A bot that says of no run is named on no leg at all.
    expect(legs.some(({ version: id }) => id === WITH_MONEY.id)).toBe(true)
    for (const { state, because } of legs)
      if (state === "idle") {
        expect(because.text).not.toContain("on no bot")
        expect(because.text).toMatch(/is not known\..*it may be live/)
      }
    await writeDown(JUDGED, ETHER)
    await judge(barAt(1))
    expect(legOf(await bench(), JUDGED, ETHER)).toMatchObject({
      state: "ready",
      needs: [
        { text: "A bot with real money that is on", have: null },
        {},
        {},
        {},
      ],
    })
  })

  it("keeps the state that its last report gives, and says since when it is silent", async () => {
    const { heron } = await makeBoth()
    const bot = { id: heron, side: "real" } as const
    const silent = { heartbeatTs: NOW - 30 * HOUR }
    const since = "It has not reported since Dec 27, 8:22 AM New York time."
    await says(bot, { ...runOf(WITH_MONEY, ETHER, 0.04), ...silent })
    const resting = legOf(await bench(), WITH_MONEY, ETHER)
    expect(resting).toMatchObject({
      state: "resting",
      needs: [{ have: 4, want: 10 }],
      bots: [{ isOn: true, isRunning: false, stakePercent: 4, note: since }],
    })
    expect(resting.because.text).toContain(
      `Its stake was 4% of a whole one when it last reported, and began at 100%. ${since}`
    )
    await says(bot, { ...runOf(WITH_MONEY, ETHER, 0.4), ...silent })
    const live = legOf(await bench(), WITH_MONEY, ETHER)
    expect(live.state).toBe("live")
    expect(live.because.text).toContain(since)
  })

  it("says that no run is under way where it reports and has none", async () => {
    const { heron } = await makeBoth()
    await says({ id: heron, side: "real" }, {})
    const leg = legOf(await bench(), WITH_MONEY, ETHER)
    expect(leg).toMatchObject({
      ...{ state: "live", bots: [{ isOn: true, isRunning: false }] },
    })
    expect(leg.because.text).toContain("No run under way trades it.")
    expect(leg.bots[0]?.note).toBe("No run under way trades it.")
  })

  it("is told apart from one whose report does not come out of the storage", async () => {
    const { heron } = await makeBoth()
    const bot = { id: heron, side: "real" } as const
    await says(bot, runOf(WITH_MONEY, ETHER, 0.35))
    silence(fileOf(bot, "status.json"))
    const { read } = await counted()
    expect(read.unread).toEqual(unread("real_bots"))
    expect(read.problems).toEqual([
      'What the bot "Heron" reports could not be read, so it is not known whether it trades now and with what stake.',
    ])
    expect(legOf(read, WITH_MONEY, ETHER)).toMatchObject({
      state: "live",
      bots: [
        { stakePercent: null, note: "What it reports could not be read." },
      ],
    })
  })
})

it("counts nothing that rests on the bots while their list cannot be read", async () => {
  const { wren } = await makeBoth()
  await trade(ON_PAPER, SOLANA, { mode: "paper", bot: wren, days: 3 })
  const list = await nameOfList()
  // No answer, and then one that is damaged.
  silence(list)
  for (let n = 0; n < 2; n++) {
    const { read, states, trades } = await counted()
    expect(read.unread).toEqual(unread("real_bots", "paper_bots"))
    expect(read.problems).toEqual([
      "The list of bots could not be read, so only the two bots from before the list are shown by name here. What the other bots traded stands without their names. Load the page again in a minute.",
    ])
    // As it says: what this one traded is there, and its name is not.
    expect(legOf(read, ON_PAPER, SOLANA)).toMatchObject({
      ...{ bots: [], arrived: { paper: { trades: 3 }, real: null } },
    })
    expect({ states, trades }).toEqual({ states: [], trades: true })
    vi.restoreAllMocks()
    await damage(list)
  }
})
const nameOfList = async (): Promise<string> => {
  const { documents } = await world.tools.store.list("")
  const found = documents.find(({ name }) => name.endsWith("bots.json"))
  if (!found) throw new Error("The list of bots lies under another name now.")
  return found.name
}

it("does not take a paper bot for none while its commands cannot be read", async () => {
  const { wren } = await makeBoth()
  await damage(fileOf({ id: wren, side: "paper" }, "control.json"))
  const { read, states } = await counted()
  expect(read.unread).toEqual(unread("paper_bots"))
  expect(states).toEqual(["live", "resting", "ready", "candidate"])
  const idle = read.legs.find((leg) => leg.version === ON_NO_BOT.id)
  expect(idle).toMatchObject({
    state: "idle",
    needs: [{ text: "A paper bot that has it", have: null }],
  })
  expect(idle?.because.text).toContain("so one may have it.")
})

it("does not take a leg off the list of the judge while that cannot be read", async () => {
  await makeBot("Wren", JUDGED, ETHER, { money: "paper" })
  await writeDown(JUDGED, ETHER)
  await judge(barAt(1))
  expect(legOf(await bench(), JUDGED, ETHER).state).toBe("ready")
  await damage("watch/candidates.json")
  const { read, states } = await counted()
  expect(read.unread).toEqual(unread("judge"))
  expect(read.problems).not.toEqual([])
  expect(states).toEqual(["live", "resting"])
  const leg = legOf(read, JUDGED, ETHER)
  expect(leg).toMatchObject({
    state: "paper",
    needs: [{ text: "A place on the list of the judge", have: null, want: 1 }],
  })
  expect(leg.because.text).toContain("so it may be a candidate or ready.")
})

it("does not count a trade or a version as missing while the database is down", async () => {
  const { wren } = await makeBoth()
  await trade(ON_PAPER, SOLANA, { mode: "paper", bot: wren, days: 3 })
  expect((await counted()).trades).toBe(true)
  world.tools.openDb = () => Promise.reject(new Error("The database is down."))
  const bot = world.tools.bot
  world.tools.bot = async (side) => ({
    ...(await bot(side)),
    openDb: world.tools.openDb,
  })
  const { read, states, trades } = await counted()
  expect(read.unread).toEqual(unread("versions", "trades"))
  expect({ states, trades }).toEqual({
    states: ["live", "resting", "ready", "candidate", "paper"],
    trades: false,
  })
  expect(read.problems).toContainEqual(
    expect.stringMatching(/^The strategies of the Lab could not be read/)
  )
  const idle = read.legs.find((leg) => leg.version === ON_NO_BOT.id)
  expect(idle?.because.text).toContain("Which versions were given up could not")
})

it("does not count a trade as missing while what its market paid cannot be read", async () => {
  await makeBoth()
  expect((await counted()).trades).toBe(true)
  silence("journal-payouts.json")
  const { read, states, trades } = await counted()
  expect(read.unread).toEqual(unread("trades"))
  expect(read.problems).toEqual([
    expect.stringMatching(/^What some contracts paid could not be read/),
  ])
  expect({ states, trades }).toEqual({
    states: ["live", "resting", "ready", "candidate", "paper"],
    trades: false,
  })
})
