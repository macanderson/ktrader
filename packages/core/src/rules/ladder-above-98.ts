/**
 * The hourly levels above 98¢ of the catalog (`strategy/catalog.ts`): what `ABOVE_98`
 * does with the 15-minute window, done with the strikes of the hour that closes with
 * it. One order an hour, over all strikes.
 *
 * A published rule never changes. Another rule is another version in the catalog.
 */
import type { Rule } from "../rule"
import { ABOVE_98 } from "./above-98"

export const LADDER_ABOVE_98: Rule = {
  ...ABOVE_98,
  market: "ladder",
  filters: {
    ...ABOVE_98.filters,
    // 13 looks with `every`: after the first minute of the last quarter of the hour, and
    // the last one two minutes before the close. The studies that the rule comes from
    // (`Tails` in `pricing/fair-value.ts` names them) did not look any later.
    secondsLeft: { min: 120, max: 840 },
  },
}
