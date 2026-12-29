/** The two ways a Kelly size can be written down, read as one. */
import type { Rule, Sizing } from "../rule"

type Kelly = Extract<Sizing, { kind: "kelly" }>

/** The money a Kelly stake is a share of, and the most one order may cost, in dollars. */
export const kellyMoney = (
  size: Kelly
): { bankroll: number; cap: number | null } =>
  "maxDollars" in size
    ? { bankroll: size.maxDollars, cap: null }
    : { bankroll: size.bankroll, cap: size.cap }

/** The same rule with its size written the way it is today. It trades exactly as before. */
export function withBankroll(rule: Rule): Rule {
  const { size } = rule
  if (size.kind !== "kelly" || !("maxDollars" in size)) return rule
  const { kind, fraction } = size
  return { ...rule, size: { kind, fraction, ...kellyMoney(size) } }
}
