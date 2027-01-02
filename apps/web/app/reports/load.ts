/**
 * The statement of a tenant's account at Kalshi for a choice of days: reads the ledger
 * (`ledger.ts`), keeps it for a minute, and lets `statementOf` of the core count.
 *
 * The ledger is the same for every choice, so a change of the days or of an option asks
 * Kalshi nothing while the minute lasts. It is kept in this process alone, for each tenant.
 */
import { newYorkDay } from "@ktrader/core"
import { statementOf } from "@ktrader/core/records/statement"
import type { AccountLedger } from "@ktrader/core/records/statement-cash"
import { isSuperUser, tenantOf } from "@ktrader/db"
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
  /** The read key of `viewer`'s tenant: `readKeyOf` of `server/read-key.ts`. */
  key: () => Promise<ReadKey>
  /** A ledger to show in place of the account's, for a browser test. */
  sample?: AccountLedger
}

type Read =
  | { ledger: AccountLedger; readTs: number }
  | { state: "no_key"; problem: string }

/** By tenant: a ledger is never shown to another. */
const kept = new Map<string, { ts: number; read: Promise<Read> }>()

/** For tests: the next reading asks Kalshi again. */
export const forgetLedger = (): void => kept.clear()

const NOT_CONNECTED =
  "Your account at Kalshi is not connected to ktrader, so there is no statement of it."

async function readNow({
  viewer,
  openDb,
  now,
  key,
}: StatementTools): Promise<Read> {
  const found = await key()
  // What `openAccount` says then is for whoever sets the keys of this deployment.
  if (!found.credentials && !isSuperUser(viewer))
    return { state: "no_key", problem: NOT_CONNECTED }
  const account = openAccount(found, process.env)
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
  const tenant = tenantOf(viewer)
  for (const [whose, { ts }] of kept)
    if (now() - ts >= KEPT_MS) kept.delete(whose)
  const last = kept.get(tenant)
  if (last) return last.read
  const read = readNow(tools)
  kept.set(tenant, { ts: now(), read })
  // A reading that failed or found no key is not kept: the next one tries again.
  const forget = (): void => {
    if (kept.get(tenant)?.read === read) kept.delete(tenant)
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
