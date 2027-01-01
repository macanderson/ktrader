/**
 * The stored record of what each strategy made with paper and with real money, beside what
 * its test had promised (`@ktrader/live/track`), with the names that people read.
 *
 * It is written once an hour. What a bot made since is in `load.ts`, which reads the
 * database itself.
 */
import { STRATEGY_VERSIONS, versionName } from "@ktrader/core/strategy/catalog"
import { type Track, tracksOf } from "@ktrader/core/strategy/track"
import { listDeletedRuns, listRules } from "@ktrader/db"
import { factsOf, type SeriesFacts } from "@ktrader/kalshi/contract-kinds"
import { readTrack } from "@ktrader/live/track"

import { logError } from "../../server/log"
import type { BotTools } from "../api/bot/service"
import { hashOf } from "./hash"

export interface NamedTrack extends Track {
  /** "Learned odds 2: every minute", or the name of a rule of the owner's own. */
  title: string
  facts: SeriesFacts
}

export interface TracksRead {
  /** The one that traded last first. Null when they could not be read. */
  tracks: NamedTrack[] | null
  /** What could not be read, for people. */
  problem: string | null
}

export const TRACKS_PROBLEM =
  "The record of the strategies could not be read. Load the page again in a minute."

export async function readTracks({
  store,
  viewer,
  openDb,
  caller,
}: Pick<
  BotTools,
  "store" | "viewer" | "openDb" | "caller"
>): Promise<TracksRead> {
  try {
    const db = await openDb()
    // Without a database nobody knows which runs were deleted, and there are none.
    const [deleted, rules] = db
      ? await Promise.all([listDeletedRuns(db, viewer), listRules(db, viewer)])
      : [[], []]
    const names = new Map<string, string>()
    for (const { rule, name } of rules) {
      const hash = hashOf(rule)
      if (hash !== null) names.set(hash, name)
    }
    for (const version of STRATEGY_VERSIONS)
      names.set(version.hash, versionName(version))
    const lines = await readTrack(
      store,
      viewer,
      deleted.map(({ runId }) => runId),
      caller
    )
    return {
      tracks: tracksOf(lines).map((track) => ({
        ...track,
        title: names.get(track.strategy) ?? "A rule of your own",
        facts: factsOf(track.series),
      })),
      problem: null,
    }
  } catch (error) {
    logError("reading the record of the strategies", error)
    return { tracks: null, problem: TRACKS_PROBLEM }
  }
}
