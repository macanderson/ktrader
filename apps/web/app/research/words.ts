/** What the Research pages call the states of an experiment and of a change. */
import type {
  ExperimentStatus,
  ExperimentVariation,
  ExperimentVerdict,
} from "@ktrader/core/experiments"

export const STATUS_WORDS: Readonly<Record<ExperimentStatus, string>> = {
  planned: "Registered",
  running: "Running",
  done: "Done",
  abandoned: "Abandoned",
}

/** What the result says about the hypothesis. */
export const VERDICT_WORDS: Readonly<Record<ExperimentVerdict, string>> = {
  passes: "Held up",
  fails: "Did not hold up",
  unclear: "Unclear",
}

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
