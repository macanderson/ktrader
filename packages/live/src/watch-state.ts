/**
 * "watch/state.json": what the watch job last went by, and what the owner has to hear of.
 *
 * The owner's choice is a setting in the database, and the job is the only one of the
 * watch that reads it there. Whoever shows or tells something of the watch reads this
 * document instead: the page and `watch_read` for how often a sign may ring by mistake,
 * and `jobs/health.ts` for the messages, which it is asked for every five minutes.
 *
 * The news follows from the documents of the signs and is worked out anew by every run
 * (`watchNews`), so a run that is cut off loses none. Who has heard of what is kept where
 * the message is sent: by its `id`, on the bots' server (`apps/bot/deploy/aws/messages.mjs`).
 */
import { isDeepStrictEqual } from "node:util"

import type { BotSide } from "@ktrader/core"
import { findVersion, versionName } from "@ktrader/core/strategy/catalog"
import {
  type WatchChoice,
  watchChoiceOf,
  yearsForEach,
} from "@ktrader/core/watch/false-alarms"
import { RESULT_SIGNS } from "@ktrader/core/watch/result-sign"
import type { ResultSignName } from "@ktrader/core/watch/result-sign"
import type { DocumentStore, JsonDocument } from "@ktrader/db"
import { jsonDocument, updateDocument } from "@ktrader/db"
import {
  isAmount,
  isBoolean,
  isCount,
  isId,
  isMoment,
  isText,
  listOf,
  shape,
} from "@ktrader/db/check"
import { UPDOWN_SERIES, upDownOf } from "@ktrader/kalshi/coins"
import { isHourly } from "@ktrader/kalshi/tickers"

import { GAP_SIGNS, readGapSigns } from "./gap-signs"
import type { GapSignsRecord } from "./gap-signs"
import {
  readResultSigns,
  resultSignDocuments,
  withoutRunsOf,
} from "./result-signs"
import type { ResultRecords, StreamId } from "./result-signs"

const DAY = 86_400_000
/** The newest ones are kept. */
export const NEWS_KEPT = 20
/** For how long something is news. The server asks every five minutes, and may be away for a day or two. */
export const NEWS_LASTS_MS = 7 * DAY

/** One thing that the owner has to hear of. */
export interface WatchNews {
  /** Names the event: letters, digits and hyphens. The same event always has the same one. */
  id: string
  /** When the round or the day ended that brought it. */
  ts: number
  /** The subject of the message, after "ktrader: ". */
  title: string
  text: string
}

export interface WatchState extends WatchChoice {
  /** Among how many detectors the number of false alarms is divided. */
  detectors: number
  /** The newest last. */
  news: WatchNews[]
}

const isState = shape<WatchState>({
  falseAlarmsAYear: isAmount,
  tellsDoubt: isBoolean,
  detectors: isCount,
  news: listOf(
    shape<WatchNews>({ id: isId, ts: isMoment, title: isText, text: isText })
  ),
})

export const watchStateDocument: JsonDocument<WatchState> = jsonDocument(
  "watch/state.json",
  (saved) => (isState(saved) && saved.falseAlarmsAYear > 0 ? saved : null)
)

/** Before the job has read anything. */
export const USUAL_WATCH_STATE: WatchState = {
  ...watchChoiceOf({}),
  detectors: GAP_SIGNS.length,
  news: [],
}

/** Once in how many years each detector may ring by mistake. */
export const watchYears = (state: Omit<WatchState, "news">): number =>
  yearsForEach(state, state.detectors)

/** The contracts of a series in words. One that is in no list is named by its ticker. */
export function seriesWords(series: string): string {
  if (isHourly(series)) return "Bitcoin's hourly price levels"
  const known = upDownOf(series)
  return known
    ? `${known.coin.name}'s ${known.minutes}-minute windows`
    : `the contracts ${series}`
}

/** The same for a gap sign, by the dataset that it reads. */
export const gapSignWords = (dataset: string): string =>
  seriesWords(
    UPDOWN_SERIES.find((one) => one.dataset === dataset)?.series ?? dataset
  )

/** A strategy in words, by the id of its version. */
export function strategyWords(version: string | null): string {
  if (version === null) return "a rule of your own"
  const known = findVersion(version)
  return known ? versionName(known) : version
}

const BOTS: Readonly<Record<BotSide, string>> = {
  paper: "the paper bot",
  real: "the bot with real money",
}

type State = "faded" | "doubt"

