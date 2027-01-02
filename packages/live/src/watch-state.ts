/**
 * "watch/state.json": what the watch job last went by, and what the owner has to hear of.
 *
 * The owner's choice is a setting in the database, and the job is the only one of the
 * watch that reads it there, when a bot's round has closed. Whoever saves the setting
 * writes it here as well (`saveWatchChoice`), so the watch goes by it at once, also while
 * no bot trades. Whoever shows or tells something of the watch reads this document
 * instead: `watch_read` for how often a sign may ring by mistake, and `jobs/health.ts` for
 * the messages, which it is asked for every five minutes.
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
  type SignKind,
} from "@ktrader/core/watch/false-alarms"
import { RESULT_SIGN_SAYS, RESULT_SIGNS } from "@ktrader/core/watch/result-sign"
import type { ResultSignName } from "@ktrader/core/watch/result-sign"
import type { DocumentStore, JsonDocument } from "@ktrader/db"
import { botIdOf, jsonDocument, updateDocument } from "@ktrader/db"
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

import { GAP_SIGNS } from "./gap-signs"
import type { OwnerNews } from "./owner-news"
import { resultSignDocuments, withoutRunsOf } from "./result-signs"
import type { StreamBot, StreamId } from "./result-signs"
import { signalDaysDocument, withoutSignalRuns } from "./signal-days"
import { keepFailedSigns, signTests } from "./sign-tests"
import type { WatchRecords } from "./sign-tests"

const DAY = 86_400_000
/** The newest ones are kept. */
export const NEWS_KEPT = 20
/** For how long something is news. The server asks every five minutes, and may be away for a day or two. */
const NEWS_LASTS_MS = 7 * DAY

export interface WatchState extends WatchChoice {
  /** How many detectors read the bots: the half of the number for them is divided among these. */
  resultDetectors: number
  /** The newest last. */
  news: OwnerNews[]
}

const isState = shape<WatchState>({
  falseAlarmsAYear: isAmount,
  tellsDoubt: isBoolean,
  resultDetectors: isCount,
  news: listOf(
    shape<OwnerNews>({ id: isId, ts: isMoment, title: isText, text: isText })
  ),
})

export const watchStateDocument: JsonDocument<WatchState> = jsonDocument(
  "watch/state.json",
  (saved) => (isState(saved) && saved.falseAlarmsAYear > 0 ? saved : null)
)

/** Before the job has read anything. */
export const USUAL_WATCH_STATE: WatchState = {
  ...watchChoiceOf({}),
  resultDetectors: 0,
  news: [],
}

/** Once in how many years each detector of a kind may ring by mistake. */
export const watchYears = (
  state: Omit<WatchState, "news">,
  kind: SignKind
): number =>
  yearsForEach(
    state,
    kind,
    kind === "gaps" ? GAP_SIGNS.length : state.resultDetectors
  )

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

const OLD_BOT_WORDS: Readonly<Record<BotSide, string>> = {
  paper: "the paper bot",
  real: "the bot with real money",
}
/** A bot in words: its money, and its name when it was made for the list. */
export const botWords = ({ side, botId, botName }: StreamBot): string =>
  botId === undefined
    ? OLD_BOT_WORDS[side]
    : `the bot ${botName ?? botId} ${side === "real" ? "with real money" : "on paper"}`

type State = "faded" | "doubt"

const WORDS: Readonly<Record<State, { title: string; sure: string }>> = {
  faded: {
    title: "an edge may have faded",
    sure: "The sign has reached its line, so this is an alarm. Some alarms come by chance: how many a year all signs together aim at is your choice in the settings.",
  },
  doubt: {
    title: "a sign of the watch is in doubt",
    sure: "The sign has come close to its line and has not reached it. By chance that happens about ten times as often as an alarm.",
  },
}
/**
 * The odds sign rings also while the rule earns (`RESULT_SIGN_SAYS`), so its alarm may
 * not be called a lost edge.
 */
const ODDS_ALARM = "a strategy's odds may lie too far from the price"
/**
 * What a gap sign has seen when it rings, and what that does not say. The owner reads it in
 * the message, and the shepherd when it wakes (`server/shepherd/alarms.ts` in the web app).
 */
const gapSignSeen = (dataset: string): string =>
  marketSeen(
    "Our odds lie closer to Kalshi's price than on days of the same kind in the weeks before.",
    dataset
  )
/** The same for the sign that goes by how far the gap fell. */
const fallSignSeen = (dataset: string): string =>
  marketSeen(
    "Our odds have come much closer to Kalshi's price in the last days than they were in the weeks before.",
    dataset
  )
const marketSeen = (seen: string, dataset: string): string =>
  `${seen} (${gapSignWords(dataset)}) That would be a change in the market. It does not say that the edge is gone.`
/**
 * Follows the number of false alarms in the text of a gap sign, because that number only sets
 * its line: `gap-sign-lean.ts` says why.
 */
const GAP_MOVES =
  "This sign can ring by chance more often than that, because the distance between our odds and the price also moves over weeks by itself."
const NOTHING_STOPS =
  "This sign is still in its test, and it stops nothing: the bot trades on. To see how the signs stand, open the bot in ktrader."

const idOf = (...parts: readonly (string | number)[]): string =>
  parts.join("-").replaceAll(/[^A-Za-z0-9]+/g, "-")

/** What a sign has seen when it rings. In doubt it has seen the same, with less certainty. */
const streamSeen = (
  sign: ResultSignName,
  { series, version, ...bot }: StreamId & { version: string | null }
): string =>
  `${RESULT_SIGN_SAYS[sign]} (${botWords(bot)}, ${strategyWords(version)}, ${seriesWords(series)})`

