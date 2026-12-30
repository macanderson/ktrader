/**
 * Reads how the signs of the watch stand for one bot, for the Bot page. The page reads
 * it once, with itself: the watch job writes twice an hour at most. Programs get the
 * same signs, with all their rounds, from the capability `watch_read`.
 */
import { readWatchStanding } from "@ktrader/live/gap-sign-standing"
import type { GapSignStanding } from "@ktrader/live/gap-sign-standing"
import type { ResultSignStanding } from "@ktrader/live/result-sign-standing"
import { STREAM_LIVES_MS } from "@ktrader/live/result-signs"
import { gapSignWords } from "@ktrader/live/watch-state"

import { logError } from "../../server/log"
import type { BotTools } from "../api/bot/service"
import type { BotWatch, WatchedSign, WatchedStrategy } from "./api"

const DAY = 86_400_000

/** A sign that nobody has written down. It has read nothing. */
const NO_SIGN: WatchedSign = {
  stage: "cannot",
  wayToAlarm: 0,
  inDoubt: false,
  rangAt: null,
  read: 0,
  refused: 0,
}

/** The newest of these moments, if it is recent enough to be shown. */
const newest = (times: readonly number[], since: number): number | null => {
  const last = Math.max(...times)
  return last > since ? last : null
}

const ofResults = (sign: ResultSignStanding, since: number): WatchedSign => ({
  stage: sign.stage,
  wayToAlarm: sign.wayToAlarm,
  inDoubt: sign.inDoubt,
  rangAt: newest(sign.rangAt.map(Date.parse), since),
  read: sign.roundsCounted,
  refused: sign.roundsRefused,
})

const GAP_STAGES = {
  not_begun: "waits",
  filling: "learning",
  watching: "watching",
} as const satisfies Record<GapSignStanding["stage"], WatchedSign["stage"]>

const ofGap = (sign: GapSignStanding, since: number): WatchedSign => ({
  stage: GAP_STAGES[sign.stage],
  wayToAlarm: sign.wayToAlarm,
  inDoubt: sign.inDoubt,
  // A day is named by its date, and it rang when the day was over.
  rangAt: newest(
    sign.rangOn.map((day) => Date.parse(day) + DAY),
    since
  ),
  read: sign.daysCounted,
  refused: sign.daysRefused,
})

/** The two signs of each strategy on each series, for those that traded since. */
function strategiesOf(
  signs: readonly ResultSignStanding[],
  since: number
): WatchedStrategy[] {
  const pairs = new Map<string, ResultSignStanding[]>()
  for (const sign of signs)
    pairs.set(sign.stream, [...(pairs.get(sign.stream) ?? []), sign])
  return [...pairs].flatMap(([key, pair]) => {
    const [first] = pair
    const isWatched = pair.some(
      ({ stage, lastRound }) =>
        stage === "watching" &&
        (lastRound === null || Date.parse(lastRound) > since)
    )
    if (!first || !isWatched) return []
    const of = (name: ResultSignStanding["sign"]): WatchedSign => {
      const sign = pair.find((one) => one.sign === name)
      return sign ? ofResults(sign, since) : NO_SIGN
    }
    const soon = pair.flatMap(({ roundsToSee }) => roundsToSee ?? [])
    return [
      {
        key,
        strategy: first.strategy,
        contracts: first.contracts,
        results: of("results"),
        odds: of("odds"),
        roundsToSee: soon.length > 0 ? Math.min(...soon) : null,
      },
    ]
  })
}

/** Null when nothing could be read. */
export async function readBotWatch({
  store,
  viewer,
  now,
}: Pick<BotTools, "store" | "viewer" | "now">): Promise<BotWatch | null> {
  try {
    const since = now() - STREAM_LIVES_MS
    const { falseAlarmsAYear, dividedAmong, signs, resultSigns, problems } =
      await readWatchStanding(store, 0)
    const own = resultSigns.filter(({ bot }) => bot === viewer.side)
    return {
      falseAlarmsAYear,
      dividedAmong,
      strategies: strategiesOf(own, since),
      gaps: signs.map((sign) => ({
        series: sign.series,
        contracts: gapSignWords(sign.series),
        sign: ofGap(sign, since),
      })),
      waits: [
        ...new Set(
          own.flatMap(({ stage, contracts }) =>
            stage === "waits" ? [contracts] : []
          )
        ),
      ],
      problems,
    }
  } catch (error) {
    logError("reading the signs of the watch", error)
    return null
  }
}
