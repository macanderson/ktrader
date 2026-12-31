/**
 * What the owner is told when a bot itself writes the status. Everything else about the
 * messages is tested with statuses made by hand, in `messages.test.mjs`. This keeps the
 * two together: a status that changes its words or its states fails here.
 */
import { DOLLAR } from "@ktrader/core"
import { LADDER_ABOVE_98 } from "@ktrader/core/rules/ladder-above-98"
import { getViewer, stopBot } from "@ktrader/db"
import { saveRun } from "@ktrader/live/jobs/runs"
import { leaveNightlyTrust, leaveNights } from "@ktrader/live/testing/nights"
import { describe, expect, it } from "vitest"

import {
  bench,
  LIMITS,
  market,
  NO_TRADE_KEY,
  OWNER,
  ruleWith,
} from "../../src/testing/bench"
import { leaveLearning } from "../../src/testing/learning"
import { venueOpener } from "../../src/venues"
import { news } from "./heartbeat.mjs"

const TICKER = "TEST-1"
const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE

/** A paper bot of the bot's own code, and a server that looks at it as the real one does. */
async function owner(options = {}) {
  // Both have to read the same bot.
  expect((await getViewer()).userId).toBe(OWNER.userId)
  const desk = bench()
  await leaveLearning(desk.store, desk.now)
  desk.trader("a", options)
  desk.list(market())
  desk.quote(TICKER, 48, 50)
  let memory = ""
  /** The subjects and texts of what is new. */
  const look = async () => {
    const answer = await news(
      desk.store,
      { real: null, paper: await desk.status() },
      JSON.stringify({ memory, server: null }),
      desk.now
    )
    memory = JSON.stringify(answer.memory)
    return answer.messages
  }
  /** Looks once a minute. Answers with every subject. */
  const watch = async (minutes) => {
    const subjects = []
    for (let minute = 0; minute < minutes; minute++) {
      await desk.run(MINUTE)
      subjects.push(...(await look()).map(({ subject }) => subject))
    }
    return subjects
  }
  await desk.arm(ruleWith(), { armedUntil: null })
  await desk.run(40_000)
  expect(await desk.status()).toMatchObject({ state: "running" })
  expect(await look()).toEqual([])
  return { desk, look, watch }
}

/** Opens a place to trade as the bot's own program does, for a test that breaks one. */
const opener = () =>
  venueOpener({
    switches: { allowDemo: false },
    holder: "a",
    demoKey: null,
    tradeKey: NO_TRADE_KEY,
  })

