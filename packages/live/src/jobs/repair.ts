/**
 * Finds contracts that got a prediction and never a result, and has the minute
 * job ask Kalshi about them once more.
 *
 * The minute job stops waiting some hours after Kalshi first had no result. A
 * result can still come later, and one can be lost on its way into the journal.
 * So a day after a contract closed this job looks whether its result is in the
 * database. What is missing goes back on the minute job's list, which looks up the
 * result, the average and the trades as it does for any other contract.
 *
 * "jobs/repair.json" remembers how far it has looked, so every contract gets one
 * more chance and not one a day for ever.
 */
import type { Db } from "@ktrader/db"
import { jsonDocument, updateDocument } from "@ktrader/db"
import { isMoment, shape } from "@ktrader/db/check"
import { listUnresolved, oldestUncopied } from "@ktrader/db/journal"

import { sentenceOf } from "./learn"
import type { JobReport, JobTools } from "./report"
import { reportOf } from "./report"
import { followAgain } from "./results"

const SECOND = 1_000
const DAY = 24 * 60 * 60 * SECOND
/** By then the minute job has either found a result or given up. */
const AFTER_MS = DAY
/** Kalshi's quick endpoints reach back 45 to 57 days. */
const DAYS_BACK = 45
/** The predictions of this stretch are read at once: some 150,000 rows. */
const STEP_MS = DAY
/** Another stretch only starts with this much time left. */
const STEP_NEEDS_MS = 20 * SECOND
/** Contracts for one run. The minute job has half a minute for its list, and the newest results are on it too. */
const MOST_AT_ONCE = 1_000

/** "jobs/repair.json" */
interface RepairState {
  /** Every contract that closed by then has been looked at. */
  through: number
}
const isState = shape<RepairState>({ through: isMoment })
const document = jsonDocument<RepairState>("jobs/repair.json", (saved) =>
  isState(saved) ? saved : null
)

export interface RepairRequest extends JobTools {
  /** The permanent journal. Null when there is none. */
  openDb: () => Promise<Db | null>
}

export interface RepairDid {
  state: "up_to_date" | "behind" | "no_file_storage" | "no_database"
  /** Every contract that closed by then has been looked at. Null when none was. */
  through: number | null
  /** What went back on the minute job's list. */
  events: number
  contracts: number
  problem: string | null
}

export async function runRepair(
  request: RepairRequest
): Promise<JobReport<RepairDid>> {
  const { store, clock, signal } = request
  const startedTs = clock.now()
  const did: RepairDid = {
    state: "up_to_date",
    through: null,
    events: 0,
    contracts: 0,
    problem: null,
  }
  const done = (left: string | null = null) =>
    reportOf("repair", request, startedTs, {
      did,
      left,
      missing: did.state === "no_database" ? ["database"] : [],
      failed:
        did.problem === null
          ? null
          : `Missing results could not be looked for. ${did.problem}`,
    })
  if (store.kind === "memory") {
    did.state = "no_file_storage"
    return done("The repair needs file storage. Nothing was read.")
  }

  try {
    const { value } = await document.load(store)
    let through = value?.through ?? startedTs - DAYS_BACK * DAY
    did.through = through
    // Predictions that still wait to be copied are not in the database yet: they would be passed over.
    const oldest = await oldestUncopied(store)
    const newest = Math.min(startedTs - AFTER_MS, oldest ?? Infinity)
    if (through >= newest) return done()

    const db = await request.openDb()
    if (!db) {
      did.state = "no_database"
      return done("There is no database to look for missing results in.")
    }
    while (through < newest) {
      if (
        signal?.aborted ||
        did.contracts >= MOST_AT_ONCE ||
        request.deadline - clock.now() < STEP_NEEDS_MS
      ) {
        did.state = "behind"
        break
      }
      const page = await listUnresolved(
        db,
        through,
        Math.min(newest, through + STEP_MS)
      )
      await followAgain(store, page.events, clock.now())
      did.events += page.events.length
      did.contracts += page.events.reduce(
        (total, { tickers }) => total + tickers.length,
        0
      )
      through = page.through
      await updateDocument(store, document, (saved) => ({
        through: Math.max(through, saved?.through ?? 0),
      }))
      did.through = through
    }
  } catch (error) {
    did.state = "behind"
    did.problem = sentenceOf(error)
  }
  return done(
    did.state === "behind"
      ? "There are older predictions left to look at. The next run carries on."
      : null
  )
}
