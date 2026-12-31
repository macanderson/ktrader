/**
 * Deleting a run of the bot: all of it, or nothing. There is no way to change or remove a
 * part of a run. A run on paper can go at any time that its bot is not in the middle of
 * it. A run on an exchange, with real money or on the demo exchange, can go once it has
 * ended (the owner's decision of 31 December 2026, "Run data" in `AGENTS.md`): Kalshi
 * keeps its own record of every order. The database holds to all of it, whoever asks:
 * `migrations/0012_deleted_runs.sql` and `0014_delete_ended_exchange_runs.sql`.
 *
 * What goes for good: the run, its orders, its fills and its profit curve. What stays is a
 * row that says there was such a run and when it was deleted, and its lines in the signal
 * log. That log is one chain of hashes over all runs, and a line cannot go without breaking
 * the proof for the others. So `withoutRuns` leaves those lines out. Whoever reads the
 * log to show it, to count or to train on it has to go through it. The bot also keeps what
 * each paper account had shown, and `withoutDeleted` is the same for that list.
 */
import type { SignalEntry } from "@ktrader/core"
import { botOfRun, isMoneyRunId } from "@ktrader/core/bots/run-id"
import type { EndedPaperRun } from "@ktrader/core/go-live/ended-paper-runs"
import { and, desc, eq } from "drizzle-orm"

import { type Db, sqlState } from "./client"
import { botRuns, deletedRuns } from "./schema"
import type { Viewer } from "./viewer"

export interface DeletedRun {
  runId: string
  startedTs: number
  endedTs: number | null
  deletedTs: number
}

/**
 * Deletes a whole run. False when there is no such run, or when it is on an exchange and
 * has not ended. The caller sees to it that the bot is not in the middle of a run on paper.
 */
export async function deleteWholeRun(
  db: Db,
  { userId }: Viewer,
  runId: string
): Promise<boolean> {
  const find = async () => {
    const [run] = await db
      .select({
        mode: botRuns.mode,
        startedTs: botRuns.startedTs,
        endedTs: botRuns.endedTs,
      })
      .from(botRuns)
      .where(and(eq(botRuns.userId, userId), eq(botRuns.id, runId)))
    return run
  }
  const run = await find()
  if (!run || (run.mode !== "paper" && run.endedTs === null)) return false
  // The database fills in the account and the times, and takes the run with it.
  const { startedTs } = run
  try {
    await db
      .insert(deletedRuns)
      .values({ userId, runId, startedTs, deletedTs: startedTs })
  } catch (error) {
    // The database refuses a run that is not there. Another request took it since the look above.
    if (sqlState(error) === "23001" && !(await find())) return false
    throw error
  }
  return true
}

/** The newest delete first. None in a database from before migration 0012. */
export async function listDeletedRuns(
  db: Db,
  { userId }: Viewer
): Promise<DeletedRun[]> {
  return db
    .select({
      runId: deletedRuns.runId,
      startedTs: deletedRuns.startedTs,
      endedTs: deletedRuns.endedTs,
      deletedTs: deletedRuns.deletedTs,
    })
    .from(deletedRuns)
    .where(eq(deletedRuns.userId, userId))
    .orderBy(desc(deletedRuns.deletedTs), desc(deletedRuns.runId))
    .catch((error: unknown) => {
      if (sqlState(error) === "42P01") return []
      throw error
    })
}

/** The id of an order begins with its run. One that sells what is held has an x behind the run. */
export const isOrderOf = (clientId: string, runId: string): boolean =>
  clientId.startsWith(`${runId}-`) || clientId.startsWith(`${runId}x-`)

/**
 * The lines that belong to none of these runs. A line about a signal names it by its
 * number, so `entries` has to begin early enough to have the signals its lines are about:
 * a price is noted up to five minutes after its signal, and an order can end much later,
 * but that line also has the id of its order.
 */
export function withoutRuns(
  entries: readonly SignalEntry[],
  runIds: readonly string[]
): SignalEntry[] {
  const gone = new Set<number>()
  return entries.filter(({ seq, line }) => {
    const isGone =
      "runId" in line
        ? runIds.includes(line.runId)
        : gone.has(line.signal) ||
          ("clientId" in line &&
            runIds.some((runId) => isOrderOf(line.clientId, runId)))
    if (isGone) gone.add(seq)
    return !isGone
  })
}

/**
 * The ended paper accounts of the bot `botId` that no deleted run was a part of. The runs
 * may be of all bots: only its own count. One account can have had
 * several runs, after a pause or a restart. Its totals and verdicts are of all of them
 * together and cannot be worked out again without one, so the whole entry goes.
 */
export function withoutDeleted(
  ended: readonly EndedPaperRun[],
  deleted: readonly Pick<DeletedRun, "runId" | "startedTs">[],
  botId: string
): EndedPaperRun[] {
  // Oldest first: until the old account has ended, a run that starts is still of that one.
  const spoiled = new Set(
    deleted
      // A run with real money was of no paper account.
      .filter(
        ({ runId }) =>
          !isMoneyRunId(runId) &&
          botOfRun({ id: runId, mode: "paper" }) === botId
      )
      .map(({ startedTs }) =>
        ended.find(
          (one) => startedTs >= one.openedTs && startedTs < one.endedTs
        )
      )
  )
  return ended.filter((one) => !spoiled.has(one))
}
