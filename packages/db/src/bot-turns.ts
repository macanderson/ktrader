/**
 * What the bot counted each turn of its rules as, `bot/<owner>/turns/<hour>.json`. The
 * signal log has only the turns that wanted an order. The capture ledger reads here why
 * the others wanted none (`packages/core/src/capture/ledger.ts`).
 *
 * Only the bot writes it, about once a minute, and nothing is decided from it. A bot from
 * before this left none. So `null` for a run means "nobody knows", and never "no turns".
 *
 * Two processes can write while one hands over, so it is saved with compare and swap and
 * both are merged. A process that dies loses its last minute.
 */
import type { KeptTurn } from "@ktrader/core/capture/ledger"
import { TURN_OUTCOMES } from "@ktrader/core/records/turn-counts"
import type { TurnOutcome } from "@ktrader/core/records/turn-counts"

import type { DocumentStore } from "./blob"
import { botFolder } from "./bot-owner"
import type { BotOwner } from "./bot-owner"
import { isText, recordOf, shape } from "./check"
import { jsonDocument } from "./documents"
import type { JsonDocument } from "./documents"

const HOUR = 3_600_000
/** Hours that are read at the same time. */
const AT_ONCE = 8

export interface RunTurn extends KeptTurn {
  runId: string
}

/** By run, strategy (nothing for a run with one), ticker, and the second of the turn. */
type ByTurn = Record<string, string>
export interface SavedTurns {
  runs: Record<string, Record<string, Record<string, ByTurn>>>
}

const isSaved = shape<SavedTurns>({
  // A newer bot may have an outcome that this code does not know, so it is any text.
  runs: recordOf(recordOf(recordOf(recordOf(isText)))),
})

export const hourOfTurn = (turn: number): number =>
  Math.floor(turn / HOUR) * HOUR

/** `hour` is its first moment. */
export const turnHourOf = (
  owner: BotOwner,
  hour: number
): JsonDocument<SavedTurns> =>
  jsonDocument(
    `${botFolder(owner)}turns/${new Date(hour).toISOString().slice(0, 13)}.json`,
    (saved) => (isSaved(saved) ? saved : null)
  )

/** Both together. Of a turn that both know, the fresh one counts. */
export function mergeTurns(
  kept: SavedTurns,
  fresh: readonly RunTurn[]
): SavedTurns {
  const { runs } = structuredClone(kept)
  for (const { runId, leg, ticker, turn, outcome } of fresh) {
    const markets = ((runs[runId] ??= {})[leg ?? ""] ??= {})
    const turns = (markets[ticker] ??= {})
    turns[String(turn / 1_000)] = outcome
  }
  return { runs }
}

const OUTCOMES = new Set<string>(TURN_OUTCOMES)
const isOutcome = (word: string): word is TurnOutcome => OUTCOMES.has(word)

const listed = ({ runs }: SavedTurns): RunTurn[] =>
  Object.entries(runs).flatMap(([runId, legs]) =>
    Object.entries(legs).flatMap(([leg, markets]) =>
      Object.entries(markets).flatMap(([ticker, turns]) =>
        Object.entries(turns).flatMap(([second, outcome]) =>
          isOutcome(outcome)
            ? [
                {
                  ...{ runId, leg: leg === "" ? null : leg, ticker },
                  ...{ turn: Number(second) * 1_000, outcome },
                },
              ]
            : []
        )
      )
    )
  )

/**
 * The turns from `fromTs` until just before `toTs`, oldest hour first. A damaged hour
 * counts as one that nobody kept. Rejects when the store does not answer.
 */
export async function readTurns(
  store: DocumentStore,
  owner: BotOwner,
  { fromTs, toTs }: { fromTs: number; toTs: number }
): Promise<RunTurn[]> {
  const hours: number[] = []
  for (let hour = hourOfTurn(fromTs); hour < toTs; hour += HOUR)
    hours.push(hour)
  const found: RunTurn[] = []
  for (let at = 0; at < hours.length; at += AT_ONCE) {
    const read = await Promise.all(
      hours
        .slice(at, at + AT_ONCE)
        .map((hour) => turnHourOf(owner, hour).load(store))
    )
    for (const { value } of read) if (value) found.push(...listed(value))
  }
  return found.filter(({ turn }) => turn >= fromTs && turn < toTs)
}

/**
 * Since when the bot keeps its turns: the end of the first hour that it kept any of. Null
 * for one that never did. A document never goes, so the first name says it.
 */
export async function turnsKeptSince(
  store: DocumentStore,
  owner: BotOwner
): Promise<number | null> {
  const prefix = `${botFolder(owner)}turns/`
  const { documents } = await store.list(prefix)
  const hour = documents[0]?.name.slice(prefix.length, prefix.length + 13)
  const begin = hour === undefined ? NaN : Date.parse(`${hour}:00:00Z`)
  return Number.isNaN(begin) ? null : begin + HOUR
}
