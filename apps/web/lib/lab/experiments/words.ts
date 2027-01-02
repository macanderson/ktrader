/** What the Lab calls the states of an experiment and of a change. */
import { timesAWeekOf } from "@ktrader/core/capture/growth"
import type {
  ExperimentFollowed,
  ExperimentImport,
  ExperimentVariation,
  ExperimentVerdict,
} from "@ktrader/core/experiments"
import type { ExperimentStrategyRole } from "@ktrader/core/strategy/record"

import type { AskedStatus } from "./address"

/** What the result says about the hypothesis. */
export const VERDICT_WORDS: Readonly<Record<ExperimentVerdict, string>> = {
  passes: "Held up",
  fails: "Did not hold up",
  unclear: "Unclear",
}

export const STATUS_WORDS: Readonly<Record<AskedStatus, string>> = {
  planned: "Registered",
  running: "Running",
  done: "Done",
  ...VERDICT_WORDS,
  abandoned: "Abandoned",
  repeated: "Refused as a repeat",
}

/** What an experiment has to do with a version of a strategy. */
export const ROLE_WORDS: Readonly<Record<ExperimentStrategyRole, string>> = {
  tests: "Tests this version",
  produced: "Led to this version",
  argues_against: "Speaks against this version",
}

/** What came of an experiment: "A candidate: sample-late". */
export function followedWords({ kind, what }: ExperimentFollowed): string {
  const words: Record<ExperimentFollowed["kind"], string> = {
    candidate: "A candidate",
    version: "A strategy version",
    change: "A change",
    nothing: "Nothing",
  }
  return what === undefined ? words[kind] : `${words[kind]}: ${what}`
}

/** "notes/sample/old.md, line 12". */
export const placeWords = ({ file, line }: ExperimentImport): string =>
  `${file}, line ${line}`

/** "once" or "3 times". */
export const timesWords = (times: number): string =>
  times === 1 ? "once" : `${times} times`

/** "2026-11-01 to 2026-11-30", with a word for an end that nobody wrote down. */
export const daysWords = ({
  from,
  to,
}: {
  from: string | null
  to: string | null
}): string =>
  from === null && to === null
    ? "Days not written down"
    : `${from ?? "the first day"} to ${to ?? "the last day"}`

/** What sets an experiment apart, as pairs for a list. */
export const variationParts = (
  variation: ExperimentVariation
): { label: string; value: string }[] =>
  Object.entries(variation).map(([label, value]) => ({
    label,
    value: typeof value === "boolean" ? (value ? "yes" : "no") : String(value),
  }))

const PERCENT = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 2,
  signDisplay: "exceptZero",
})
const TIMES = new Intl.NumberFormat("en-US", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
})

/** A growth of an account: "+10% a day, ×1.95 in a week". Never a balance, and never "times a week", which reads like how often. */
export const growthWords = (percentADay: number): string =>
  `${PERCENT.format(percentADay)}% a day, ×${TIMES.format(timesAWeekOf(percentADay / 100))} in a week`
