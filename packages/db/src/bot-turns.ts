/**
 * What the bot counted each turn of its rules as, `bot/<owner>/turns/<hour>.json`. The
 * signal log has only the turns that wanted an order. The capture ledger reads here why
 * the others wanted none (`packages/core/src/capture/ledger.ts`).
 *
 * Only the bot writes it, about once a minute, and nothing is decided from it. A bot from
 * before this left none. So `null` for a run means "nobody knows", and never "no turns".
 *
 * `frames` beside them are the samples of how long a price of an exchange takes to get a look
 * (`packages/core/src/records/reaction.ts`). They go along here, so that they cost no save of
 * their own. A bot from before them leaves them out, and drops those of an hour that it writes to.
 *
 * `decisions` are what a rule with a pace of its own saw at each order and each cancel
 * (`packages/core/src/records/decision-log.ts`), by the moment and the order. The same holds for them.
 *
 * Two processes can write while one hands over, so it is saved with compare and swap and
 * both are merged. A process that dies loses its last minute.
 */
import { TURN_OUTCOMES } from "@ktrader/core/records/turn-counts"
import type { SavedDecision } from "@ktrader/core/records/decision-log"
import type { HeardFrame } from "@ktrader/core/records/reaction"
import type { KeptTurn, TurnOutcome } from "@ktrader/core/records/turn-counts"

import type { DocumentStore } from "./blob"
import { botFolder } from "./bot-owner"
import type { BotOwner } from "./bot-owner"
import { isInteger, isMoment, isText, oneOf, recordOf, shape } from "./check"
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
  /** By the moment that the bot heard it: `lateMs`, `waitMs` and `clockGapMs`. `framesOf` reads it. */
  frames?: unknown
  /** By moment, order and kind: a `SavedDecision`. `readDecisions` reads it. */
  decisions?: unknown
}

const isSaved = shape<SavedTurns>({
  // Any value, so that damaged samples cost no turn.
  frames: (_): _ is unknown => true,
  decisions: (_): _ is unknown => true,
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

const objectOf = (saved: unknown): object =>
  typeof saved === "object" && saved !== null ? saved : {}

const nameOf = ({ ts, clientId, kind }: SavedDecision): string =>
  `${ts} ${clientId} ${kind}`

/** Both together. Of a turn that both know, the fresh one counts. */
export function mergeTurns(
  kept: SavedTurns,
  fresh: readonly RunTurn[],
  frames: readonly HeardFrame[] = [],
  decisions: readonly SavedDecision[] = []
): SavedTurns {
  const { runs } = structuredClone(kept)
  for (const { runId, leg, ticker, turn, outcome } of fresh) {
    const markets = ((runs[runId] ??= {})[leg ?? ""] ??= {})
    const turns = (markets[ticker] ??= {})
    turns[String(turn / 1_000)] = outcome
  }
  const heard = frames.map(
    ({ ts, lateMs, waitMs, clockGapMs }) =>
      [String(ts), [lateMs, waitMs, clockGapMs].map(Math.round)] as const
  )
  const made = decisions.map((one) => [nameOf(one), one] as const)
  return {
    runs,
    ...((kept.frames !== undefined || heard.length > 0) && {
      frames: { ...objectOf(kept.frames), ...Object.fromEntries(heard) },
    }),
    ...((kept.decisions !== undefined || made.length > 0) && {
      decisions: { ...objectOf(kept.decisions), ...Object.fromEntries(made) },
    }),
  }
}

/** What cannot be read is left out. */
function framesOf(saved: SavedTurns): HeardFrame[] {
  return Object.entries(objectOf(saved.frames)).flatMap(([moment, one]) => {
    const ts = Number(moment)
    if (!isMoment(ts) || !Array.isArray(one)) return []
    const [lateMs, waitMs, clockGapMs] = one as unknown[]
    return isMoment(lateMs) && isMoment(waitMs) && isInteger(clockGapMs)
      ? [{ ts, lateMs, waitMs, clockGapMs }]
      : []
  })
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

interface Span {
  fromTs: number
  toTs: number
}

/** The hours from `fromTs` until just before `toTs`, oldest first. A damaged one counts as one that nobody kept. */
async function readHours(
  store: DocumentStore,
  owner: BotOwner,
  { fromTs, toTs }: Span
): Promise<SavedTurns[]> {
  const hours: number[] = []
  for (let hour = hourOfTurn(fromTs); hour < toTs; hour += HOUR)
    hours.push(hour)
  const found: SavedTurns[] = []
  for (let at = 0; at < hours.length; at += AT_ONCE) {
    const read = await Promise.all(
      hours
        .slice(at, at + AT_ONCE)
        .map((hour) => turnHourOf(owner, hour).load(store))
    )
    for (const { value } of read) if (value) found.push(value)
  }
  return found
}

/**
 * The turns from `fromTs` until just before `toTs`, oldest hour first. A damaged hour
 * counts as one that nobody kept. Rejects when the store does not answer.
 */
export async function readTurns(
  store: DocumentStore,
  owner: BotOwner,
  span: Span
): Promise<RunTurn[]> {
  const hours = await readHours(store, owner, span)
  return hours
    .flatMap(listed)
    .filter(({ turn }) => turn >= span.fromTs && turn < span.toTs)
}

/** The samples of the same time, in the same way. */
export async function readFrames(
  store: DocumentStore,
  owner: BotOwner,
  span: Span
): Promise<HeardFrame[]> {
  const hours = await readHours(store, owner, span)
  return hours
    .flatMap(framesOf)
    .filter(({ ts }) => ts >= span.fromTs && ts < span.toTs)
}

const isDecision = shape<
  Pick<SavedDecision, "ts" | "runId" | "clientId" | "kind" | "reason">
>({
  ts: isMoment,
  runId: isText,
  clientId: isText,
  kind: oneOf({ buy: true, sell: true, cancel: true }),
  reason: isText,
})

/** What its rules with a pace saw when they sent or canceled an order, oldest first. What is damaged is left out. */
export async function readDecisions(
  store: DocumentStore,
  owner: BotOwner,
  span: Span
): Promise<SavedDecision[]> {
  const hours = await readHours(store, owner, span)
  return hours
    .flatMap(({ decisions }) => Object.values(objectOf(decisions)) as unknown[])
    .filter((one): one is SavedDecision => isDecision(one))
    .filter(({ ts }) => ts >= span.fromTs && ts < span.toTs)
    .sort((a, b) => a.ts - b.ts)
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
