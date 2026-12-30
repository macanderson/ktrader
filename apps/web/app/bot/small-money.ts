/**
 * Money on the Bot page, where a trade can be a hundredth of a contract. Such a
 * trade costs less than a cent, and its fee is a small part of one. `dollars`
 * rounds that to "$0.00", which reads as nothing, so these say "under 1¢".
 */
import { DOLLAR, type Micros } from "@ktrader/core/units"
import { dollars, signedDollars } from "@ktrader/ui/lib/format"

/** "$9.73", and "under 1¢" for what is more than nothing and less than a cent. */
export const paidDollars = (amount: Micros): string =>
  amount > 0 && amount < DOLLAR / 100 ? "under 1¢" : dollars(amount)

/** "+$9.73" or "−$9.73", and "+under 1¢" or "−under 1¢" for a result of less than a cent. */
export const signedPaidDollars = (amount: Micros): string =>
  amount !== 0 && Math.abs(amount) < DOLLAR / 100
    ? `${amount > 0 ? "+" : "\u2212"}under 1¢`
    : signedDollars(amount)
