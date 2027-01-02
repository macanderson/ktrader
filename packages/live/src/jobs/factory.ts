/**
 * The loop of the factory, on a timer: takes tickets back from workers that died, wakes what slept, asks for the work
 * that is missing, and says when it stands still. No model is in it, and what it decides is in
 * `@ktrader/core/factory/loop`.
 *
 * It hands out nothing by itself: workers ask for a ticket (`factory_take`). And it never starts, stops or changes a
 * bot. It writes to the ledger of the factory and below `factory/` in the document store, and to nothing else:
 * `factory.test.ts` holds it to that.
 */
import { idleOf, stepOf } from "@ktrader/core/factory/loop"
import { BOOK } from "@ktrader/core/factory/settings"
import type { Db } from "@ktrader/db"
import {
  addToLedger,
  NO_FACTORY_LEDGER,
  readFactory,
} from "@ktrader/db/factory-ledger"

import { copyLedger } from "../factory-loop/copies"
import { factoryStatus, readFactorySettings } from "../factory-loop/settings"
import { reportOf } from "./report"
import type { JobReport, JobTools } from "./report"

export interface FactoryDid {
  state: "off" | "no_database" | "no_ledger" | "ran"
  /** The things that got a new row, with their new state: "test:idea-1 waiting". */
  changed: string[]
  /** The days of which a copy was made. */
  copied: string[]
  /** What is wrong with the factory as a whole. The health check says it too. */
  problems: string[]
}

/** Workers write meanwhile. A step that one of them came before is worked out again. */
const TRIES = 5

export async function runFactory(
  tools: JobTools & { openDb: () => Promise<Db | null> }
): Promise<JobReport<FactoryDid>> {
  const { store, clock, openDb } = tools
  const startedTs = clock.now()
  const did: FactoryDid = {
    ...{ state: "ran", changed: [], copied: [], problems: [] },
  }
  const end = (
    changes: Partial<FactoryDid>,
    rest: Partial<Parameters<typeof reportOf>[3]> = {}
  ): JobReport<FactoryDid> =>
    reportOf("factory", tools, startedTs, {
      ...{ left: null, ...rest },
      did: { ...did, ...changes },
    })

  const settings = await readFactorySettings(store)
  if (!settings.isOn) return end({ state: "off" })
  const db = await openDb()
  if (!db) return end({ state: "no_database" }, { missing: ["database"] })

  // First of all: nothing is built on a ledger that is not the one that was written.
  const copies = await copyLedger(store, db, startedTs)
  if (copies === NO_FACTORY_LEDGER)
    return end(
      { state: "no_ledger" },
      {
        failed:
          "The database has no ledger of the factory yet. Update the backend: that runs its migration.",
      }
    )
  did.copied = copies.days
  if (copies.problem !== null)
    return end({ problems: [copies.problem] }, { failed: copies.problem })

  for (let attempt = 1; attempt <= TRIES; attempt++) {
    const now = clock.now()
    const view = await readFactory(db, now)
    if (view === NO_FACTORY_LEDGER) break
    const steps = stepOf(view, BOOK, now)
    const added = await addToLedger(db, steps, now)
    if (added === NO_FACTORY_LEDGER || !added.added) continue
    did.changed = added.rows.map(({ id, state }) => `${id} ${state}`)
    did.problems = idleOf(view, settings.sinceTs, now)
    await factoryStatus.save(store, { ts: now, problems: did.problems })
    return end({})
  }
  return end(
    {},
    { failed: "Others wrote to the ledger each time that this run wanted to." }
  )
}
