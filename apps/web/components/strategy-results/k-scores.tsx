/**
 * The K Profit Score and the K Safety Score, the same wherever a strategy stands.
 * The number says it all: the bar beside it only draws it, in one colour.
 */
import type { KScores } from "@ktrader/core/account"
import { Explain } from "@ktrader/ui/kit/explain"
import { cn } from "@ktrader/ui/lib/utils"

import { K_PROFIT, K_SAFETY, kScoreWords } from "./words"

/** One score from 1 to 100 with its thin bar. */
export function KScore({
  value,
  className,
}: {
  value: number
  className?: string
}) {
  return (
    <span className={cn("inline-grid w-16 gap-1", className)}>
      <span className="tabular-nums">
        {value}
        <span className="sr-only"> out of 100</span>
      </span>
      <span aria-hidden="true" className="h-1 overflow-hidden rounded bg-muted">
        <span
          className="block h-full bg-foreground"
          style={{ width: `${value}%` }}
        />
      </span>
    </span>
  )
}

/** A score with its short name above it, for a row that is folded up. */
export const KScoreCell = ({
  of,
  value,
}: {
  of: "profit" | "safety"
  value: number
}) => (
  <span className="grid justify-items-start">
    <span className="text-xs text-muted-foreground">
      <span aria-hidden="true">{of === "profit" ? "Profit" : "Safety"}</span>
      <span className="sr-only">{of === "profit" ? K_PROFIT : K_SAFETY}: </span>
    </span>
    <KScore value={value} className="text-xl font-semibold" />
  </span>
)

/** Both scores with what they are read from, and one sentence when something speaks against them. */
export function KScoresView({ scores }: { scores: KScores }) {
  const words = kScoreWords(scores)
  return (
    <div role="group" aria-label="K scores" className="grid gap-2">
      <dl className="grid gap-x-10 gap-y-3 sm:grid-cols-2">
        {(
          [
            [K_PROFIT, scores.profit, words.short.profit, words.profit],
            [K_SAFETY, scores.safety, words.short.safety, words.safety],
          ] as const
        ).map(([name, value, short, detail]) => (
          <div key={name} className="grid content-start gap-1">
            <dt className="flex items-center gap-1 text-ui text-muted-foreground">
              {name}
              <Explain about={name}>{detail}</Explain>
            </dt>
            <dd>
              <KScore value={value} className="text-2xl font-semibold" />
            </dd>
            <dd className="text-ui text-soft">{short}</dd>
          </div>
        ))}
      </dl>
      {words.warning !== null && (
        <p className="text-ui font-medium">{words.warning}</p>
      )}
    </div>
  )
}
