/**
 * Reads what `check.ts`, `score.ts` and `delays.ts` work on, and nothing that may not be seen yet:
 *
 * - **Sealed markets** (`jobs/seal.ts`): no row, turn or order of one is counted anywhere, whoever asks. Only how long orders
 *   took is, as in `bot_delays`.
 * - **Bots under a blind test**: nothing at all is read of a bot that the list names, not even how many rows it has. Which
 *   ones they are is not public. So the list comes from outside, and without one nothing is read.
 */
import { isSaleSignal, type Side, type SignalEntry } from "@ktrader/core"
import { type ListedBot } from "@ktrader/core/bots/list"
import { skillDayOf } from "@ktrader/core/learning/skill"
import type { PredictionRow } from "@ktrader/core/records/prediction-row"
import {
  type BotOwner,
  type DocumentStore,
  ownerOfBot,
  type PredictionsRead,
  readBotList,
  readBotStatus,
  readPredictions,
  readSignals,
  readTurns,
  type Viewer,
  withoutRuns,
} from "@ktrader/db"
import { seriesOf } from "@ktrader/kalshi/coins"
import { closeOf } from "@ktrader/kalshi/tickers"

import { loadArchiveDay } from "../jobs/readers"
import { mayBeSealed } from "../jobs/seal"
import { type Decisions, LONGEST_TURN_MS } from "./check"

/** Lines of the signal log that are read at once. */
const PAGE = 1_000
/** An order can end this long after its signal. */
const LATE_MS = 24 * 3_600_000

export interface Span {
  fromTs: number
  toTs: number
}

/** `{"bots": ["b12345"]}`. Throws on any other form: a list that cannot be read may hide a bot. */
export function blindBots(saved: unknown): ReadonlySet<string> {
  const bots: unknown =
    typeof saved === "object" && saved !== null && "bots" in saved
      ? saved.bots
      : null
  if (!Array.isArray(bots) || !bots.every((id) => typeof id === "string"))
    throw new Error(
      'The list of bots under a blind test has to be {"bots": ["<id>", ...]}, with an empty list when there is none.'
    )
  return new Set(bots)
}

/** The bots on paper that may be looked at, or those of them that were asked for. */
export async function openBots(
  { store, viewer }: { store: DocumentStore; viewer: Viewer },
  blind: ReadonlySet<string>,
  asked: readonly string[] = []
): Promise<ListedBot[]> {
  const refused = asked.filter((id) => blind.has(id))
  if (refused.length > 0)
    throw new Error(
      `Nothing of ${refused.join(", ")} may be read before the blind test is.`
    )
  const list = await readBotList(store, viewer)
  if (!list) throw new Error("The list of the bots cannot be read.")
  for (const id of blind)
    if (!list.bots.some((bot) => bot.id === id))
      // A wrong name on the list leaves the right bot open.
      throw new Error(`There is no bot ${id}, which the blind list names.`)
  const paper = list.bots.filter(
    ({ id, side }) => side === "paper" && !blind.has(id)
  )
  const unknown = asked.filter((id) => !paper.some((bot) => bot.id === id))
  if (unknown.length > 0)
    throw new Error(`There is no bot on paper called ${unknown.join(", ")}.`)
  return asked.length === 0
    ? paper
    : paper.filter(({ id }) => asked.includes(id))
}

const mayReadTicker = (ticker: string): boolean =>
  !mayBeSealed(seriesOf(ticker), closeOf(ticker), "agent")

export interface BotAt {
  store: DocumentStore
  owner: BotOwner
  deletedRuns: readonly string[]
}

export const botAt = (
  { store, viewer }: { store: DocumentStore; viewer: Viewer },
  bot: ListedBot,
  deletedRuns: readonly string[]
): BotAt => ({ store, owner: ownerOfBot(viewer, bot), deletedRuns })

export const rowsOf = (
  { store, owner, deletedRuns }: BotAt,
  span: Span
): Promise<PredictionsRead> =>
  readPredictions(store, owner, {
    ...span,
    mayRead: ({ series, closeTs }) => !mayBeSealed(series, closeTs, "agent"),
    deletedRuns: new Set(deletedRuns),
  })

/** The lines of the signal log since a moment, oldest first. Those of a log that was put aside since are missing (`docs/bot.md`). */
export async function signalsSince(
  { store, owner, deletedRuns }: BotAt,
  sinceTs: number
): Promise<SignalEntry[]> {
  const status = await readBotStatus(store, owner)
  let from = (status?.signals.seq ?? 0) + 1
  const pages: SignalEntry[][] = []
  while (from > 1) {
    const to = from - 1
    from = Math.max(1, from - PAGE)
    const page = await readSignals(store, owner, from, to)
    pages.unshift(page)
    const [oldest] = page
    if (oldest && oldest.line.ts < sinceTs) break
  }
  return withoutRuns(pages.flat(), deletedRuns)
}

/** What the bot decided in the span, for `checkPredictions`. The last turns are left out: their rows can lie after the span. */
export async function decisionsOf(
  bot: BotAt,
  { fromTs, toTs }: Span
): Promise<Decisions> {
  const [turns, signals] = await Promise.all([
    readTurns(bot.store, bot.owner, { fromTs, toTs: toTs - LONGEST_TURN_MS }),
    signalsSince(bot, fromTs - LATE_MS),
  ])
  return {
    turns: turns.filter(
      ({ runId, ticker }) =>
        !bot.deletedRuns.includes(runId) && mayReadTicker(ticker)
    ),
    orders: signals.flatMap(({ line }) =>
      line.kind === "signal" &&
      line.order &&
      line.ts >= fromTs &&
      line.ts < toTs &&
      !isSaleSignal(line) &&
      mayReadTicker(line.ticker)
        ? line.order.clientId
        : []
    ),
  }
}

/** The official results of these rows' markets, out of the archive of finished days. */
export async function resultsOf(
  store: DocumentStore,
  rows: readonly PredictionRow[],
  now: number
): Promise<(row: PredictionRow) => Side | null> {
  const days = new Map(
    rows.map(({ series, closeTs }) => {
      const day = skillDayOf(closeTs)
      return [`${series}/${day}`, { series, day }]
    })
  )
  const found = new Map<string, Side>()
  for (const { series, day } of days.values()) {
    const saved = await loadArchiveDay(store, series, day, now, "agent")
    for (const { ticker, result, payout } of saved?.markets ?? [])
      if (result !== null && payout === undefined) found.set(ticker, result)
  }
  return ({ ticker }) => found.get(ticker) ?? null
}
