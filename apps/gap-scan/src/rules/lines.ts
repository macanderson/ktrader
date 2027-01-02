/**
 * Puts every open contract on the line of its number. A contract is on a declared line only when
 * its series, its contract terms and its sentence are those of `families.ts`. Any other group of
 * strikes, or an event that Kalshi calls mutually exclusive, becomes a line that is only a guess:
 * it is watched and written down as `unconfirmed`, and nothing is bought on it, not even on paper.
 */
import type { FeeSchedule } from "@ktrader/core"
import {
  Line,
  type LineRules,
  type ScanContract,
} from "@ktrader/core/gap-scan/line"
import { between, outcome, type Range } from "@ktrader/core/gap-scan/payout"

import { FAMILIES, type Family } from "./families"
import { MARGIN, marginOf } from "./margin"
import { readStrike, type StrikeFields } from "./strike"

export interface ListedMarket {
  ticker: string
  primary: string
  secondary: string
  strike: StrikeFields
  closeTs: number
  payTs: number
  /** Contracts traded in the last day. Decides which lines are watched first. */
  volume: number
}

export interface ListedEvent {
  ticker: string
  series: string
  /** The file of its contract terms, such as BTC. */
  terms: string
  fees: FeeSchedule
  /** Kalshi's own flag. Only a hint: a relation is never taken from it. */
  isExclusive: boolean
  markets: readonly ListedMarket[]
}

export interface ScanLine {
  line: Line
  volume: number
}

/** What could not be put on a line, for the report of what is left out. */
export interface LeftOut {
  /** Contracts without a strike or with one that the words and the fields give differently. */
  unread: number
  /** Contracts alone on their line. */
  alone: number
}

interface Place {
  contract: ScanContract
  volume: number
}

interface Draft {
  rules: LineRules
  places: Place[]
  /** The text below the sentence, by event. Two contracts of one event must not differ in it. */
  texts: Map<string, string>
  outcomes: number
}

const UNREAD_RULES =
  "Nobody has read the rules of this series for the scanner yet."
const OTHER_TEXT = "The small print of two of its contracts is not the same."

const familyOf = new Map<string, Family>(
  FAMILIES.flatMap((family) =>
    family.series.map((series): [string, Family] => [series, family])
  )
)

const sureness = (doubt: string | null): LineRules["inside"] => ({
  certainty: doubt === null ? "sure" : "nearly_sure",
  why: doubt,
})

/** The sentence with the winner taken out of it: "If {who} wins the …". */
const WINNER = /^If (?:the Federal Reserve does a )?(.+?) (?:wins the|on )/

function winnerSentence(primary: string): string | null {
  const text = primary.replaceAll(/\s+/g, " ").trim()
  const who = WINNER.exec(text)?.[1]
  return who === undefined ? null : text.replace(who, "{who}")
}

const plain = (secondary: string): string =>
  secondary.replaceAll(/\s+/g, " ").trim()

class Drafts {
  private readonly all = new Map<string, Draft>()

  add(
    rules: LineRules,
    event: ListedEvent,
    market: ListedMarket,
    range: Range | null,
    more: Partial<ScanContract> = {}
  ): void {
    const draft = this.all.get(rules.id) ?? {
      rules,
      places: [],
      texts: new Map<string, string>(),
      outcomes: 0,
    }
    this.all.set(rules.id, draft)
    const text = plain(market.secondary)
    const isOther = (draft.texts.get(event.ticker) ?? text) !== text
    draft.texts.set(event.ticker, text)
    if (isOther && draft.rules.inside.certainty !== "unconfirmed") {
      const doubt = { certainty: "unconfirmed", why: OTHER_TEXT } as const
      draft.rules = { ...draft.rules, inside: doubt, across: doubt }
    }
    draft.places.push({
      volume: market.volume,
      contract: {
        ticker: market.ticker,
        event: event.ticker,
        series: event.series,
        range: range ?? outcome(draft.outcomes++),
        fees: event.fees,
        closeTs: market.closeTs,
        payTs: Math.max(market.payTs, market.closeTs),
        ...more,
      },
    })
  }

  drafts(): Draft[] {
    return [...this.all.values()]
  }
}

/**
 * What makes two contracts one number. A sentence without a year does not say when: each quarter's
 * GDP has the same one. Such a number is that of its event alone.
 */
const numberOf = (sentence: string, event: ListedEvent): string =>
  /\b20\d\d\b/.test(sentence) ? sentence : `${sentence} (${event.ticker})`

