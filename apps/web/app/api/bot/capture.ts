/**
 * What a bot caught of one day: what `bot_capture` answers with. Joins the runs, fills and
 * signals of the bot with the replay of the saved day (`@ktrader/live/capture/day`). Only
 * reads, and keeps nothing.
 */
import type { SignalEntry } from "@ktrader/core"
import { legsOf } from "@ktrader/core/plan-legs"
import { runLedger } from "@ktrader/core/records/run-ledger"
import { bodyHash, STRATEGY_VERSIONS } from "@ktrader/core/strategy/catalog"
import {
  botIdOf,
  can,
  listDeletedRuns,
  listEveryRun,
  listRunFills,
  notedPayouts,
  readBotStatus,
  readRunSignals,
  readTurns,
  turnsKeptSince,
  withoutRuns,
} from "@ktrader/db"
import type { BotRun } from "@ktrader/db"
import { DEFAULT_SERIES } from "@ktrader/kalshi/plan-series"
import { newestCaptureDay, readCaptureDay } from "@ktrader/live/capture/day"
import type { CaptureDay, CaptureRequest } from "@ktrader/live/capture/day"
import { readHistoryState } from "@ktrader/live/jobs/history"

import { logError } from "@/server/log"

import { strategyName } from "../../bot/words"
import { lastSigns, withDatabase } from "../bots/runs"
import type { Answer, BotTools } from "./service"
import { no, NOT_ALLOWED, yes } from "./service"

const HOUR = 3_600_000
const DAY = 24 * HOUR
/** An order goes out this long before its market closes at most. */
const BEFORE = 2 * HOUR
/** The log is read in pieces of a day, because one read has an end (`MOST_RUN_LINES`). */
const PIECE = (DAY + BEFORE) / 4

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
      const [fromTs, toTs] = [place * DAY - BEFORE, (place + 1) * DAY]
      const [every, deleted, noted, status, since, turns] = await Promise.all([
        listEveryRun(db, viewer, { botId: botIdOf(viewer) }),
        listDeletedRuns(db, viewer),
        notedPayouts(store),
        readBotStatus(store, viewer),
        turnsKeptSince(store, viewer),
        readTurns(store, viewer, { fromTs, toTs }),
      ])
      const gone = deleted.map(({ runId }) => runId)
      const begun = every.filter(
        ({ id, startedTs }) => startedTs < toTs && !gone.includes(id)
      )
      const spanOf = await lastSigns(tools, begun, every)
      const untilOf = (run: BotRun): number => spanOf(run).untilTs
      const runs = begun.filter((run) => untilOf(run) >= fromTs)
      const fills = await listRunFills(db, viewer, runs, noted)

      const linesOf = async (run: BotRun): Promise<SignalEntry[]> => {
        const pieces = await Promise.all(
          Array.from({ length: 4 }, async (_, at) => {
            const startedTs = Math.max(run.startedTs, fromTs + at * PIECE)
            const endedTs = Math.min(untilOf(run), fromTs + (at + 1) * PIECE)
            return startedTs > endedTs
              ? []
              : readRunSignals(
                  ...([store, viewer] as const),
                  { id: run.id, startedTs, endedTs },
                  status?.signals.seq ?? 0
                )
          })
        )
        // Two pieces that lie side by side share the lines around their border.
        const lines = new Map(pieces.flat().map((entry) => [entry.seq, entry]))
        return withoutRuns(
          [...lines.values()].sort((a, b) => a.seq - b.seq),
          gone
        )
      }
      const read = async (
        run: BotRun
      ): Promise<CaptureRequest["runs"][number]> => {
        const signals = await linesOf(run)
        const own = fills.of(run.id)
        const legs = legsOf(run.plan, DEFAULT_SERIES).map(
          ({ id, rule, markets }) => ({
            id,
            version: { hash: bodyHash(rule), rule },
            trades: (series: string) =>
              markets.some((market) => market.series === series),
          })
        )
        const kept = turns.filter(({ runId }) => runId === run.id)
        // One that trades and keeps no turn is of a version from before it did.
        const keeps =
          since !== null && (kept.length > 0 || signals.length === 0)
        return {
          ...{ fromTs: run.startedTs, toTs: untilOf(run), legs, signals },
          fills: own,
          trades: runLedger({
            ...{ runId: run.id, fills: own, plans: fills.plans, signals },
            results: fills.results,
          }),
          turns: keeps ? { sinceTs: since, list: kept } : null,
          legName(leg) {
            const { version } = legs.find(({ id }) => id === leg) ?? {}
            return version ? strategyName(version.hash) : "Unknown strategy"
          },
        }
      }
      return yes(
        await readCaptureDay({
          ...{ store, place, caller, versions: STRATEGY_VERSIONS },
          now: tools.now(),
          runs: await Promise.all(runs.map(read)),
          results: fills.results,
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
