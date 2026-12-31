/** What the bar at the top of every page is told about the two bots. */
import { isBotSilent, ruleOf } from "@ktrader/core"
import { accountValue } from "@ktrader/core/money"

import type { Accounts, AccountTotal, BotReading } from "./api"
import { strategyNow } from "./words"

/** What one account is worth, and since when that is known. */
export function totalOf({
  side,
  status,
  statusUnreachable,
  now,
}: BotReading): AccountTotal {
  if (status === null)
    return { total: null, elsewhere: 0, ts: null, isOld: statusUnreachable }
  const { cash, positions, heartbeatTs, positionsCheckedTs } = status
  const elsewhere = side === "real" ? (status.cashElsewhere ?? 0) : 0
  // Without a key the bot has never asked Kalshi, and its zero is not what the account holds.
  const isUnasked =
    side === "real" &&
    cash === 0 &&
    elsewhere === 0 &&
    positionsCheckedTs == null
  return {
    total: isUnasked ? null : accountValue(cash, positions) + elsewhere,
    elsewhere,
    ts: heartbeatTs,
    isOld: statusUnreachable || isBotSilent(heartbeatTs, now),
  }
}

/** Both accounts and the rule to follow by hand, for the bar at the top of every page. */
export function accountsOf(real: BotReading, paper: BotReading): Accounts {
  const followed = real.permission.ok ? real : paper
  return {
    real: totalOf(real),
    paper: totalOf(paper),
    signal: {
      side: followed.side,
      rule: ruleOf(followed.control),
      name: strategyNow(followed).name,
    },
  }
}