function declared(
  family: Family,
  event: ListedEvent,
  sentence: string
): LineRules | null {
  if (!family.terms.includes(event.terms) || !family.says.test(sentence))
    return null
  return {
    id: `${family.id}: ${numberOf(sentence, event)}`,
    family: family.id,
    version: family.version,
    noData: family.noData,
    step: family.step === "as_listed" ? null : family.step,
    within: null,
    inside: sureness(family.doubtInside),
    across: sureness(family.doubtAcross),
  }
}

const guessed = (event: ListedEvent, sentence: string): LineRules => ({
  id: `${event.ticker}: ${sentence}`,
  family: `guess ${event.series}`,
  version: 0,
  noData: "a_price",
  step: null,
  within: null,
  inside: { certainty: "unconfirmed", why: UNREAD_RULES },
  across: { certainty: "unconfirmed", why: UNREAD_RULES },
})

/** Every line of these events on which a group can form, the most traded first. */
export function linesFrom(events: readonly ListedEvent[]): {
  lines: ScanLine[]
  leftOut: LeftOut
} {
  const drafts = new Drafts()
  const leftOut: LeftOut = { unread: 0, alone: 0 }
  for (const event of events) {
    const family = familyOf.get(event.series)
    const isWinner =
      family === undefined
        ? event.isExclusive &&
          event.markets.every(({ strike }) => !isLevel(strike.type))
        : family.winner !== undefined
    for (const market of event.markets) {
      const strike = readStrike(market.primary, market.strike)
      const margin = marginOf(event.series, market.primary, strike)
      if (margin !== null)
        drafts.add(
          marginRules(margin.sentence, event),
          event,
          market,
          margin.range,
          {
            // The two teams of a game are on two numbers, so they are no event of this line.
            event: `${event.ticker}/${margin.sentence}`,
          }
        )
      const sentence = isWinner
        ? winnerSentence(market.primary)
        : strike?.sentence
      if (sentence === null || sentence === undefined) {
        if (margin === null) leftOut.unread++
        continue
      }
      // A margin has its line already.
      if (margin !== null && !isWinner) continue
      const rules =
        (family && declared(family, event, sentence)) ??
        guessed(event, isWinner ? "one of its outcomes" : sentence)
      drafts.add(
        rules,
        event,
        market,
        isWinner ? null : (strike?.range ?? null)
      )
    }
  }
  const lines = drafts.drafts().flatMap((draft): ScanLine[] => {
    const isComplete =
      draft.outcomes > 1 &&
      FAMILIES.some(
        ({ id, winner }) => id === draft.rules.family && winner?.mustBeOne
      )
    const isListed = FAMILIES.some(
      ({ id, step }) => id === draft.rules.family && step === "as_listed"
    )
    const line = new Line(
      {
        ...draft.rules,
        ...(isListed && { step: stepOf(draft.places) }),
        ...(draft.outcomes > 0 && { step: { size: 1, isInRules: true } }),
        ...(isComplete && { within: between(0, draft.outcomes - 1) }),
      },
      draft.places.map(({ contract }) => contract)
    )
    if (!line.isUseful) {
      leftOut.alone += draft.places.length
      return []
    }
    return [
      {
        line,
        volume: draft.places.reduce((sum, { volume }) => sum + volume, 0),
      },
    ]
  })
  return { lines: lines.sort((a, b) => b.volume - a.volume), leftOut }
}

/** The gap between the end of one range and the start of the next. Null when no two follow each other. */
export function stepOf(
  places: readonly { contract: Pick<ScanContract, "range"> }[]
): LineRules["step"] {
  const ends = places.map(({ contract }) => contract.range)
  const starts = ends.flatMap(({ from, to }) =>
    from && !from.isAfter && to ? [from.at] : []
  )
  const gaps = ends.flatMap(({ from, to }) => {
    if (!from || from.isAfter || !to?.isAfter) return []
    const next = Math.min(...starts.filter((start) => start > to.at))
    return Number.isFinite(next) ? [next - to.at] : []
  })
  if (gaps.length === 0) return null
  // 59,800 less 59,799.99 is 0.01 and a hair as a float.
  return { size: Number(Math.min(...gaps).toPrecision(3)), isInRules: false }
}

const isLevel = (type: string | null): boolean =>
  type !== null && /^(?:greater|less|between)/.test(type)

const marginRules = (sentence: string, event: ListedEvent): LineRules => {
  const isRead = (MARGIN.terms as readonly string[]).includes(event.terms)
  const doubt = isRead
    ? sureness(MARGIN.doubt)
    : ({ certainty: "unconfirmed", why: UNREAD_RULES } as const)
  return {
    id: `${MARGIN.id}: ${numberOf(sentence, event)}`,
    family: MARGIN.id,
    version: MARGIN.version,
    noData: "a_price",
    step: { size: 1, isInRules: true },
    within: null,
    inside: doubt,
    across: doubt,
  }
}
