/**
 * Scores ktrader's odds against Kalshi's price, one whole UTC day after the other, by the 21 slices of
 * `@ktrader/core/learning/skill`. `../odds-skill.ts` has what it writes and who reads it.
 *
 * The rows are those of the journal: the odds of every contract once a minute, as they were written down before the
 * result. Each counts that had odds of our own and a real price of Kalshi's.
 *
 * - **Whole days.** A day is scored once every event has its result, and after `PATIENCE_MS` without those that still have none.
 * - **Once.** A day that was scored stays. It is made again only when the seal that it was made under is lifted.
 * - **Sealed markets** are left out, for everybody and whatever the pages may show: nothing that was worked out from
 *   one may be written down where an agent could come across it. `seal.ts` says which.
 */
import {
  skillDay,
  skillDayOf,
  type SkillRow,
} from "@ktrader/core/learning/skill"
import { livelinessOf } from "@ktrader/core/learning/features"
import { ENGINE_VERSION } from "@ktrader/core/pricing/engine-version"
import {
  type Db,
  type DocumentStore,
  type JournalEntry,
  listPredictions,
  updateDocument,
} from "@ktrader/db"
import { coinOfTicker } from "@ktrader/kalshi/coins"

import {
  SKILL_DAYS,
  type SkillDay,
  skillDocument,
  wholeDays,
} from "../odds-skill"
import { sentenceOf } from "./learn"
import type { JobReport, JobTools } from "./report"
import { reportOf } from "./report"
import { isSealedFor, mayBeSealed, sealedFor } from "./seal"

const HOUR = 3_600_000
const DAY = 24 * HOUR
/** Results come within minutes, and in Kalshi's weekly maintenance within hours. The journal is copied every quarter of an hour. */
const SETTLED_MS = 3 * HOUR
/** An event without a result for so long gets none that counts. */
const PATIENCE_MS = 3 * DAY
/** Contracts that are followed open at most this long before they close. */
const LONGEST_MS = 3 * HOUR
const PAGE = 5_000
/** To save a day and to answer. */
const RESERVE_MS = 10_000

export interface OddsSkillRequest extends JobTools {
  openDb: () => Promise<Db | null>
}

export interface OddsSkillDid {
  state: "up_to_date" | "behind" | "no_file_storage" | "no_database" | "failed"
  /** The days that were scored in this run: "2026-12-31". */
  scored: string[]
  /** Days whose results are not all in. */
  waiting: string[]
  problem: string | null
}

export async function runOddsSkill(
  request: OddsSkillRequest
): Promise<JobReport<OddsSkillDid>> {
  const { store, clock } = request
  const startedTs = clock.now()
  const did: OddsSkillDid = {
    ...{ state: "up_to_date", scored: [], waiting: [], problem: null },
  }
  const done = (left: string | null = null) =>
    reportOf("odds-skill", request, startedTs, {
      ...{ did, left, failed: did.problem },
      missing: did.state === "no_database" ? ["database"] : [],
    })
  if (store.kind === "memory") {
    did.state = "no_file_storage"
    return done("The scores need file storage. Nothing was read.")
  }
  try {
    const db = await request.openDb()
    if (!db) {
      did.state = "no_database"
      return done("There is no database to read the journal from.")
    }
    const endTs = request.deadline - RESERVE_MS
    // The newest first: a new day is worth more than an old one.
    for (const day of wholeDays(startedTs, SKILL_DAYS)) {
      if (startedTs < Date.parse(day) + DAY + SETTLED_MS) continue
      const { value } = await skillDocument(day).load(store)
      if (value && !(value.withoutSealed && !isSealedFor("agent"))) continue
      const found = await rowsOf(db, store, day, () => clock.now() >= endTs)
      if (!found) {
        did.state = "behind"
        return done(
          `The time was up before ${day} was read. A later run goes on.`
        )
      }
      if (
        found.unsettled > 0 &&
        startedTs < Date.parse(day) + DAY + PATIENCE_MS
      ) {
        did.waiting.push(day)
        continue
      }
      const scored: SkillDay = {
        ...{ day, sums: skillDay(found.rows), unsettled: found.unsettled },
        withoutSealed: isSealedFor("agent"),
      }
      await updateDocument(store, skillDocument(day), () => scored)
      did.scored.push(day)
    }
  } catch (error) {
    did.state = "failed"
    did.problem = `The odds could not be scored. ${sentenceOf(error)}`
  }
  return done(
    did.waiting.length > 0
      ? `Results are still missing of ${did.waiting.join(", ")}.`
      : null
  )
}

interface DayRows {
  rows: SkillRow[]
  /** Events of which no result is known. */
  unsettled: number
}

/** What the journal has of the contracts that closed on this day. Null when `isOver` before all of it was read. */
async function rowsOf(
  db: Db,
  store: DocumentStore,
  day: string,
  isOver: () => boolean
): Promise<DayRows | null> {
  const from = Date.parse(day)
  const rows: SkillRow[] = []
  const unsettled = new Set<string>()
  let cursor: string | null = null
  do {
    if (isOver()) return null
    const page = await listPredictions(db, store, {
      ...{ cursor, limit: PAGE, from: from - LONGEST_MS, to: from + DAY },
      leftOut: sealedFor("agent"),
    })
    for (const { prediction, outcome } of page.rows) {
      const { seriesTicker, closeTs, modelVersion } = prediction
      if (
        skillDayOf(closeTs) !== day ||
        modelVersion !== ENGINE_VERSION ||
        // The query goes by the series that the app knows. This goes by the name of any.
        mayBeSealed(seriesTicker, closeTs, "agent")
      )
        continue
      const row = rowOf(prediction)
      if (!row) continue
      // A result from before the close is none, as in `joinOutcomes`.
      if (outcome && outcome.settledTs >= closeTs)
        rows.push({ ...row, won: outcome.result === "yes" ? 1 : 0 })
      else unsettled.add(prediction.eventTicker)
    }
    cursor = page.next
  } while (cursor !== null)
  return { rows, unsettled: unsettled.size }
}

/** Null where the two cannot be compared: without odds of our own, or without a real price. */
function rowOf({
  eventTicker,
  seriesTicker,
  closeTs,
  ts,
  model,
  market,
  blended,
  features,
  featureVersion,
}: JournalEntry["prediction"]): Omit<SkillRow, "won"> | null {
  if (model === null || blended === null || market === null) return null
  return {
    ...{ event: eventTicker, closeTs, ts, ours: blended, kalshi: market },
    coin: coinOfTicker(seriesTicker)?.id ?? null,
    liveliness: livelinessOf(features, featureVersion),
  }
}
