/**
 * The statement of the owner's account at Kalshi for a choice of days: reads the ledger
 * (`ledger.ts`), keeps it for a minute, and lets `statementOf` of the core count.
 *
 * The ledger is the same for every choice, so a change of the days or of an option asks
 * Kalshi nothing while the minute lasts. It is kept in this process alone.
 */
import { newYorkDay } from "@ktrader/core"
import { statementOf } from "@ktrader/core/records/statement"
import type { AccountLedger } from "@ktrader/core/records/statement-cash"
import type { Db, Viewer } from "@ktrader/db"
import { listBookedOrders } from "@ktrader/db/books-check"
import { openAccount } from "@ktrader/live/jobs/books-account"
import { quickRest } from "@ktrader/live/jobs/kalshi"
import type { ReadKey } from "@ktrader/live/open-hub"

import { logError } from "@/server/log"

import type { StatementAnswer, StatementAsk } from "./api"
import { readLedger } from "./ledger"

/** How long a ledger is kept. A fill shows on the page a minute late at most. */
const KEPT_MS = 60_000

/** For the results. It holds no key, and one is enough for the process. */
const publicRest = quickRest()

export interface StatementTools {
  viewer: Viewer
  /** The database, or null when none is connected. */
  openDb: () => Promise<Db | null>
  now: () => number
  /** The read key of this deployment. */
  readKey: () => Promise<ReadKey>
  /** A ledger to show in place of the account's, for a browser test. */
  sample?: AccountLedger
}

type Read =
  | { ledger: AccountLedger; readTs: number }
  | { state: "no_key"; problem: string }

let kept: { userId: string; ts: number; read: Promise<Read> } | null = null

/** For tests: the next reading asks Kalshi again. */
export const forgetLedger = (): void => void (kept = null)

async function readNow({
  viewer,
  openDb,
  now,
  readKey,
}: StatementTools): Promise<Read> {
  const account = openAccount(await readKey(), process.env)
  if ("problem" in account) return { state: "no_key", problem: account.problem }
  const ledger = await readLedger({
    account: account.rest,
    rest: publicRest,
    async bookedOrders() {
      const db = await openDb().catch(() => null)
      if (!db) return null
      const orders = await listBookedOrders(db, viewer, "live", 0)
      return new Set(orders.map(({ orderId }) => orderId))
    },
  })
  return { ledger, readTs: now() }
}

function readKept(tools: StatementTools): Promise<Read> {
  const { viewer, now, sample } = tools
  if (sample) return Promise.resolve({ ledger: sample, readTs: now() })
  if (kept?.userId === viewer.userId && now() - kept.ts < KEPT_MS)
    return kept.read
  const read = readNow(tools)
  kept = { userId: viewer.userId, ts: now(), read }
  // A reading that failed or found no key is not kept: the next one tries again.
  const forget = (): void => {
    if (kept?.read === read) kept = null
  }
  read.then((found) => "state" in found && forget(), forget)
  return read
}

const UNREACHABLE =
  "Kalshi did not answer, so there is no statement right now. Try again in a minute."

export async function readStatement(
  tools: StatementTools,
  { from, to, manual, balances }: StatementAsk
): Promise<StatementAnswer> {
  const today = newYorkDay(tools.now())
  let read: Read
  try {
    read = await readKept(tools)
  } catch (error) {
    logError("reading the account's ledger at Kalshi", error)
    return { state: "unreachable", problem: UNREACHABLE }
  }
  if ("state" in read) return read
  const last = to === null || to > today ? today : to
  return {
    state: "ready",
    statement: statementOf(read.ledger, {
      from: from !== null && from > last ? last : from,
      to: last,
      manual,
      balances,
    }),
    today,
    readTs: read.readTs,
  }
}
