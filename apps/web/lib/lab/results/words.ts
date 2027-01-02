/** How the Lab says the numbers of a result, of a plan and of a reading, and their days. */
import type { DecidingNumber, ReadingKind } from "@ktrader/core/experiments"
import type {
  LabEvidence,
  LabGroup,
  LabOpen,
  LabOpenState,
  LabResult,
} from "@ktrader/core/lab-overview"
import { percent } from "@ktrader/ui/lib/format"

import { dayAndTime, utcDate } from "@/lib/records"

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

/** How a result came about, as a part of a list. */
export const EVIDENCE_WORDS: Readonly<Record<LabEvidence, string>> = {
  measured: "measured by the lab",
  registered: "registered before its result",
  old_record: "from the old record",
}

/** "2 of 9 results", or "1 result" when all of them are here. */
export const partWords = (
  { all, first }: LabGroup<unknown>,
  noun: string
): string =>
  `${first.length < all ? `${first.length} of ` : ""}${all} ${noun}${all === 1 ? "" : "s"}`

export const OPEN_WORDS: Readonly<Record<LabOpenState, string>> = {
  decide: "Needs a verdict",
  owner: "Waits for the owner",
  running: "Running",
  waiting: "Waiting",
  ready: "Ready to begin",
}

/** A UTC day such as "2027-01-20" as "Jan 20, 2027". */
export const dayWords = (day: string): string => utcDate(Date.parse(day))

/** Until when an experiment runs or waits, or since when it is overdue: "Begins on Jan 20, 2027 or later". */
export function untilWords({ state, until }: LabOpen): string {
  if (until === null)
    return state === "running" ? "No end written down" : "No day written down"
  const day = dayWords(until.day)
  if (until.isOver)
    return until.what === "data"
      ? `Data ended on ${day}`
      : `Next step was due on ${day}`
  return {
    start: `Begins on ${day} or later`,
    step: `Next step on ${day} or later`,
    data: `Collects data until ${day}`,
  }[until.what]
}

const NUMBER = new Intl.NumberFormat("en-US", { maximumFractionDigits: 4 })
const numberWords = (value: number): string =>
  NUMBER.format(value).replace("-", "\u2212")

/** The bar that the deciding number has to reach: "At least 0.5 cents". */
export const barWords = ({
  bar,
  direction,
  unit,
}: Pick<DecidingNumber, "bar" | "direction" | "unit">): string =>
  `${direction === "at_least" ? "At least" : "At most"} ${numberWords(bar)} ${unit}`

/** What was measured, and how far it can be off: "1.2 cents, give or take 0.6". */
export const valueWords = ({
  value,
  margin,
  unit,
}: {
  value: number | null
  margin: number | null
  unit: string
}): string =>
  value === null
    ? "Not measured"
    : `${numberWords(value)} ${unit}${margin === null ? "" : `, give or take ${numberWords(margin)}`}`

/** "420 in 30 days". */
export const sampleWords = ({
  sampleCount,
  sampleDays,
}: {
  sampleCount: number | null
  sampleDays: number | null
}): string =>
  sampleCount === null
    ? countOfDays(sampleDays)
    : `${numberWords(sampleCount)}${sampleDays === null ? "" : ` in ${countOfDays(sampleDays)}`}`

/** What a reading is for. */
export const READING_WORDS: Readonly<Record<ReadingKind, string>> = {
  learn: "A look to learn",
  judge: "Judge",
  repeat: "Repeat",
  live: "On trades of a bot",
}

/** A moment that the server told of: "Dec 28, 12:15 PM", in New York. */
export const timeOf = (iso: string | null): string =>
  iso === null ? "Not known" : dayAndTime(Date.parse(iso))
