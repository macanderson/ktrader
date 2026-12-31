/**
 * How each sign that reads a running bot stands, for whoever asks: the capability
 * `watch_read` with its four doors, and any page. So its names are plain words.
 *
 * It is read from the stored documents alone, and no result is worked out again. The
 * run lengths are those that the watch job last went by ("watch/state.json").
 *
 * A sign's level starts again at zero when it rings: `wayToAlarm` says how far the
 * evidence has come since, and `rangAt` when it rang.
 */
import { alarmShare, isInDoubt } from "@ktrader/core/watch/e-detector"
import { RESULT_SIGNS, soonest } from "@ktrader/core/watch/result-sign"
import type { ResultSignName } from "@ktrader/core/watch/result-sign"
import { botIdOf } from "@ktrader/db"

import { LINES_KEPT, watchWaitsUntil } from "./gap-signs"
import {
  isLiveStream,
  roundMs,
  streamKey,
  streamRunLength,
} from "./result-signs"
import type {
  ResultRecords,
  ResultRound,
  SavedResultStream,
} from "./result-signs"
import { botWords, seriesWords, strategyWords } from "./watch-state"

export interface ResultSignStanding {
  /** One bot's strategy on one series: the same for both signs of it. `streamKey`. */
  stream: string
  /**
   * - `results`: what each order made after its fee, against nothing.
   * - `odds`: the odds that the strategy trades on, against the results on the way to
   *   Kalshi's price.
   * `RESULT_SIGN_SAYS` says what it means when one rings.
   */
  sign: ResultSignName
  /** The bot's id on the list of bots, and in words with its money. */
  bot: string
  botName: string
  /** The strategy in words. */
  strategy: string
  /** The id of its version, such as "learned-odds@12". Null for a rule of the owner's own. */
  version: string | null
  /** Kalshi's ticker of the series, and the same in words. */
  series: string
  contracts: string
  /**
   * - `idle`: the strategy has given no signal on this series for `STREAM_LIVES_MS`. The
   *   sign has no part in the number of false alarms, and goes on with the next one.
   * - `waits`: the watch reads nothing of this series yet.
   * - `cannot`: the strategy cannot have this sign. For `results`: it sells before the
   *   result. For `odds`: it buys by no odds of ours.
   * - `watching`: every closed round goes to the sign.
   */
  stage: "idle" | "waits" | "cannot" | "watching"
  /** How far the level is on its way to the alarm, from 0 to 1, counted in doublings. */
  wayToAlarm: number
  /** The level has reached a tenth of the line: a mark to look at, and no alarm. */
  inDoubt: boolean
  /** Rounds whose evidence went in. A round is every market of the series that closed together. */
  roundsCounted: number
  /** Rounds that gave no evidence: without a result, without both prices, or without odds. More than a few: something is broken. */
  roundsRefused: number
  roundMinutes: number
  /**
   * About how many rounds with a trade pass before it rings if the contracts are worth
   * only what the price says from now on. Worked out from the prices and odds of its
   * newest rounds. Null when nobody can say.
   */
  roundsToSee: number | null
  /**
   * The same in days, at the pace of its newest rounds. Null when `roundsToSee` is, and
   * while there are too few rounds to tell the pace.
   */
  daysToSee: number | null
  /** When the last round that it took closed. Null before the first: for `results` also while no order has bought anything. */
  lastRound: string | null
  /** How often it rang, ever, and when: the newest ones, oldest first. */
  alarms: number
  rangAt: string[]
  /** Its newest rounds, oldest first. */
  rounds: { closed: string; wayToAlarm: number; counted: boolean }[]
}

const DAY = 86_400_000
/**
 * How many rounds with evidence the sign takes a day, from the oldest round that is kept
 * until now, so that a strategy which has fallen silent slows it. Null before a whole
 * day: a strategy trades more in some hours than in others. Rounds that come so fast that
 * those kept do not cover a day tell it all the same.
 */
function roundsADay(
  rounds: readonly ResultRound[],
  now: number
): number | null {
  const first = rounds[0]
  if (first === undefined) return null
  const days = (now - first.ts) / DAY
  // The first one only starts the clock.
  const taken = rounds.slice(1).filter(({ counted }) => counted).length
  return taken === 0 || (days < 1 && rounds.length < LINES_KEPT)
    ? null
    : taken / days
}

const momentOf = (ts: number): string => new Date(ts).toISOString()

function stageOf(
  stream: SavedResultStream,
  now: number
): ResultSignStanding["stage"] {
  if (!isLiveStream(stream, now)) return "idle"
  if (!stream.has) return "cannot"
  return watchWaitsUntil(stream.series) === null ? "waits" : "watching"
}

/**
 * How one sign of one stream stands.
 *
 * @param years Once in so many years it may ring by mistake (`watchYears`).
 * @param rounds How many of its newest rounds to tell.
 */
export function resultSignStanding(
  sign: ResultSignName,
  stream: SavedResultStream,
  years: number,
  rounds: number,
  now: number
): ResultSignStanding {
  const { series, version, state } = stream
  const runLength = streamRunLength(series, years)
  const roundsToSee = soonest(
    sign,
    stream.rounds.flatMap(({ measure }) => (measure ? [measure] : [])),
    runLength
  )
  const pace = roundsADay(stream.rounds, now)
  return {
    stream: streamKey(stream),
    sign,
    bot: botIdOf(stream),
    botName: botWords(stream),
    strategy: strategyWords(version),
    version,
    series,
    contracts: seriesWords(series),
    stage: stageOf(stream, now),
    wayToAlarm: alarmShare(state.detector, runLength),
    inDoubt: isInDoubt(state.detector, runLength),
    roundsCounted: state.counted,
    roundsRefused: state.refused,
    roundMinutes: roundMs(series) / 60_000,
    roundsToSee,
    daysToSee:
      roundsToSee === null || pace === null ? null : roundsToSee / pace,
    lastRound: state.lastTs === null ? null : momentOf(state.lastTs),
    alarms: state.alarms,
    rangAt: stream.rang.map(momentOf),
    rounds:
      // `slice(-0)` would give every round.
      rounds > 0
        ? stream.rounds.slice(-rounds).map(({ ts, share, counted }) => ({
            closed: momentOf(ts),
            wayToAlarm: share,
            counted,
          }))
        : [],
  }
}

/** Every sign of every stream, those of one stream beside each other. */
export function resultSignStandings(
  records: ResultRecords,
  years: number,
  rounds: number,
  now: number
): ResultSignStanding[] {
  const keys = new Set(
    RESULT_SIGNS.flatMap((sign) => Object.keys(records[sign]?.streams ?? {}))
  )
  return [...keys].flatMap((key) =>
    RESULT_SIGNS.flatMap((sign) => {
      const stream = records[sign]?.streams[key]
      return stream
        ? [resultSignStanding(sign, stream, years, rounds, now)]
        : []
    })
  )
}
