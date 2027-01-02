/** The words of the gap scanner's page. */
import type { Relation } from "@ktrader/core/gap-scan/line"
import type { Certainty } from "@ktrader/core/gap-scan/payout"
import type { Ending, Gap, Pace, TryEnd } from "@ktrader/core/gap-scan/record"
import type {
  GapRow,
  LeftOutBooks,
  ScanHealth,
  ScanStatus,
} from "@ktrader/core/gap-scan/report"
import { CONTRACT, type Qty } from "@ktrader/core/units"

export const RELATION_WORDS: Readonly<Record<Relation, string>> = {
  same_level: "Same number in two places",
  order: "Two levels of one number",
  range: "A range and its two levels",
  every_no: "No on every outcome",
  every_yes: "Yes on every outcome",
}

export const CERTAINTY_WORDS: Readonly<Record<Certainty, string>> = {
  sure: "Sure",
  nearly_sure: "Nearly sure",
  unconfirmed: "Not checked",
}

export const PACE_WORDS: Readonly<Record<Pace, string>> = {
  bot: "As fast as the bot",
  slow: "Much slower",
}

export const END_WORDS: Readonly<Record<TryEnd, string>> = {
  full: "All filled",
  part: "Part filled",
  lone: "Lone leg",
  none: "Nothing filled",
}

export const ENDING_WORDS: Readonly<Record<Ending, string>> = {
  offer_gone: "The offer was gone",
  price_moved: "The price moved",
  closed: "The contract closed",
  paused: "Trading paused",
  stale: "The book went stale",
  book_wrong: "The book was wrong",
  stopped: "The scanner stopped",
}

export const LEFT_OUT_WORDS: Readonly<Record<keyof LeftOutBooks, string>> = {
  overLimit: "Traded too little to fit",
  noRelation: "No other contract on the same number",
  sealed: "Bitcoin's windows of 15 minutes or less",
  fees: "Fees that cannot be worked out",
}

const whole = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 })
export const countWords = (count: number): string => whole.format(count)

/** "12" or "0.4": a contract can be traded in hundredths. */
export const contractsWords = (qty: Qty): string =>
  qty % CONTRACT === 0 || qty >= 10 * CONTRACT
    ? countWords(Math.round(qty / CONTRACT))
    : (qty / CONTRACT).toFixed(2).replace(/0$/, "")

/** "250 ms", "2.5 s", "5 min", "3 h". */
export function lengthWords(ms: number): string {
  if (ms < 1_000) return `${Math.round(ms)} ms`
  const [size, unit] =
    ms < 60_000
      ? [1_000, "s"]
      : ms < 3_600_000
        ? [60_000, "min"]
        : [3_600_000, "h"]
  return `${Math.round((ms / size) * 10) / 10} ${unit}`
}

/** Half of the gaps were open no longer than this. */
export const middleWords = ({
  middleMs,
  isLonger,
}: Pick<GapRow, "middleMs" | "isLonger">): string | null =>
  middleMs === null
    ? null
    : `${isLonger ? "over" : "up to"} ${lengthWords(middleMs)}`

export const openFor = ({ openedTs, closedTs }: Gap, now: number): string =>
  lengthWords(Math.max(0, (closedTs ?? now) - openedTs))

/** One word for how the scanner stands, and a sentence when something is wrong. */
export function stateWords(
  health: ScanHealth,
  status: ScanStatus | null
): { word: string; why: string | null } {
  switch (health.state) {
    case "off":
      return { word: "Off", why: null }
    case "late":
      return { word: "Not running", why: health.why }
    case "trouble":
      return { word: "In trouble", why: health.why }
    case "running":
      return {
        word: status?.state === "watching" ? "Watching" : "Starting",
        why: null,
      }
  }
}
