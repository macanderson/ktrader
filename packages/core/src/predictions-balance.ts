/**
 * What the owner has in the predictions account at Kalshi, as one number. Every page,
 * answer and message that shows a balance takes it from here.
 *
 * Kalshi keeps the cash of that account on several of its exchanges
 * (`exchange_index`), and the bot's books hold only what lies on the one where it
 * trades. To the owner all of it is the trading capital (the owner's decision of
 * 31 December 2026), so no balance is ever shown without `cashElsewhere`. The accounts
 * for coins and for perpetuals are other accounts at Kalshi. Nothing here reads them.
 *
 * What a stake is worked out from is something else: `worth` in the bot's status.
 */
import type { BotStatus, BotStatusDetails } from "./bot"
import { accountValue } from "./money"
import type { Micros } from "./units"

type Told = Pick<BotStatus, "cash" | "positions"> &
  Pick<BotStatusDetails, "cashElsewhere" | "accounts" | "capital">

/** The capital that a bot shares with others. Null for one that has all of it, whose books are those of the whole account. */
export const sharedCapital = ({
  capital,
}: Pick<Told, "capital">): Told["capital"] | null =>
  capital && capital.of < capital.whole ? capital : null

/**
 * Whether the bot knows what lies on Kalshi's other exchanges. It asks for that and for
 * the accounts at once, so before the first answer the list is null. A bot on paper and
 * a very old one have no list, and nothing is missing there.
 */
const knowsElsewhere = ({ cashElsewhere, accounts }: Told): boolean =>
  cashElsewhere !== undefined || accounts?.usable !== null

/** All cash of the account that no contract holds. Null while a part of it is not known, because a number that is too small is a wrong one. */
export const predictionsCash = (told: Told): Micros | null =>
  knowsElsewhere(told) ? told.cash + (told.cashElsewhere ?? 0) : null

/** The same with what is open, at what it cost. For a bot that shares the account it is still the whole account. */
export function predictionsBalance(told: Told): Micros | null {
  if (!knowsElsewhere(told)) return null
  const here =
    sharedCapital(told)?.all ?? accountValue(told.cash, told.positions)
  return here + (told.cashElsewhere ?? 0)
}
