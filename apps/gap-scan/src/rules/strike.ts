/**
 * Reads the strike out of the sentence in which Kalshi says when a contract pays. The words
 * decide whether a tie pays: "above" and "at least" are two contracts. Titles are never read.
 *
 * What is left of the sentence names the number: its source, its time and how it is averaged.
 * Two contracts are on the same number when that rest is the same to the letter.
 */
import {
  above,
  atLeast,
  atMost,
  below,
  between,
  type Range,
} from "@ktrader/core/gap-scan/payout"

/** What Kalshi's own fields say of the strike. */
export interface StrikeFields {
  type: string | null
  floor: number | null
  cap: number | null
}

export interface Strike {
  range: Range
  /** The sentence with `{strike}` in the place of the strike. */
  sentence: string
}

const NUMBER = String.raw`\$?\s?(-?\d[\d,]*(?:\.\d+)?)`
const OVER = "above|greater than|more than|over"
const UNDER = "below|less than|under|fewer than"
const BETWEEN = new RegExp(
  String.raw`\bbetween ${NUMBER}(?:-|–| and | to )${NUMBER}`,
  "gi"
)
const LEVEL = new RegExp(
  String.raw`\b(?:strictly )?(${OVER}|at least|${UNDER}|at most|exactly) ${NUMBER}(\+?)( (?:million|billion|trillion))?`,
  "gi"
)
const OR_MORE = new RegExp(String.raw`(?<![\d.$,])(\d+)\+`, "g")
const MANY: Readonly<Record<string, number>> = {
  million: 1e6,
  billion: 1e9,
  trillion: 1e12,
}

const numberOf = (text: string, many = ""): number =>
  Number(text.replaceAll(",", "")) * (MANY[many.trim().toLowerCase()] ?? 1)

function rangeOf(word: string, at: number): Range {
  const said = word.toLowerCase()
  if (OVER.includes(said)) return above(at)
  if (UNDER.includes(said)) return below(at)
  if (said === "at least") return atLeast(at)
  return said === "at most" ? atMost(at) : between(at, at)
}

/**
 * Whether Kalshi's field says the same. An index has "above 7099.9999" in words and 7100 in the
 * field, and "20+ points" has 19.5 or 19. Anything further apart is a contract nobody understood.
 */
const agrees = (said: number, field: number | null, isOrMore: boolean) =>
  field !== null &&
  Math.abs(said - field) <=
    (isOrMore ? 1 : Math.min(0.01, Math.abs(said) / 1000)) +
      1e-9 * Math.max(1, Math.abs(said))

/** Null when the sentence has no strike, more than one, or another than Kalshi's fields. */
export function readStrike(
  primary: string,
  fields: StrikeFields
): Strike | null {
  const text = primary.replaceAll(/\s+/g, " ").trim()
  const found: { range: Range; start: number; length: number }[] = []
  for (const match of text.matchAll(BETWEEN)) {
    const [low, high] = [numberOf(match[1] ?? ""), numberOf(match[2] ?? "")]
    if (
      fields.type === "between" &&
      low <= high &&
      agrees(low, fields.floor, false) &&
      agrees(high, fields.cap, false)
    )
      found.push({
        range: between(low, high),
        start: match.index,
        length: match[0].length,
      })
  }
  if (fields.type !== "between")
    for (const match of text.matchAll(LEVEL)) {
      const [all, word = "", number = "", plus = "", many = ""] = match
      const at = numberOf(number, many)
      const isUnder = fields.type?.startsWith("less") === true
      const range = plus === "" ? rangeOf(word, at) : atLeast(at)
      // A contract that pays below its strike and one that pays above must never be mixed up.
      if ((range.from === null) !== isUnder || fields.type === "exactly")
        continue
      if (agrees(at, isUnder ? fields.cap : fields.floor, plus !== ""))
        found.push({ range, start: match.index, length: all.length })
    }
  if (found.length === 0 && fields.type?.startsWith("greater") === true)
    for (const match of text.matchAll(OR_MORE)) {
      const at = Number(match[1])
      if (agrees(at, fields.floor, true))
        found.push({
          range: atLeast(at),
          start: match.index,
          length: match[0].length,
        })
    }
  const [only, ...more] = found
  if (only === undefined || more.length > 0) return null
  return {
    range: only.range,
    sentence:
      text.slice(0, only.start) +
      "{strike}" +
      text.slice(only.start + only.length),
  }
}
