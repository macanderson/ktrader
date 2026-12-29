/**
 * The bot's state document as the trader works on it.
 *
 * `BotSaved` in `@ktrader/db` says what every state document holds. What this
 * file adds is optional there: a reader that does not know it leaves it alone,
 * and a document without it, written by an older bot, still loads.
 */
import type { EquityPoint, Fill, Order, RiskLimits } from "@ktrader/core"
import type { BotHistory, BotSaved, SavedRun } from "@ktrader/db"

export type RunRow = BotHistory["run"]

/** A run as this bot starts it. */
export interface TradedRun extends SavedRun {
  /** The limits it started with. Changes that the owner makes later do not change them. */
  limits?: RiskLimits
  /** `behaviourChecksum` of the rule at the start. It notices more than `checksum` does. */
  behaviour?: string
}

/** An earlier run that the history has not heard the last of. */
export interface PastRun {
  row: RunRow
  /** True once the history has this row. Then it is kept for late news about its orders. */
  isSaved: boolean
}

/** A row that waits for the history, with the run it belongs to. */
type OfRun<T> = T & { runId: string }

/** The signal log held a line that this bot did not write, so a new log has to begin. */
export interface SignalBreak {
  ts: number
  /** One sentence. */
  why: string
}

export interface Books extends Omit<BotSaved, "run" | "unsaved"> {
  run: TradedRun | null
  unsaved: { orders: OfRun<Order>[]; fills: OfRun<Fill>[] }
  pastRuns: PastRun[]
  /** Points of the profit curve that wait for the history. */
  equity: OfRun<EquityPoint>[]
  /** Set until the lines of the old signal log are put aside. */
  signalBreak: SignalBreak | null
  /** `openedTs` of the money settings that the paper account was opened with. 0 for the account there was before the owner could ask for one. */
  paperOpenedTs: number
}

/** Which of these runs an order id belongs to. An order that sells what a stopped run held has an x after the run's id. */
export const runIdOf = (
  clientId: string,
  runIds: readonly string[]
): string | null =>
  runIds.find(
    (id) => clientId.startsWith(`${id}-`) || clientId.startsWith(`${id}x-`)
  ) ?? null

type Unread = Record<
  "pastRuns" | "equity" | "signalBreak" | "paperOpenedTs",
  unknown
>

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const isPastRun = (value: unknown): value is PastRun =>
  isRecord(value) &&
  typeof value.isSaved === "boolean" &&
  isRecord(value.row) &&
  typeof value.row.id === "string" &&
  typeof value.row.startedTs === "number"

const isPoint = (value: unknown): value is OfRun<EquityPoint> =>
  isRecord(value) &&
  typeof value.runId === "string" &&
  typeof value.ts === "number" &&
  typeof value.pnl === "number"

const isSignalBreak = (value: unknown): value is SignalBreak =>
  isRecord(value) &&
  typeof value.ts === "number" &&
  typeof value.why === "string"

const listOf = <T>(value: unknown, is: (one: unknown) => one is T): T[] =>
  Array.isArray(value) ? value.filter(is) : []

/**
 * A state document as it was read, with everything the trader needs. A row that
 * an older bot saved names no run; its order's id does. One that belongs to no
 * run in the document cannot be saved anywhere: it is counted in `lost`.
 */
export function booksOf(saved: BotSaved): { books: Books; lost: number } {
  const more = saved as BotSaved & Partial<Unread>
  const pastRuns = listOf(more.pastRuns, isPastRun)
  const runIds = pastRuns.map(({ row }) => row.id)
  if (saved.run) runIds.unshift(saved.run.id)
  const known = <T extends { clientId: string; runId?: unknown }>(
    rows: readonly T[]
  ): OfRun<T>[] =>
    rows.flatMap((row) => {
      const runId =
        typeof row.runId === "string" && runIds.includes(row.runId)
          ? row.runId
          : runIdOf(row.clientId, runIds)
      return runId === null ? [] : [{ ...row, runId }]
    })
  const { orders, fills } = saved.unsaved
  const unsaved = { orders: known(orders), fills: known(fills) }
  return {
    books: {
      ...saved,
      unsaved,
      pastRuns,
      equity: listOf(more.equity, isPoint).filter(({ runId }) =>
        runIds.includes(runId)
      ),
      signalBreak: isSignalBreak(more.signalBreak) ? more.signalBreak : null,
      paperOpenedTs:
        typeof more.paperOpenedTs === "number" ? more.paperOpenedTs : 0,
    },
    lost:
      orders.length +
      fills.length -
      unsaved.orders.length -
      unsaved.fills.length,
  }
}

/** The account that a run traded with. A change of mode puts it aside while the run is still the last one. */
export const accountOf = (
  { mode, account, shelved }: Pick<BotSaved, "mode" | "account" | "shelved">,
  run: Pick<SavedRun, "mode">
): BotSaved["account"] =>
  run.mode === mode ? account : (shelved[run.mode] ?? account)

/**
 * The earlier runs that are still of use: not saved yet, with rows that wait, or
 * with an order that may still be heard of. The last run stays until the next one
 * starts: its row is final, and nothing may work it out again from other books.
 */
export const usefulRuns = ({
  run,
  pastRuns,
  unsaved,
  equity,
  ledger,
}: Pick<
  Books,
  "run" | "pastRuns" | "unsaved" | "equity" | "ledger"
>): PastRun[] => {
  const waiting = new Set(
    [...unsaved.orders, ...unsaved.fills, ...equity].map(({ runId }) => runId)
  )
  return pastRuns.filter(
    ({ row: { id }, isSaved }) =>
      !isSaved ||
      id === run?.id ||
      waiting.has(id) ||
      Object.keys(ledger).some((clientId) => runIdOf(clientId, [id]) !== null)
  )
}
