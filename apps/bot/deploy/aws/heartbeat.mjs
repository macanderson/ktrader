/**
 * Says whether the bots show a sign of life, and what the owner has to hear about.
 * `ktrader-bot heartbeat` runs this once a minute in a container of its own, next to the
 * bots', and tells AWS only when both are alive.
 *
 * It asks the store where the bots leave their status, as the Bot page does. So it also
 * notices a bot whose process runs but that hangs or can no longer save.
 *
 * With `messages` it also reads what the server knows from its input and writes the new
 * messages as one line of JSON: see `messages.mjs`. The server sends them. This has no
 * access to AWS. The same line says how fast the bots are, for the server's health file.
 *
 * Ends with 0 when both bots are alive, and with 1 when one is silent or nobody can tell.
 */
import process from "node:process"
import { text } from "node:stream/consumers"

import { isBotSilent } from "@ktrader/core/bot"
import {
  getViewer,
  openDocuments,
  readBotControl,
  readBotRelease,
  readBotStatus,
  readSignals,
} from "@ktrader/db"

import { legsOf } from "@ktrader/core/plan-legs"
import { coinOf } from "@ktrader/kalshi/coins"
import { DEFAULT_SERIES } from "@ktrader/kalshi/plan-series"
import { PAST_SERIES } from "@ktrader/live/bars"
import { createNightlyReader } from "@ktrader/live/nightly-numbers"
import { readLearning } from "@ktrader/live/trust"

import { learnedNews, seriesLearned, seriesOnNight } from "../../src/inputs"
import { newsFor, readMemory, SIDES } from "./messages.mjs"

import { reasonOf } from "../../src/log"
import { nightNews } from "../../src/nights"
import { keyOf, learnedSoFar, standInFromOf } from "../../src/self-learning"

/**
 * @typedef {import("@ktrader/db").DocumentStore} DocumentStore
 * @typedef {import("@ktrader/core/bot").BotSide} BotSide
 * @typedef {import("@ktrader/core/bot").BotStatus} BotStatus
 */

const NAMES = { real: "The bot with real money", paper: "The paper bot" }
/** As many of the newest lines of the signal log as are searched for the end of a run. */
const LINES = 200

/** @param {DocumentStore} store @returns {Promise<Record<BotSide, BotStatus | null>>} */
async function readStatuses(store) {
  const viewer = await getViewer()
  const [real, paper] = await Promise.all(
    SIDES.map((side) => readBotStatus(store, { ...viewer, side }))
  )
  return { real: real ?? null, paper: paper ?? null }
}

/**
 * Both bots run in one process, but each looks and saves for itself, so each can hang alone.
 * One that has left no status is only missed when it is the paper bot: a version from
 * before there was a bot with real money writes none for that one.
 *
 * @param {Record<BotSide, BotStatus | null>} statuses
 * @param {number} now
 * @returns {{ isAlive: boolean, says: string }}
 */
export function signOfLife(statuses, now) {
  const answers = SIDES.flatMap((side) => {
    const status = statuses[side]
    const name = NAMES[side]
    if (!status)
      return side === "real"
        ? []
        : [{ isAlive: false, says: `${name} has left no status.` }]
    const seconds = Math.round((now - status.heartbeatTs) / 1_000)
    return [
      {
        isAlive: !isBotSilent(status.heartbeatTs, now),
        says: `${name} showed its last sign of life ${seconds} seconds ago.`,
      },
    ]
  })
  return {
    isAlive: answers.every(({ isAlive }) => isAlive),
    says: answers.map(({ says }) => says).join(" "),
  }
}

/** How a run ended, from the newest lines of the signal log. @param {DocumentStore} store @param {BotSide} side @param {BotStatus} status @param {string} runId */
async function endOf(store, side, status, runId) {
  const bot = { ...(await getViewer()), side }
  const { seq } = status.signals
  const lines = await readSignals(store, bot, Math.max(1, seq - LINES + 1), seq)
  for (const { line } of lines.toReversed())
    if (line.kind === "stop" && line.runId === runId)
      return { reason: line.reason, note: line.note }
  return null
}

/** The job of the web app that each side of the learning comes from. */
const JOB_OF = { usual: "minute", nightly: "minute", nights: "nights" }
/** A reading of the nightly numbers for bots that do not go by them. */
const NO_NIGHTS = {
  numbers: { nights: {}, learned: {} },
  through: {},
  standInFrom: { nightly: {}, nights: {} },
}

/**
 * What is wrong with the learning that the bots trade by, and with the nightly numbers
 * where a strategy goes by them, in the bot's own words. And what the bot's server learned
 * last because the web app does not. Null while no run is on, and when it cannot be read:
 * then nobody can tell.
 *
 * @param {DocumentStore} store
 * @param {Record<BotSide, BotStatus | null>} statuses
 * @param {readonly string[]} told What the owner was told that the server learns, by `keyOf`. It is looked up also when no bot trades it any more.
 * @param {number} now
 * @returns {Promise<import("./messages.mjs").Learning | null>}
 */
