/**
 * Money on the Bot page, where a trade can be a hundredth of a contract. Such a
 * trade costs less than a cent. `dollars` rounds that to "$0.00", which reads as
 * nothing, so this says "under 1¢".
 */
import { DOLLAR, type Micros } from "@ktrader/core/units"
import { dollars } from "@ktrader/ui/lib/format"

/** "$9.73", and "under 1¢" for what is more than nothing and less than a cent. */
export const paidDollars = (amount: Micros): string =>
  amount > 0 && amount < DOLLAR / 100 ? "under 1¢" : dollars(amount)
