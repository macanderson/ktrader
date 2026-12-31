/** How much of a set of contradicting prices is on offer, in words. */
import type { Lock } from "@ktrader/core"
import { CONTRACT } from "@ktrader/core/units"
import { contracts } from "@ktrader/ui/lib/format"

/** A set is counted like contracts, in hundredths: 700 is "7 sets on offer". */
export const setsOnOffer = ({ qty }: Pick<Lock, "qty">): string =>
  `${contracts(qty)} ${qty === CONTRACT ? "set" : "sets"} on offer`
