/**
 * Scores the rows of the log as `jobs/odds-skill.ts` scores the journal: against Kalshi's price at the same moment, by
 * whole UTC days, settled events and the 21 slices. Each model and version by itself, because other odds are other odds.
 */
import type { Side } from "@ktrader/core"
import {
  skillBoard,
  skillDay,
  skillDayOf,
  type SkillLine,
  type SkillRow,
} from "@ktrader/core/learning/skill"
import type { PredictionRow } from "@ktrader/core/records/prediction-row"
import { factsOf } from "@ktrader/kalshi/contract-kinds"

export interface ModelScore {
  /** "engine@engine-1". */
  model: string
  lines: SkillLine[]
  /** Events that no result is known of. They are in no line. */
  unsettled: number
}

/** `resultOf` gives null for a market without a result, and for one that was settled between yes and no. */
export function scorePredictions(
  rows: readonly PredictionRow[],
  resultOf: (row: PredictionRow) => Side | null
): ModelScore[] {
  const models = new Map<
    string,
    { byDay: Map<string, SkillRow[]>; unsettled: Set<string> }
  >()
  for (const row of rows) {
    const { modelId, modelVersion, state, blended, kalshi, event } = row
    // Kalshi's price in place of our odds says nothing about ours.
    if (state !== "ok" || blended === null || kalshi.implied === null) continue
    const name = `${modelId}@${modelVersion}`
    const model = models.get(name) ?? {
      ...{ byDay: new Map<string, SkillRow[]>(), unsettled: new Set<string>() },
    }
    models.set(name, model)
    const result = resultOf(row)
    if (result === null) {
      model.unsettled.add(event)
      continue
    }
    const day = skillDayOf(row.closeTs)
    const rowsOfDay = model.byDay.get(day) ?? []
    model.byDay.set(day, rowsOfDay)
    rowsOfDay.push({
      ...{ event, closeTs: row.closeTs, ts: row.madeAt },
      ...{ ours: blended, kalshi: kalshi.implied },
      coin: factsOf(row.series).asset.id,
      liveliness: row.liveliness,
      won: result === "yes" ? 1 : 0,
    })
  }
  return [...models].map(([model, { byDay, unsettled }]) => ({
    model,
    lines: skillBoard(
      [...byDay].map(([day, found]) => ({ day, sums: skillDay(found) }))
    ),
    unsettled: unsettled.size,
  }))
}
