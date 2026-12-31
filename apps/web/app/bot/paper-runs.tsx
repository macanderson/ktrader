/** What paper runs have shown: the verdicts of one, and the list of those that are over. */
import type { PaperVerdict } from "@ktrader/core/go-live/paper-record"
import { Panel } from "@ktrader/ui/kit/panel"

import type { BotReading } from "./api"
import {
  endedRunWords,
  momentWords,
  VERDICT_WORDS,
  verdictWords,
} from "./words"

const FIGURES = "max-w-[62ch] text-ui text-muted-foreground tabular-nums"

/** Each verdict as it was given, oldest first. Nothing before the first one. */
export function Verdicts({ verdicts }: { verdicts: readonly PaperVerdict[] }) {
  if (verdicts.length === 0) return null
  return (
    <ol aria-label="Verdicts" className="grid gap-4 border-t pt-5">
      {verdicts.map((verdict) => (
        <li key={`${verdict.ts} ${verdict.result}`} className="grid gap-1">
          <p className="font-medium">{VERDICT_WORDS[verdict.result]}</p>
          {verdictWords(verdict).map((line) => (
            <p key={line} className={FIGURES}>
              {line}
            </p>
          ))}
        </li>
      ))}
    </ol>
  )
}

/** The newest first. Nothing while no run has left a result, and for a bot that does not keep them. */
export function EndedPaperRuns({ status }: Pick<BotReading, "status">) {
  const runs = status?.endedPaperRuns ?? []
  if (runs.length === 0) return null
  return (
    <Panel
      title="Paper runs that ended"
      explain="What each one had shown by the time it ended."
    >
      <ul className="grid gap-5">
        {[...runs].reverse().map((run) => (
          <li
            key={run.openedTs}
            className="grid gap-5 rounded-xl border bg-card p-5"
          >
            <div className="grid gap-1">
              <p className="font-medium tabular-nums">
                {`${momentWords(run.openedTs)} to ${momentWords(run.endedTs)}`}
              </p>
              <p className={FIGURES}>{endedRunWords(run)}</p>
            </div>
            <Verdicts verdicts={run.verdicts} />
          </li>
        ))}
      </ul>
    </Panel>
  )
}
