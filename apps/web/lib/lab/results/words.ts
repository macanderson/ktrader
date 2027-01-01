/** How the results of the Lab say their numbers and their days. */
import type {
  LabOpen,
  LabOpenState,
  LabResult,
} from "@ktrader/core/lab-overview"
import { percent } from "@ktrader/ui/lib/format"

import { utcDate } from "@/lib/records"

/** "4%", and never "0%" for something that can happen. */
const shareWords = (share: number): string =>
  share > 0 && share < 0.001
    ? "less than 0.1%"
    : percent(share, share < 0.1 ? 1 : 0)

const versionsWords = (versions: number): string =>
  versions === 1 ? "1 version" : `${versions} versions`

/** How often luck alone does as well, as a part of a list: "4.0% of the time, after 3 versions". */
export const luckWords = ({
  luckShare,
  luck,
  versionsTried,
}: Pick<LabResult, "luckShare" | "luck" | "versionsTried">): string =>
  luckShare === null
    ? (luck ?? "Not written down")
    : `${shareWords(luckShare)} of the time${versionsTried === null ? "" : `, after ${versionsWords(versionsTried)}`}`

/** "28 days". */
export const countOfDays = (days: number | null): string =>
  days === null ? "Not written down" : days === 1 ? "1 day" : `${days} days`

export const OPEN_WORDS: Readonly<Record<LabOpenState, string>> = {
  decide: "Needs a verdict",
  running: "Running",
  waiting: "Waiting",
  ready: "Ready to begin",
}

/** A UTC day such as "2027-01-20" as "Jan 20, 2027". */
export const dayWords = (day: string): string => utcDate(Date.parse(day))

/** Until when an experiment runs or waits: "Begins on Jan 20, 2027 or later". */
export function untilWords({ state, until }: LabOpen): string {
  if (until === null)
    return state === "running" ? "No end written down" : "No day written down"
  const day = dayWords(until.day)
  return {
    start: `Begins on ${day} or later`,
    step: `Next step on ${day} or later`,
    data: `Collects data until ${day}`,
  }[until.what]
}
