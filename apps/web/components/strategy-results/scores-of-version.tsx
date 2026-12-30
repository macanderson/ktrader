"use client"

/** The K scores of one strategy version, asked from the server. */
import { bodyHash, type CatalogVersion } from "@ktrader/core/strategy/catalog"

import { KScoresView } from "./k-scores"
import { TestLink } from "./results"
import { useStrategyResults } from "./use-result"
import { scoresOf, unscoredWords } from "./words"

export function ScoresOfVersion({ version }: { version: CatalogVersion }) {
  const { value } = useStrategyResults({ hash: bodyHash(version.rule) })
  // Nothing until the server has answered.
  if (value === null) return null
  const row = value.results[0]?.row ?? null
  const scores = row && scoresOf(row)
  return scores ? (
    <KScoresView scores={scores} />
  ) : (
    <div className="flex flex-wrap items-center gap-x-4 text-ui">
      <p>K scores: {unscoredWords(row?.backtested ?? null).toLowerCase()}.</p>
      <TestLink strategy={`version:${version.id}`} />
    </div>
  )
}
