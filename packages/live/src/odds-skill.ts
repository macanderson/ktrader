/**
 * How good ktrader's odds were, day by day and by the 21 slices of `@ktrader/core/learning/skill`: a document for each
 * whole UTC day, `skill/<version of the odds>/<yyyy-mm-dd>.json`. `jobs/odds-skill.ts` writes them from the
 * journal, and the odds page of the Lab and `lab_read` show them.
 *
 * No document has anything of a sealed market, whoever asks later: the job leaves those out for everybody.
 */
import {
  skillBoard,
  type SkillDaySums,
  type SkillLine,
} from "@ktrader/core/learning/skill"
import { ENGINE_VERSION } from "@ktrader/core/pricing/engine-version"
import { jsonDocument } from "@ktrader/db"
import type { DocumentStore, JsonDocument } from "@ktrader/db"
import { isBoolean, isCount, isId, shape } from "@ktrader/db/check"

import { SEALED_AFTER } from "./jobs/seal"

const DAY = 86_400_000
/** How many whole days the board is about. */
export const SKILL_DAYS = 28

export interface SkillDay {
  /** "2026-12-31". */
  day: string
  sums: SkillDaySums
  /** Events without a result that were waited for long enough, as those that Kalshi settled between yes and no. They are in no sum. */
  unsettled: number
  /** Whether sealed markets were left out. The day is then made again once the seal is lifted. */
  withoutSealed: boolean
}

const isSkillDay = shape<SkillDay>({
  day: isId,
  sums: (value): value is SkillDaySums =>
    typeof value === "object" && value !== null,
  unsettled: isCount,
  withoutSealed: isBoolean,
})

export const skillDocument = (day: string): JsonDocument<SkillDay> =>
  jsonDocument(`skill/${ENGINE_VERSION}/${day}.json`, (saved) =>
    isSkillDay(saved) ? saved : null
  )

/** The newest whole UTC days before `now`, the newest first. */
export const wholeDays = (now: number, count: number): string[] =>
  Array.from({ length: count }, (_, n) =>
    new Date(now - (n + 1) * DAY).toISOString().slice(0, 10)
  )

export interface SkillRead {
  /** Everything first, and then the 21 slices. */
  lines: SkillLine[]
  /** Which odds these are. Those of another version are never in the same numbers. */
  version: string
  /** The first and the last day with a result, and how many there are between them. Null while there is none. */
  days: { from: string; to: string; count: number } | null
  unsettled: number
  /**
   * Markets on Bitcoin's price of 15 minutes or less that closed after this moment are in none of the numbers, whoever reads
   * them. Null when none of the days had to leave any out. A page has to say so, or "BTC" would read as all of Bitcoin.
   */
  sealedAfter: number | null
}

/** The newest `SKILL_DAYS` whole days that were scored. */
export async function readSkill(
  store: DocumentStore,
  now: number
): Promise<SkillRead> {
  const saved = await Promise.all(
    wholeDays(now, SKILL_DAYS).map((day) => skillDocument(day).load(store))
  )
  const days = saved
    .flatMap(({ value }) => value ?? [])
    .filter(({ sums }) => Object.keys(sums).length > 0)
  const [to, from] = [days[0], days.at(-1)]
  return {
    lines: skillBoard(days),
    version: ENGINE_VERSION,
    days:
      from && to ? { from: from.day, to: to.day, count: days.length } : null,
    unsettled: days.reduce((sum, one) => sum + one.unsettled, 0),
    sealedAfter: days.some(
      ({ day, withoutSealed }) =>
        withoutSealed && Date.parse(day) >= SEALED_AFTER
    )
      ? SEALED_AFTER
      : null,
  }
}
