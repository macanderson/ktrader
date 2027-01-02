/**
 * What a bot caught of one day: what `bot_capture` answers with. Joins the runs, fills and
 * signals of the bot with the replay of the saved day (`@ktrader/live/capture/day`). Only
 * reads, and keeps nothing.
 */
import { STRATEGY_VERSIONS } from "@ktrader/core/strategy/catalog"
import { lookOfNote } from "@ktrader/core/capture/looks"
import { can, readStudyTurns, readTurns, turnsKeptSince } from "@ktrader/db"
import { newestCaptureDay, readCaptureDay } from "@ktrader/live/capture/day"
import type { CaptureDay, CaptureRequest } from "@ktrader/live/capture/day"
import { readHistoryState } from "@ktrader/live/jobs/history"

import { logError } from "@/server/log"

import { strategyName } from "../../bot/words"
import { withDatabase } from "../bots/runs"
import { readRunsIn } from "./runs-in"
import type { RunIn } from "./runs-in"
import type { Answer, BotTools } from "./service"
import { no, NOT_ALLOWED, yes } from "./service"

const HOUR = 3_600_000
const DAY = 24 * HOUR
/** An order goes out this long before its market closes at most. */
const BEFORE = 2 * HOUR

/**
 * What the strategies without turns made of each market in each minute, by run. They are in the
 * bot's notes for studies, hundreds of files a day, so nobody reads them when no run has one.
 */
async function looksOf(
  { store, viewer }: BotTools,
  runs: readonly RunIn[],
  span: { fromTs: number; toTs: number }
): Promise<(runId: string) => CaptureRequest["runs"][number]["looks"]> {
  const rules = new Map(
    runs.flatMap(({ run, legs }) =>
      legs.flatMap(({ id, version: { rule } }) =>
        rule.every === undefined
          ? [[`${run.id} ${id ?? ""}`, rule] as const]
          : []
      )
    )
  )
  if (rules.size === 0) return () => undefined
  const { turns, lost } = await readStudyTurns(store, viewer, span, (note) => {
    const rule = rules.get(`${note.runId} ${note.leg ?? ""}`)
    const look = rule && lookOfNote(note, rule)
    return look ? { runId: note.runId, look } : null
  })
  return (runId) => ({
    list: turns.flatMap((one) => (one.runId === runId ? [one.look] : [])),
    isWhole: lost === 0,
  })
}

/** @param day A day in UTC, "2026-12-30". Null for the newest that is saved. */
export async function readCapture(
  tools: BotTools,
  day: string | null
): Promise<Answer<CaptureDay>> {
  const { store, viewer, caller } = tools
  if (!can(viewer, "practice_bot")) return NOT_ALLOWED
  const asked = day === null ? null : Date.parse(`${day}T00:00:00Z`)
  // 31 February is read as a day in March.
  const isDay =
    asked === null ||
    (!Number.isNaN(asked) && new Date(asked).toISOString().slice(0, 10) === day)
  if (!isDay)
    return no(
      400,
      "bad_request",
      `There is no day ${day}. Name one as 2026-11-30.`
    )
  return withDatabase<CaptureDay>(tools, async (db) => {
    try {
      const place =
        asked === null
          ? newestCaptureDay(await readHistoryState(store))
          : asked / DAY
      if (place === null)
        return no(
          404,
          "not_ready",
          "No day is saved yet. The data job adds one every night."
        )
      const span = { fromTs: place * DAY - BEFORE, toTs: (place + 1) * DAY }
      const [{ runs, results }, since, turns] = await Promise.all([
        readRunsIn(tools, db, span),
        turnsKeptSince(store, viewer),
        readTurns(store, viewer, span),
      ])
      const looks = await looksOf(tools, runs, span)
      const withTurns = ({
        run,
        fromTs,
        toTs,
        ...rest
      }: RunIn): CaptureRequest["runs"][number] => {
        const kept = turns.filter(({ runId }) => runId === run.id)
        // One that trades and keeps no turn is of a version from before it did.
        const keeps =
          since !== null && (kept.length > 0 || rest.signals.length === 0)
        return {
          ...{ ...rest, fromTs, toTs },
          turns: keeps ? { sinceTs: since, list: kept } : null,
          looks: looks(run.id),
          legName(leg) {
            const { version } = rest.legs.find(({ id }) => id === leg) ?? {}
            return version ? strategyName(version.hash) : "Unknown strategy"
          },
        }
      }
      return yes(
        await readCaptureDay({
          ...{ store, place, caller, versions: STRATEGY_VERSIONS },
          now: tools.now(),
          runs: runs.map(withTurns),
          results,
        })
      )
    } catch (error) {
      logError("working out what a bot caught of a day", error)
      return no(
        503,
        "unreachable",
        "The records of that day cannot be read right now. Try again in a minute."
      )
    }
  })
}
