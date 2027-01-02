/**
 * Who wins a game is a number too: by how many points the team is ahead. So "wins the game" is
 * the lowest level of the ladder "wins by more than 3.5 points", although Kalshi lists the two as
 * different series. `marginOf` puts both on that one number.
 */
import { above, type Range } from "@ktrader/core/gap-scan/payout"

import type { Strike } from "./strike"

/** The declared entry for it, as in `families.ts`. */
export const MARGIN = {
  id: "game-margin",
  version: 1,
  winners: ["KXNBAGAME", "KXNFLGAME", "KXNCAAFGAME", "KXNCAAMBGAME"],
  spreads: ["KXNBASPREAD", "KXNFLSPREAD", "KXNCAAFSPREAD", "KXNCAAMBSPREAD"],
  terms: [
    "BASKETBALLGAMEWIN",
    "FOOTBALLGAMEWIN",
    "BASKETBALLSPREADS",
    "FOOTBALLSPREAD",
  ],
  doubt:
    "If the game is called off or does not start within two days, Kalshi pays each contract a fair price of its own.",
} as const

export interface Margin {
  /** The team and the game, which name the number. */
  sentence: string
  range: Range
}

/** Null when the contract is neither. `strike` is what was read of a contract with a level. */
export function marginOf(
  series: string,
  primary: string,
  strike: Strike | null
): Margin | null {
  const winners: readonly string[] = MARGIN.winners
  const spreads: readonly string[] = MARGIN.spreads
  const text = primary.replaceAll(/\s+/g, " ").trim()
  if (winners.includes(series)) {
    const [, who, game] =
      /^If (.+?) wins the (.+ vs .+), then the market resolves to Yes\.$/.exec(
        text
      ) ?? []
    return who === undefined || game === undefined
      ? null
      : { sentence: `${who} ahead in the ${game}`, range: above(0) }
  }
  if (!spreads.includes(series) || strike === null) return null
  const [, who, game] =
    /^If (.+?) wins by \{strike\} points in the (.+ vs .+), then the market resolves to Yes\.$/.exec(
      strike.sentence
    ) ?? []
  return who === undefined || game === undefined
    ? null
    : { sentence: `${who} ahead in the ${game}`, range: strike.range }
}
