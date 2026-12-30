/**
 * The series that a bot's plan trades when it names none: Bitcoin's, one for
 * each kind of market that a rule can be for. A plan with one rule stays on
 * these, whatever other coins the bot is shown. Safe in the browser.
 */
import type { DefaultSeries } from "@ktrader/core/plan-legs"

import { BITCOIN_15M, BITCOIN_HOURLY } from "./coins"

const [above, range] = BITCOIN_HOURLY

export const DEFAULT_SERIES: DefaultSeries = {
  updown: BITCOIN_15M.series,
  above,
  range,
  ladder: above,
}
