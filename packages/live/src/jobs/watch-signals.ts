/**
 * Feeds the sign that counts a strategy's signals a day (`../signal-days.ts`): the part of
 * the watch job (`watch.ts`) that reads the bots' logs for it.
 *
 * A day is taken once every gap sign that has begun has taken it, because those give the
 * days their kinds. So it comes after the gap signs in a run, and has something to do once
 * a day. It asks the database for the rules of the runs and for what was deleted, and Kalshi
 * for nothing. A day that broke off is read again by the next run.
 */
import type { Db, DocumentStore } from "@ktrader/db"
import {
  botIdOf,
  listDeletedRuns,
  readBotList,
  updateDocument,
  withoutRuns,
} from "@ktrader/db"

import type { GapSignPlan, GapSignsRecord } from "../gap-signs"
import { streamBotOf } from "../result-signs"
import {
  NO_SIGNAL_DAYS,
  readSignalDays,
  SIGNAL_DAYS_FROM,
  signalDaysDocument,
  signalDaysGoOn,
  spansOf,
  takeSignalDay,
  withoutSignalRuns,
} from "../signal-days"
import type { BotLog, SignalDaysRecord } from "../signal-days"
import { keepFailedSigns } from "../sign-tests"
import { readLog, rulesOfRuns, watchedBots } from "./watch-results"
import type { ResultTools } from "./watch-results"

const DAY = 86_400_000

/** The days that the sign has not taken and that every gap sign has. Null when there is none. */
export function signalDaysLeft(
  record: SignalDaysRecord | null,
  gaps: GapSignsRecord | null,
  plans: readonly GapSignPlan[]
): { from: number; to: number } | null {
  const begun = plans.filter(({ rule }) => rule.firstPlace !== null)
  const to = Math.min(
    ...begun.map(
      ({ dataset }) => gaps?.signs[dataset]?.state.lastPlace ?? -Infinity
    )
  )
  const from = (record?.through ?? SIGNAL_DAYS_FROM / DAY - 1) + 1
  return begun.length > 0 && from <= to ? { from, to } : null
}

export interface FeedSignalDays {
  store: DocumentStore
  db: Db
  viewer: ResultTools["viewer"]
  gaps: GapSignsRecord | null
  plans: readonly GapSignPlan[]
  /** Once in so many years each stream may ring by mistake. */
  years: number
  now: number
}

/** Takes every day that is left, for every bot. All of them or none are written down. */
export async function feedSignalDays({
  store,
  db,
  viewer,
  gaps,
  plans,
  years,
  now,
}: FeedSignalDays): Promise<void> {
  const before = (await readSignalDays(store)) ?? NO_SIGNAL_DAYS
  const left = signalDaysLeft(before, gaps, plans)
  if (!left) return
  const begun = plans.filter(({ rule }) => rule.firstPlace !== null)
  const list = await readBotList(store, viewer)
  // A damaged list names no bot, and a day is taken for all of them at once.
  if (!list) return
  const deleted = (await listDeletedRuns(db, viewer)).map(({ runId }) => runId)
  // Before `withoutSignalRuns` takes the alarms of a deleted run away.
  await keepFailedSigns(store, now)
  const next: SignalDaysRecord = {
    through: left.to,
    bots: {},
    streams: Object.fromEntries(
      Object.entries(before.streams).map(([key, stream]) => [
        key,
        withoutSignalRuns(stream, deleted),
      ])
    ),
  }
  for (const listed of watchedBots(list.bots, now)) {
    const bot = streamBotOf(listed)
    const place = before.bots[botIdOf(bot)] ?? { after: null, run: null }
    const { from, entries } = await readLog(store, viewer, listed, place.after)
    const lines = withoutRuns(entries, deleted)
    const run =
      from === null || place.run === null || deleted.includes(place.run)
        ? null
        : place.run
    // A run that was over before these days has nothing to say about them.
    const runIds = spansOf({ entries: lines, run }).flatMap(({ runId, to }) =>
      to > left.from * DAY ? [runId] : []
    )
    const rules = await rulesOfRuns(db, viewer, [...new Set(runIds)])
    const log: BotLog = {
      bot,
      entries: lines,
      run,
      legsOf: (runId) => rules.get(runId) ?? [],
    }
    for (let day = left.from; day <= left.to; day++)
      next.streams = takeSignalDay(next.streams, log, {
        place: day,
        plans: begun,
        kindOf: (dataset) =>
          gaps?.signs[dataset]?.lines.find((one) => one.place === day)?.kind ??
          null,
        years,
      })
    next.bots[botIdOf(bot)] = signalDaysGoOn(log, from, left.to)
  }
  await updateDocument(store, signalDaysDocument, (saved) =>
    // Another run was faster.
    (saved?.through ?? null) === before.through ? next : null
  )
}