const WORDS: Readonly<Record<State, { title: string; sure: string }>> = {
  faded: {
    title: "an edge may have faded",
    sure: "The sign has reached its line, so this is an alarm. Some alarms come by chance: how many a year is your choice in the settings.",
  },
  doubt: {
    title: "a sign of the watch is in doubt",
    sure: "The sign has come close to its line and has not reached it. By chance that happens about ten times as often as an alarm.",
  },
}
const NOTHING_STOPS =
  "This sign is still in its test, and it stops nothing: the bot trades on. Open the Bot page to see all signs."

const idOf = (...parts: readonly (string | number)[]): string =>
  parts.join("-").replaceAll(/[^A-Za-z0-9]+/g, "-")

/** What a sign has seen when it rings. In doubt it has seen the same, with less certainty. */
function streamSeen(
  sign: ResultSignName,
  { side, series, version }: StreamId & { version: string | null }
): string {
  const what = `${BOTS[side]}, ${strategyWords(version)}, ${seriesWords(series)}`
  return sign === "results"
    ? `The orders lost more than chance explains. (${what})`
    : `The results no longer bear out the odds that the strategy trades on: the truth lies nearer to Kalshi's price. (${what})`
}

/**
 * What the owner has to hear of, oldest first: each alarm, and each doubt when
 * `tellsDoubt` says so.
 */
export function watchNews(
  gaps: GapSignsRecord | null,
  streams: Readonly<ResultRecords>,
  tellsDoubt: boolean
): WatchNews[] {
  const news: WatchNews[] = []
  const add = (
    state: State,
    times: readonly number[],
    name: readonly string[],
    seen: string
  ): void => {
    if (state === "doubt" && !tellsDoubt) return
    for (const ts of times)
      news.push({
        id: idOf(state, ...name, ts),
        ts,
        title: WORDS[state].title,
        text: [seen, WORDS[state].sure, NOTHING_STOPS].join("\n\n"),
      })
  }
  for (const [dataset, { alarms, doubts = [] }] of Object.entries(
    gaps?.signs ?? {}
  )) {
    const seen = `Our odds lie closer to Kalshi's price than on days of the same kind in the weeks before. (${gapSignWords(dataset)})`
    const endOf = (place: number): number => (place + 1) * DAY
    add("faded", alarms.map(endOf), ["gap", dataset], seen)
    add("doubt", doubts.map(endOf), ["gap", dataset], seen)
  }
  for (const sign of RESULT_SIGNS)
    for (const stream of Object.values(streams[sign]?.streams ?? {})) {
      const { side, series, hash, rang, doubted } = stream
      const name = [sign, side, series, hash.slice(0, 12)]
      const seen = streamSeen(sign, stream)
      add("faded", rang, name, seen)
      add("doubt", doubted, name, seen)
    }
  return news
    .sort((a, b) => a.ts - b.ts || a.id.localeCompare(b.id))
    .slice(-NEWS_KEPT)
}

/**
 * Writes down what the watch goes by from now on and what there is to hear of, when
 * either has changed.
 *
 * @param now What this run went by. Null when it had nothing to feed: then what was
 *   written down holds.
 */
export async function saveWatchState(
  store: DocumentStore,
  now: Omit<WatchState, "news"> | null
): Promise<void> {
  const [gaps, streams] = await Promise.all([
    readGapSigns(store),
    readResultSigns(store),
  ])
  await updateDocument(store, watchStateDocument, (saved) => {
    const before = saved ?? USUAL_WATCH_STATE
    const { falseAlarmsAYear, tellsDoubt, detectors } = now ?? before
    const next: WatchState = {
      falseAlarmsAYear,
      tellsDoubt,
      detectors,
      news: watchNews(gaps, streams, tellsDoubt),
    }
    return isDeepStrictEqual(next, before) ? null : next
  })
}

/** What is still news at this moment, as the watch job last wrote it down. */
export async function readWatchNews(
  store: DocumentStore,
  now: number
): Promise<WatchNews[]> {
  const { value } = await watchStateDocument.load(store)
  return (value?.news ?? []).filter(({ ts }) => ts > now - NEWS_LASTS_MS)
}

/**
 * Takes a run that a person deleted out of the signs, and out of what the owner hears of.
 * The watch job does the same by the list of deleted runs, but only once a new round has
 * closed (`feedResults` in jobs/watch-results.ts).
 */
export async function forgetRun(
  store: DocumentStore,
  runId: string
): Promise<void> {
  for (const sign of RESULT_SIGNS)
    await updateDocument(store, resultSignDocuments[sign], (saved) => {
      const held = Object.entries(saved?.streams ?? {})
      return saved && held.some(([, { runs }]) => runs.includes(runId))
        ? {
            ...saved,
            streams: Object.fromEntries(
              held.map(([key, stream]) => [key, withoutRunsOf(stream, [runId])])
            ),
          }
        : null
    })
  await saveWatchState(store, null)
}