describe("the messages about a status that the bot wrote", () => {
  it("tell the way back after an end that the bot could not foresee", async () => {
    const line = { isDown: false }
    const venues = []
    const open = opener()
    const { desk, watch } = await owner({
      open(...args) {
        if (line.isDown) throw new Error("The exchange does not answer.")
        const venue = open(...args)
        venues.push(venue)
        return venue
      },
    })
    // The exchange shows nothing of what the bot holds, and then nothing at all.
    venues[0].gateway.positions = () => Promise.resolve([])
    line.isDown = true
    expect(await watch(3)).toEqual(["ktrader: the paper bot has ended its run"])
    expect(await desk.status()).toMatchObject({
      state: "starting",
      stopReason: "position_mismatch",
    })
    expect(await watch(12)).toEqual([
      "ktrader: the paper bot has not come back yet",
    ])
    line.isDown = false
    expect(await watch(6)).toEqual(["ktrader: the paper bot trades again"])
    expect(await watch(3)).toEqual([])
  })

  it("tell once that ends repeat, however often the bot tries", async () => {
    const venues = []
    const open = opener()
    const fault = { isOn: false }
    const { watch } = await owner({
      open(...args) {
        const venue = open(...args)
        const resume = venue.gateway.resume.bind(venue.gateway)
        venue.gateway.resume = async () => {
          await resume()
          if (fault.isOn) throw new Error("Kalshi stopped the order group.")
        }
        venues.push(venue)
        return venue
      },
    })
    venues[0].gateway.positions = () => Promise.resolve([])
    fault.isOn = true
    const subjects = await watch(60)
    expect(
      subjects.filter((one) => one.endsWith("keeps ending its runs"))
    ).toHaveLength(1)
    expect(subjects.length).toBeLessThan(4)
    // Once the fault is gone, a run that lasts an hour is worth a word.
    fault.isOn = false
    expect(await watch(75)).toEqual(["ktrader: the paper bot trades again"])
  })

  it("tell an end over a loss", async () => {
    const { desk, look } = await owner()
    // The contract is lost, and the owner's limit is less than what it cost.
    await desk.control({ limits: { ...LIMITS, maxDrawdown: DOLLAR / 10 } })
    desk.list({ ...market(), status: "determined", result: "no" })
    await desk.run(10_000)
    const [message, ...rest] = await look()
    expect(rest).toEqual([])
    expect(message?.subject).toBe("ktrader: the paper bot has ended its run")
    expect(message?.text).toContain((await desk.status())?.note)
    expect(await look()).toEqual([])
  })

  it("tell the pause of a day", async () => {
    const { desk, look } = await owner()
    await desk.control({ limits: { ...LIMITS, maxDailyLoss: DOLLAR / 10 } })
    desk.list({ ...market(), status: "determined", result: "no" })
    await desk.run(10_000)
    expect((await look()).map(({ subject }) => subject)).toEqual([
      "ktrader: the paper bot has paused for the day",
    ])
  })

  it("tell the end of the permission", async () => {
    const { desk, watch } = await owner()
    await desk.control({ armedUntil: desk.now + 90_000 })
    expect(await watch(4)).toEqual([
      "ktrader: the paper bot may trade for less than a day",
      "ktrader: the paper bot may no longer trade",
    ])
  })

  it("tell that the learning has stopped, and that it goes on", async () => {
    const { desk, look } = await owner()
    await leaveLearning(desk.store, desk.now - 37 * 60 * MINUTE)
    const [old, ...rest] = await look()
    expect(rest).toEqual([])
    expect(old?.text).toContain("Nothing new was learned about KXBTC15M since")
    expect(await desk.status()).toMatchObject({ state: "running" })
    await leaveLearning(desk.store, desk.now)
    expect((await look()).map(({ subject }) => subject)).toEqual([
      "ktrader: the learning is up to date again",
    ])
    // A bot that is off trades by nothing.
    await stopBot(desk.store, OWNER, desk.now)
    await desk.run(10_000)
    await leaveLearning(desk.store, 0)
    expect(await look()).toEqual([])
  })

  it("tell when a strategy lacks the nightly numbers that it goes by, and when they are there", async () => {
    const { desk, look } = await owner()
    const midnight = Math.floor(desk.now / DAY) * DAY
    // An old night is no news to a bot whose strategies go by the usual numbers.
    await leaveNights(desk.store, "BTC", [midnight - 5 * DAY])
    await leaveNightlyTrust(desk.store, "KXBTC15M", desk.now)
    expect(await look()).toEqual([])

    const entry = { kind: "edge", minEdge: 5, odds: "blended" }
    await desk.arm(ruleWith({ entry: { ...entry, numbers: "nightly" } }), {
      armedUntil: null,
    })
    await desk.run(10_000)
    const [old, ...rest] = await look()
    expect(rest).toEqual([])
    expect(old?.subject).toBe(
      "ktrader: what the bots have learned is old or gone"
    )
    expect(old?.text).toContain(
      "The nightly numbers for Bitcoin are 5 nights old"
    )
    expect(await look()).toEqual([])
    await leaveNights(desk.store, "BTC", [midnight])
    expect((await look()).map(({ subject }) => subject)).toEqual([
      "ktrader: the learning is up to date again",
    ])
    // The usual learning is nothing that this strategy goes by.
    await leaveLearning(desk.store, desk.now - 3 * DAY)
    expect(await look()).toEqual([])
  })

  /** An hour some hours ago, by a bot's desk. */
  const before = (desk, hours) => desk.now - hours * 60 * MINUTE
  const subjectsOf = (messages) => messages.map(({ subject }) => subject)
  const TOLD = "ktrader: the bot's server learns in place of the web app"
  const BACK = "ktrader: the web app learns again"
  const nightly = () => {
    const entry = { kind: "edge", minEdge: 5, odds: "blended" }
    return ruleWith({ entry: { ...entry, numbers: "nightly" } })
  }

  it("tell that the bot's server learns when the minute job runs and learns nothing, and that the job learns again", async () => {
    const { desk, look } = await owner()
    const byServer = (hours) =>
      leaveLearning(
        desk.store,
        desk.now,
        undefined,
        "KXBTC15M",
        before(desk, hours)
      )
    // Kalshi refuses the web app's address. The job runs every minute all the same.
    await saveRun(desk.store, "minute", {
      ts: desk.now,
      failed: "No odds were written down for this minute.",
    })
    await byServer(36)
    expect(await look()).toEqual([])
    await byServer(37)
    const [message, ...rest] = await look()
    expect(rest).toEqual([])
    expect(message?.subject).toBe(TOLD)
    expect(message?.text).toMatch(
      /^The web app's minute job has learned nothing about KXBTC15M since 20\S+ \S+ UTC\.\n/
    )
    // A run that ends well has learned nothing when there was nothing left to learn.
    await saveRun(desk.store, "minute", { ts: desk.now, failed: null })
    expect(await look()).toEqual([])
    await leaveLearning(desk.store, desk.now)
    expect(subjectsOf(await look())).toEqual([BACK])
  })

  it("tell that the bot's server makes the nights when the nights job finds nothing to do", async () => {
    const { desk, look } = await owner()
    const midnight = Math.floor(desk.now / DAY) * DAY
    await leaveNights(desk.store, "BTC", [midnight - 3 * DAY])
    await leaveNights(desk.store, "BTC", [midnight], true)
    await leaveNightlyTrust(desk.store, "KXBTC15M", desk.now)
    // No strategy goes by the nightly numbers.
    expect(await look()).toEqual([])
    await desk.arm(nightly(), { armedUntil: null })
    await desk.run(10_000)
    await saveRun(desk.store, "nights", { ts: desk.now, failed: null })
    const [message, ...rest] = await look()
    expect(rest).toEqual([])
    expect(message?.subject).toBe(TOLD)
    expect(message?.text).toMatch(
      /^The web app's nights job has made no nightly numbers for Bitcoin since those of 20\S+ 00:00 UTC\.\n/
    )
    // The minute job goes on with the odds of that night by itself.
    await leaveNightlyTrust(desk.store, "KXBTC15M", desk.now)
    expect(await look()).toEqual([])

    // The owner takes a strategy by the usual odds. Nobody has looked at the nights job.
    await desk.arm(ruleWith(), { armedUntil: null })
    await desk.run(10_000)
    expect(await look()).toEqual([])
    // Somebody has, and the job makes the next night.
    await leaveNights(desk.store, "BTC", [midnight + DAY])
    expect(await look()).toMatchObject([
      {
        subject: BACK,
        text: expect.stringMatching(/^The web app's nights job does its work/),
      },
    ])
  })

  it("tell only of the nights where a ladder rule trades, which goes by nothing else", async () => {
    const { desk, look } = await owner()
    const midnight = Math.floor(desk.now / DAY) * DAY
    await desk.arm(LADDER_ABOVE_98, { armedUntil: null })
    await desk.run(10_000)
    expect(await desk.status()).toMatchObject({ stopReason: null })
    // Nobody learns how far to trust any odds. This rule goes by its own alone.
    await leaveLearning(desk.store, 0)
    await leaveNights(desk.store, "BTC", [midnight - 5 * DAY])
    expect(await look()).toMatchObject([
      {
        subject: "ktrader: what the bots have learned is old or gone",
        text: expect.stringMatching(
          /^The nightly numbers for Bitcoin are 5 nights old[^\n]+\n\nAnother message/
        ),
      },
    ])
    await leaveNights(desk.store, "BTC", [midnight])
    expect(subjectsOf(await look())).toEqual([
      "ktrader: the learning is up to date again",
    ])
    // This night is the work of the bot's server, and the web app has made none for three days.
    await leaveNights(desk.store, "BTC", [midnight - 3 * DAY])
    await leaveNights(desk.store, "BTC", [midnight], true)
    expect(await look()).toMatchObject([
      {
        subject: TOLD,
        text: expect.stringMatching(
          /^The web app's nights job has made no nightly numbers for Bitcoin since those of 20\S+ 00:00 UTC\.\n/
        ),
      },
    ])
  })

  it("tell when a ladder strategy lacks the night, which is all that it goes by", async () => {
    const { desk, look } = await owner()
    const midnight = Math.floor(desk.now / DAY) * DAY
    await desk.arm(LADDER_ABOVE_98, { armedUntil: null })
    await desk.run(10_000)
    expect(await desk.status()).toMatchObject({ stopReason: null })
    const gone = "ktrader: what the bots have learned is old or gone"
    const [none, ...rest] = await look()
    expect(rest).toEqual([])
    expect(none?.subject).toBe(gone)
    expect(none?.text).toContain("no nightly numbers for Bitcoin")
    expect(await look()).toEqual([])
    await leaveNights(desk.store, "BTC", [midnight])
    // Neither the usual learning nor that of the nights is anything that it goes by.
    await leaveLearning(desk.store, desk.now - 3 * DAY)
    expect((await look()).map(({ subject }) => subject)).toEqual([
      "ktrader: the learning is up to date again",
    ])
    expect(await look()).toEqual([])
  })

  it("tell a ladder strategy's owner that the night is old", async () => {
    const { desk, look } = await owner()
    const midnight = Math.floor(desk.now / DAY) * DAY
    await leaveNights(desk.store, "BTC", [midnight - 5 * DAY])
    await desk.arm(LADDER_ABOVE_98, { armedUntil: null })
    await desk.run(10_000)
    const [old, ...rest] = await look()
    expect(rest).toEqual([])
    expect(old?.text).toContain(
      "The nightly numbers for Bitcoin are 5 nights old"
    )
  })

  it("say nothing about the owner's own stop", async () => {
    const { desk, watch } = await owner()
    await stopBot(desk.store, OWNER, desk.now)
    expect(await watch(3)).toEqual([])
    expect(await desk.status()).toMatchObject({ state: "off" })
  })
})
