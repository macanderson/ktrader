/**
 * The statements job: reads what is new in the account at Kalshi of each tenant, with that
 * tenant's own key, and keeps it (`@ktrader/db/statement-kept`). Kalshi takes old rows out of its
 * lists, and the balance of a moment is nowhere but here. It only reads at Kalshi.
 *
 * Each tenant is read by itself: an account that does not answer stops no other, and the run
 * then says how many were not read, never whose.
 */
import { type Db, tenantStorage, type Viewer } from "@ktrader/db"
import { keepHistory, readKeptHistory } from "@ktrader/db/statement-kept"
import { listBookedFills } from "@ktrader/db/statement-rows"
import type { ReadOnlyRest } from "@ktrader/kalshi/account-record"
import type { KalshiRest } from "@ktrader/kalshi/rest"
import {
  type JobReport,
  type JobTools,
  reportOf,
} from "@ktrader/live/jobs/report"

import { readHistory } from "../app/reports/ledger"
import { logError } from "./log"

export interface StatementsTools extends JobTools {
  openDb: () => Promise<Db | null>
  /** One of each tenant, and what could not be found out about who there is. */
  tenants: () => Promise<{ viewers: readonly Viewer[]; problem: string | null }>
  /** The account of a tenant, signed with its own key. Null without a key. */
  accountOf: (
    viewer: Viewer
  ) => Promise<{ rest: ReadOnlyRest } | { problem: string } | null>
  /** Kalshi's public markets. It holds no key. */
  rest: Pick<KalshiRest, "markets">
}

export interface StatementsDid {
  state: "done" | "no_database"
  /** Accounts that were read and kept. */
  read: number
  /** Tenants that have connected no account. */
  withoutKey: number
  /** Accounts with a key that could not be read. */
  notRead: number
  /** Lists that Kalshi did not give, each once. */
  problems: string[]
}

export async function runStatements(
  tools: StatementsTools
): Promise<JobReport<StatementsDid>> {
  const { store, clock, signal } = tools
  const startedTs = clock.now()
  const did: StatementsDid = {
    ...{ state: "done", read: 0, withoutKey: 0, notRead: 0, problems: [] },
  }
  const db = await tools.openDb()
  // Without it a fill would be kept without who placed it.
  if (!db)
    return reportOf("statements", tools, startedTs, {
      did: { ...did, state: "no_database" },
      ...{ left: null, missing: ["database"] },
    })
  const problems = new Set<string>()
  const { viewers, problem } = await tools.tenants()
  if (problem !== null) problems.add(problem)
  for (const viewer of viewers) {
    try {
      const account = await tools.accountOf(viewer)
      if (account === null) {
        did.withoutKey += 1
        continue
      }
      if ("problem" in account) throw new Error(account.problem)
      // The job's own handle sees no row of a member: row-level security keeps them to the tenant.
      const own = tenantStorage(viewer, {
        store,
        openDb: () => Promise.resolve(db),
      })
      const [kept, booked] = await Promise.all([
        readKeptHistory(own.store, viewer),
        listBookedFills((await own.openDb()) ?? db, viewer, "live"),
      ])
      const orders = new Set(booked.fills.map(({ orderId }) => orderId))
      const { fresh, unread } = await readHistory({
        account: account.rest,
        rest: tools.rest,
        bookedOrders: () => Promise.resolve(orders),
        kept,
        now: clock.now(),
        ...(signal && { signal }),
      })
      await keepHistory(own.store, viewer, fresh)
      for (const { list, problem: why } of unread)
        problems.add(`${list}: ${why}.`)
      did.read += 1
    } catch (error) {
      logError("keeping the history of an account", error)
      did.notRead += 1
    }
  }
  did.problems = [...problems]
  return reportOf("statements", tools, startedTs, {
    ...{ did, left: null },
    failed:
      did.notRead === 0
        ? null
        : `${did.notRead} of ${did.read + did.notRead} accounts at Kalshi could not be read and kept. The next run tries again.`,
  })
}