/**
 * What the owner has to hear of, oldest first: each alarm, and each doubt when
 * `tellsDoubt` says so. A sign that has failed its test tells nothing, also nothing of
 * before, and the sign on trial takes the place of the gap sign from that moment on
 * (`signTests`). The sign that counts signals tells nothing yet (`signal-days.ts`).
 */
export function watchNews(
  records: WatchRecords,
  tellsDoubt: boolean,
  now: number
): OwnerNews[] {
  const { gaps, falls, streams } = records
  const tests = signTests(records, now)
  const news: OwnerNews[] = []
  const add = (
    state: State,
    times: readonly number[],
    name: readonly string[],
    seen: string,
    { title = WORDS[state].title, sure = [] as readonly string[] } = {}
  ): void => {
    if (state === "doubt" && !tellsDoubt) return
    for (const ts of times)
      news.push({
        id: idOf(state, ...name, ts),
        ts,
        title,
        text: [
          seen,
          [WORDS[state].sure, ...sure].join(" "),
          NOTHING_STOPS,
        ].join("\n\n"),
      })
  }
  const endOf = (place: number): number => (place + 1) * DAY
  const gapFailed = tests.gap.failedTs
  if (gapFailed === null)
    for (const [dataset, { alarms, doubts = [] }] of Object.entries(
      gaps?.signs ?? {}
    )) {
      const seen = gapSignSeen(dataset)
      const more = { sure: [GAP_MOVES] }
      add("faded", alarms.map(endOf), ["gap", dataset], seen, more)
      add("doubt", doubts.map(endOf), ["gap", dataset], seen, more)
    }
  else if (tests.fall.failedTs === null)
    for (const [dataset, { alarms }] of Object.entries(falls?.signs ?? {}))
      add(
        "faded",
        alarms.map(endOf).filter((ts) => ts >= gapFailed),
        ["fall", dataset],
        fallSignSeen(dataset)
      )
  for (const sign of RESULT_SIGNS.filter((one) => tests[one].failedTs === null))
    for (const stream of Object.values(streams[sign]?.streams ?? {})) {
      const { series, hash, rang, doubted } = stream
      const name = [sign, botIdOf(stream), series, hash.slice(0, 12)]
      const seen = streamSeen(sign, stream)
      add(
        "faded",
        rang,
        name,
        seen,
        sign === "odds" ? { title: ODDS_ALARM } : {}
      )
      add("doubt", doubted, name, seen)
    }
  return news
    .sort((a, b) => a.ts - b.ts || a.id.localeCompare(b.id))
    .slice(-NEWS_KEPT)
}

/** What one run of the job went by. */
export interface WatchRun {
  goesBy: Omit<WatchState, "news">
  /** What the document said when the run began. */
  began: WatchChoice
}

/** Writes the state with its news, when either has changed. */
async function writeState(
  store: DocumentStore,
  now: number,
  change: (before: WatchState) => Omit<WatchState, "news">
): Promise<void> {
  const records = await keepFailedSigns(store, now)
  await updateDocument(store, watchStateDocument, (saved) => {
    const before = saved ?? USUAL_WATCH_STATE
    const { falseAlarmsAYear, tellsDoubt, resultDetectors } = change(before)
    const next: WatchState = {
      falseAlarmsAYear,
      tellsDoubt,
      resultDetectors,
      news: watchNews(records, tellsDoubt, now),
    }
    return isDeepStrictEqual(next, before) ? null : next
  })
}

/**
 * Writes down what the watch goes by from now on and what there is to hear of. A choice
 * that the owner made while the run went on stays: the run may have read the one before.
 *
 * @param run Null when it had nothing to feed: then what was written down holds.
 */
export const saveWatchState = (
  store: DocumentStore,
  run: WatchRun | null,
  now: number
): Promise<void> =>
  writeState(store, now, (before) => {
    if (!run) return before
    const { goesBy, began } = run
    const isNewer =
      before.falseAlarmsAYear !== began.falseAlarmsAYear ||
      before.tellsDoubt !== began.tellsDoubt
    return isNewer
      ? { ...before, resultDetectors: goesBy.resultDetectors }
      : goesBy
  })

/** Has the watch go by a choice that the owner has just saved in the settings. */
export const saveWatchChoice = (
  store: DocumentStore,
  choice: WatchChoice,
  now: number
): Promise<void> =>
  writeState(store, now, (before) => ({ ...before, ...choice }))

/** What is still news at this moment, as the watch job last wrote it down. */
export async function readWatchNews(
  store: DocumentStore,
  now: number
): Promise<OwnerNews[]> {
  const { value } = await watchStateDocument.load(store)
  return (value?.news ?? []).filter(({ ts }) => ts > now - NEWS_LASTS_MS)
}

/**
 * Takes a run that a person deleted out of the signs, and out of what the owner hears of.
 * The watch job does the same by the list of deleted runs, but only once a new round has
 * closed (`feedResults` in jobs/watch-results.ts). A sign that had failed by then stays
 * failed, also when one of its false alarms goes with the run.
 */
export async function forgetRun(
  store: DocumentStore,
  runId: string,
  now: number
): Promise<void> {
  await keepFailedSigns(store, now)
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
  await updateDocument(store, signalDaysDocument, (saved) => {
    const held = Object.entries(saved?.streams ?? {})
    return saved && held.some(([, { runs }]) => runs.includes(runId))
      ? {
          ...saved,
          streams: Object.fromEntries(
            held.map(([key, stream]) => [
              key,
              withoutSignalRuns(stream, [runId]),
            ])
          ),
        }
      : null
  })
  await saveWatchState(store, null, now)
}