async function learningOf(store, statuses, told, now) {
  const viewer = await getViewer()
  try {
    const plans = await Promise.all(
      SIDES.map(async (side) => {
        const status = statuses[side]
        if (!status?.runId || status.stopReason !== null) return null
        return (await readBotControl(store, { ...viewer, side })).control.plan
      })
    )
    const legs = plans.flatMap((plan) =>
      plan ? legsOf(plan, DEFAULT_SERIES) : []
    )
    const usual = seriesLearned(legs)
    const nightly = seriesLearned(legs, "nightly")
    const nightAlone = seriesOnNight(legs)
    const goesByNights = nightly.length + nightAlone.length > 0
    if (usual.length === 0 && !goesByNights) return null
    const toldUsual = PAST_SERIES.filter((one) =>
      told.includes(keyOf("usual", one))
    )
    const [learning, reading] = await Promise.all([
      readLearning(store, [...new Set([...usual, ...toldUsual])]),
      goesByNights || told.length > toldUsual.length
        ? createNightlyReader(store)()
        : NO_NIGHTS,
    ])
    const problems = [
      usual.length > 0 && learnedNews()(learning, usual, now),
      goesByNights && nightNews(reading, nightly, now, nightAlone),
    ].filter(Boolean)
    const traded = learnedSoFar(learning, reading, legs)
    const standInFrom = standInFromOf(learning, reading)
    return {
      problem: problems.length === 0 ? null : problems.join(" "),
      standIn: Object.entries(standInFrom).flatMap(([side, from]) =>
        Object.entries(from).flatMap(([name, ts]) => {
          const key = keyOf(side, name)
          const isTraded = name in traded[side]
          if (!isTraded && !told.includes(key)) return []
          const job = JOB_OF[side]
          const coin = side === "nights" ? coinOf(name)?.name : null
          return [{ key, job, name: coin ?? name, ts, isTraded }]
        })
      ),
    }
  } catch (error) {
    process.stderr.write(`The learning could not be read: ${reasonOf(error)}\n`)
    return null
  }
}

/**
 * @param {DocumentStore} store
 * @param {Record<BotSide, BotStatus | null>} statuses
 * @param {string} input `{ memory, server, health }` as JSON. `memory` is what this answered the last time, as text.
 * @param {number} now
 */
export async function news(store, statuses, input, now) {
  const { memory: saved, server, health } = JSON.parse(input)
  const memory = readMemory(saved)
  const viewer = await getViewer()
  /** @type {import("./messages.mjs").Facts["bots"]} */
  const bots = {}
  for (const side of SIDES) {
    const status = statuses[side]
    if (!status) continue
    const last = memory.bots[side]
    // Only when another run is on than at the last look. That is rare.
    const isNext =
      last !== undefined &&
      last.runId !== null &&
      last.runId !== status.runId &&
      status.stopReason === null
    const { control, problem } = isNext
      ? await readBotControl(store, { ...viewer, side })
      : { control: null, problem: null }
    bots[side] = {
      status,
      before:
        isNext && last.endedRun === null
          ? await endOf(store, side, status, last.runId)
          : null,
      startedTs: problem === null ? (control?.armedTs ?? null) : null,
    }
  }
  const release = await readBotRelease(store, viewer)
  const told = memory.standsIn.map(({ key }) => key)
  const learning = await learningOf(store, statuses, told, now)
  return newsFor(memory, { now, bots, server, release, health, learning })
}

/**
 * How late the numbers of each bot's turns were, for the server's health file. Null for
 * a bot that has not measured anything.
 *
 * @param {Awaited<ReturnType<typeof readStatuses>>} statuses
 */
export const speedOf = ({ real, paper }) => ({
  real: real?.speed ?? null,
  paper: paper?.speed ?? null,
})

/**
 * How far Kalshi's clock is ahead of the server's, in milliseconds, for the server's
 * health file. Null while they agree. Both bots run in one process, so either can say it.
 *
 * @param {Awaited<ReturnType<typeof readStatuses>>} statuses
 */
export const clockGapOf = ({ real, paper }) =>
  real?.clockGapMs ?? paper?.clockGapMs ?? null

/** @param {string[]} args */
async function run([command]) {
  const store = openDocuments(process.env)
  if (store.kind === "memory")
    throw new Error("BLOB_READ_WRITE_TOKEN is not set.")
  const now = Date.now()
  const statuses = await readStatuses(store)
  const { isAlive, says } = signOfLife(statuses, now)
  process.stderr.write(`${says}\n`)
  process.exitCode = isAlive ? 0 : 1
  if (command !== "messages") return
  // What goes wrong here says nothing about the bots, so it does not count as silence.
  try {
    const answer = await news(store, statuses, await text(process.stdin), now)
    const speed = speedOf(statuses)
    const clockGapMs = clockGapOf(statuses)
    process.stdout.write(
      `${JSON.stringify({ ...answer, speed, clockGapMs })}\n`
    )
  } catch (error) {
    process.stderr.write(`No messages this time: ${reasonOf(error)}\n`)
  }
}

if (process.argv[1] === import.meta.filename)
  await run(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`The status could not be read: ${reasonOf(error)}\n`)
    process.exitCode = 1
  })
