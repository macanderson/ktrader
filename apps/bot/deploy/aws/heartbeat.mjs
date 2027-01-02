/**
 * Says whether the bots show a sign of life, and what the owner has to hear about.
 * `ktrader-bot heartbeat` runs this once a minute in a container of its own, next to the
 * bots', and tells AWS only when all that it watches are alive (`watchedBots`).
 *
 * It asks the store where the bots leave their status, as the Bot page does. So it also
 * notices a bot whose process runs but that hangs or can no longer save.
 *
 * With `messages` it also reads what the server knows from its input and writes the new
 * messages as one line of JSON: see `messages.mjs`. The server sends them. This has no
 * access to AWS. The same line says how fast the bots are, for the server's health file.
 *
 * Ends with 0 when they are alive, and with 1 when one is silent or nobody can tell.
 */
import process from "node:process"
import { text } from "node:stream/consumers"

import { isBotSilent } from "@ktrader/core/bot"
import { inUse, OLD_BOTS, withRealMoney } from "@ktrader/core/bots/list"
import {
  getViewer,
  ownerOfBot,
  readBotList,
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
import { NAMES, newsFor, readMemory } from "./messages.mjs"

import { openLastingDocuments } from "../../src/lasting-documents"
import { reasonOf } from "../../src/log"
import { nightNews } from "../../src/nights"
import {
  keyOf,
  learnedSoFar,
  namesLearned,
  standInFromOf,
} from "../../src/self-learning"

/**
 * @typedef {import("@ktrader/db").DocumentStore} DocumentStore
 * @typedef {import("@ktrader/core/bots/list").ListedBot} ListedBot
 * @typedef {import("@ktrader/core/bot").BotStatus} BotStatus
 * @typedef {Record<string, BotStatus | null>} Statuses What each watched bot says of itself, by its id.
 */

/** @param {ListedBot} bot */
const nameOf = ({ id, name }) => NAMES[id] ?? `The bot "${name}"`
/** As many of the newest lines of the signal log as are searched for the end of a run. */
const LINES = 200

/**
 * The bots that the owner hears of: the two that are always there, and every other one
 * with real money. The many paper bots of the list show on their pages how they are. Only
 * what comes late to their threads is told (`paperThreads`).
 *
 * @param {DocumentStore} store
 * @returns {Promise<ListedBot[]>}
 */
export async function watchedBots(store) {
  const list = await readBotList(store, await getViewer())
  // A list that is damaged must not hide the bots that everybody knows.
  const bots = list?.bots ?? OLD_BOTS
  return [
    ...withRealMoney(bots),
    ...bots.filter(({ id, archivedTs }) => id === "paper" && !archivedTs),
  ]
}

/** @param {DocumentStore} store @param {readonly ListedBot[]} bots @returns {Promise<Statuses>} */
async function readStatuses(store, bots) {
  const viewer = await getViewer()
  return Object.fromEntries(
    await Promise.all(
      bots.map(async (bot) => [
        bot.id,
        (await readBotStatus(store, ownerOfBot(viewer, bot))) ?? null,
      ])
    )
  )
}

/**
 * All bots run in one process, but each looks and saves for itself, so each can hang alone.
 * One that has left no status is only missed when it is the paper bot: a version that does
 * not know a bot writes none for it.
 *
 * @param {Statuses} statuses
 * @param {number} now
 * @param {readonly ListedBot[]} bots
 * @returns {{ isAlive: boolean, says: string }}
 */
export function signOfLife(statuses, now, bots = OLD_BOTS) {
  const answers = bots.flatMap((bot) => {
    const status = statuses[bot.id]
    const name = nameOf(bot)
    if (!status)
      return bot.id !== "paper"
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

/**
 * The threads of paper bots beside the one of the bot `paper`, which speaks for its own. One
 * that cannot keep up hears Kalshi late for all of its bots, and the other threads do not
 * notice. Null when a status cannot be read: then nobody can tell. A bot from before it
 * named its thread is in none.
 *
 * @param {DocumentStore} store
 * @param {Statuses} statuses
 * @returns {Promise<import("./messages.mjs").Facts["threads"]>}
 */
async function paperThreads(store, statuses) {
  try {
    const list = await readBotList(store, await getViewer())
    const bots = inUse(list?.bots ?? OLD_BOTS).filter(
      ({ id, side }) => side === "paper" && id !== "paper"
    )
    const own = statuses.paper?.lateMessages?.thread
    const read = await readStatuses(store, bots)
    /** @type {Record<string, import("./messages.mjs").ThreadFacts>} */
    const threads = {}
    for (const { id, name } of bots) {
      const status = read[id]
      const thread = status?.lateMessages?.thread
      if (!status || thread === undefined || thread === own) continue
      const said = threads[thread]
      // One that was left by an earlier process may name a thread that the bot is not in any more.
      const isNewer = !said || status.heartbeatTs > said.status.heartbeatTs
      threads[thread] = {
        status: isNewer ? status : said.status,
        bots: [...(said?.bots ?? []), name],
      }
    }
    return threads
  } catch (error) {
    process.stderr.write(
      `The threads of the paper bots could not be read: ${reasonOf(error)}\n`
    )
    return null
  }
}

/** How a run ended, from the newest lines of the signal log. @param {DocumentStore} store @param {ListedBot} bot @param {BotStatus} status @param {string} runId */
async function endOf(store, bot, status, runId) {
  const owner = ownerOfBot(await getViewer(), bot)
  const { seq } = status.signals
  const from = Math.max(1, seq - LINES + 1)
  const lines = await readSignals(store, owner, from, seq)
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
 * @param {Statuses} statuses
 * @param {readonly ListedBot[]} bots
 * @param {readonly string[]} told What the owner was told that the server learns, by `keyOf`. It is looked up also when no bot trades it any more.
 * @param {number} now
 * @returns {Promise<import("./messages.mjs").Learning | null>}
 */
async function learningOf(store, statuses, bots, told, now) {
  const viewer = await getViewer()
  try {
    const plans = await Promise.all(
      bots.map(async (bot) => {
        const status = statuses[bot.id]
        if (!status?.runId || status.stopReason !== null) return null
        const owner = ownerOfBot(viewer, bot)
        return (await readBotControl(store, owner)).control.plan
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
    const traded = learnedSoFar(learning, reading, [namesLearned(legs)])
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
 * @param {Statuses} statuses
 * @param {string} input `{ memory, server, health }` as JSON. `memory` is what this answered the last time, as text.
 * @param {number} now
 * @param {readonly ListedBot[]} listed
 */
export async function news(store, statuses, input, now, listed = OLD_BOTS) {
  const { memory: saved, server, health } = JSON.parse(input)
  const memory = readMemory(saved)
  const viewer = await getViewer()
  /** @type {import("./messages.mjs").Facts["bots"]} */
  const bots = {}
  for (const bot of listed) {
    const { id } = bot
    const status = statuses[id]
    if (!status) continue
    const last = memory.bots[id]
    // Only when another run is on than at the last look. That is rare.
    const isNext =
      last !== undefined &&
      last.runId !== null &&
      last.runId !== status.runId &&
      status.stopReason === null
    const { control, problem } = isNext
      ? await readBotControl(store, ownerOfBot(viewer, bot))
      : { control: null, problem: null }
    bots[id] = {
      name: nameOf(bot),
      status,
      before:
        isNext && last.endedRun === null
          ? await endOf(store, bot, status, last.runId)
          : null,
      startedTs: problem === null ? (control?.armedTs ?? null) : null,
    }
  }
  const release = await readBotRelease(store, viewer)
  const told = memory.standsIn.map(({ key }) => key)
  const learning = await learningOf(store, statuses, listed, told, now)
  const threads = await paperThreads(store, statuses)
  const facts = { now, bots, threads, server, release, health, learning }
  return newsFor(memory, facts)
}

/**
 * How late the numbers of each bot's turns were, for the server's health file: the two
 * that are always there. Null for a bot that has not measured anything.
 *
 * @param {Awaited<ReturnType<typeof readStatuses>>} statuses
 */
export const speedOf = ({ real, paper }) => ({
  real: real?.speed ?? null,
  paper: paper?.speed ?? null,
})

/**
 * How far Kalshi's clock is ahead of the server's, in milliseconds, for the server's
 * health file. Null while they agree. All bots run in one process, so either can say it.
 *
 * @param {Awaited<ReturnType<typeof readStatuses>>} statuses
 */
export const clockGapOf = ({ real, paper }) =>
  real?.clockGapMs ?? paper?.clockGapMs ?? null

/** @param {string[]} args */
async function run([command]) {
  const store = openLastingDocuments(process.env)
  const now = Date.now()
  const bots = await watchedBots(store)
  const statuses = await readStatuses(store, bots)
  const { isAlive, says } = signOfLife(statuses, now, bots)
  process.stderr.write(`${says}\n`)
  process.exitCode = isAlive ? 0 : 1
  if (command !== "messages") return
  // What goes wrong here says nothing about the bots, so it does not count as silence.
  try {
    const input = await text(process.stdin)
    const answer = await news(store, statuses, input, now, bots)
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
