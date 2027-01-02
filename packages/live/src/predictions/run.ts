/** What `cli.ts` does once its stores are open. Gives what is wrong, one sentence each. */
import type { PredictionRow } from "@ktrader/core/records/prediction-row"
import type { DocumentStore, Viewer } from "@ktrader/db"

import { sealedNote } from "../jobs/seal"
import { checkPredictions, problemsOf } from "./check"
import { compareDelays } from "./delays"
import {
  blindBots,
  botAt,
  decisionsOf,
  openBots,
  resultsOf,
  rowsOf,
  signalsSince,
} from "./read"
import { scorePredictions } from "./score"

const DAY = 86_400_000
/** A contract that is traded was open at most this long before its day began. */
const LONGEST_MS = DAY

export interface PredictionsRequest {
  store: DocumentStore
  viewer: Viewer
  now: number
  /** What the file of `--blind` holds. */
  blind: unknown
  deletedRuns: readonly string[]
  command: string | undefined
  values: {
    from?: string
    until?: string
    moved?: string
    bot?: string[]
  }
  say: (line: object) => void
}

const momentOf = (name: string, text: string | undefined): number => {
  const ts = Date.parse(text ?? "")
  if (Number.isNaN(ts)) throw new Error(`Add --${name}, like 2030-01-01.`)
  return ts
}

export async function runPredictions({
  store,
  viewer,
  now,
  blind,
  deletedRuns,
  command,
  values,
  say,
}: PredictionsRequest): Promise<string[]> {
  // First of all, so that nothing is read without it.
  const hidden = blindBots(blind)
  const fromTs = momentOf("from", values.from)
  const toTs = momentOf("until", values.until)
  if (fromTs % DAY !== 0 || toTs % DAY !== 0 || toTs <= fromTs || toTs > now)
    throw new Error(
      "--from and --until are whole days in UTC that are over, and --until is the later one."
    )
  const bots = await openBots({ store, viewer }, hidden, values.bot)
  const at = bots.map((bot) => ({
    id: bot.id,
    bot: botAt({ store, viewer }, bot, deletedRuns),
  }))
  const problems: string[] = []
  if (command === "check") {
    let rows = 0
    for (const { id, bot } of at) {
      const span = { fromTs, toTs }
      const [read, decisions] = [
        await rowsOf(bot, span),
        await decisionsOf(bot, span),
      ]
      const check = checkPredictions(read, decisions)
      rows += check.rows
      // A bot of an older version, or one that stood still.
      if (check.rows === 0 && !read.isHeldBack && check.turns === 0) continue
      say({ bot: id, ...check, ...(read.isHeldBack && sealedNote()) })
      problems.push(...problemsOf(check).map((one) => `${id}: ${one}`))
    }
    if (rows === 0) problems.push("No bot wrote a row in these days.")
  } else if (command === "score") {
    const rows: PredictionRow[] = []
    for (const { bot } of at) {
      const span = { fromTs: fromTs - LONGEST_MS, toTs }
      for (const { row } of (await rowsOf(bot, span)).rows)
        // A contract belongs to the day it closed on.
        if (row.closeTs > fromTs && row.closeTs <= toTs) rows.push(row)
    }
    const scores = scorePredictions(rows, await resultsOf(store, rows, now))
    for (const score of scores) say({ ...score, ...sealedNote() })
    if (scores.length === 0) problems.push("There is nothing to score.")
  } else if (command === "delays") {
    const movedTs = momentOf("moved", values.moved)
    if (movedTs <= fromTs || movedTs >= toTs)
      throw new Error("--moved lies between --from and --until.")
    for (const { id, bot } of at) {
      const found = compareDelays(await signalsSince(bot, fromTs), {
        ...{ fromTs, movedTs, toTs },
      })
      if (found.before.orders + found.after.orders === 0) continue
      say({ bot: id, ...found })
      for (const [name, one] of [
        ["The middle order", found.middle],
        ["The slowest tenth", found.slowestTenth],
      ] as const)
        if (one?.verdict === "later")
          problems.push(
            `${id}: ${name} leaves ${Math.round(one.laterByMs)} ms later than before.`
          )
    }
  } else throw new Error("Say `check`, `score` or `delays`.")
  return problems
}
