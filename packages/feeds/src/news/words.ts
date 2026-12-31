/**
 * Finds any of the words in a headline, whatever their case. Words are separated
 * by "|". A star stands for any ending: "halt*" also finds "halted".
 */
export function words(list: string): RegExp {
  const patterns = list
    .split("|")
    .map((word) => word.trim().replace(/[.$]/g, "\\$&").replaceAll("*", "\\w*"))
  return new RegExp(`(?<!\\w)(?:${patterns.join("|")})(?!\\w)`, "i")
}

/** Calls the coin Bitcoin Cash "BCH", so that no list takes it for Bitcoin. Contracts on Bitcoin that are "cash-settled" stay. */
export const withoutBitcoinCash = (text: string): string =>
  text.replace(/\bbitcoin cash\b(?![-\s]settle)/gi, "BCH")
