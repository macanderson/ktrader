/** The signs of the watch in words, for the Bot page. */
import { dayOfYear, percent } from "@ktrader/ui/lib/format"

import type { BotWatch, WatchedSign } from "./api"

export interface SignWords {
  /** How it stands. It says all that a colour could. */
  state: string
  /** How far it is from an alarm. */
  detail: string | null
}

/** Rounded down: a sign that has not rung is never at 100%. */
const wayWords = (share: number): string =>
  percent(Math.floor(share * 100) / 100)

export function signWords(sign: WatchedSign, unit: "round" | "day"): SignWords {
  const { stage, wayToAlarm, inDoubt, rangAt, read } = sign
  if (stage === "waits") return { state: "Not read yet", detail: null }
  if (stage === "cannot")
    return { state: "Not for this strategy", detail: null }
  if (rangAt !== null)
    return {
      state: `Alarm on ${dayOfYear(rangAt)}`,
      detail: `${wayWords(wayToAlarm)} of the way to another`,
    }
  if (stage === "learning")
    return { state: "Learns what is usual", detail: null }
  if (read === 0) return { state: `No ${unit} yet`, detail: null }
  return {
    state: inDoubt ? "In doubt" : "No alarm",
    detail: `${wayWords(wayToAlarm)} of the way to one`,
  }
}

/** What has been read: "120", or "120, 3 unread" when some could not be used. */
export const readWords = ({ read, refused }: WatchedSign): string =>
  [
    read.toLocaleString("en-US"),
    ...(refused > 0 ? [`${refused.toLocaleString("en-US")} unread`] : []),
  ].join(", ")

const often = (aYear: number): string =>
  aYear < 1
    ? `one false alarm in ${(1 / aYear).toLocaleString("en-US")} years`
    : aYear === 1
      ? "one false alarm a year"
      : `${aYear.toLocaleString("en-US")} false alarms a year`

/** What the signs promise and what they do not. */
export const watchPromise = ({
  falseAlarmsAYear,
  dividedAmong,
}: Pick<BotWatch, "falseAlarmsAYear" | "dividedAmong">): string =>
  `All ${dividedAmong.toLocaleString("en-US")} signs together give about ${often(falseAlarmsAYear)} by chance. The signs are still in their test. An alarm sends you a mail and stops nothing.`
