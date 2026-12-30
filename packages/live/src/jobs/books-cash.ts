/** The cash of the bot with real money, by the bot and by Kalshi. Part of the check of the books (`books.ts`). */
import type { BotStatus } from "@ktrader/core"
import { isBotSilent, PAYOUT_MS } from "@ktrader/core/bot"
import { isCashOff } from "@ktrader/core/records/books-check"
import type { CashCheck } from "@ktrader/core/records/books-check"
import type { BotOwner } from "@ktrader/db"
import { readBotStatus } from "@ktrader/db"
import { readBotState } from "@ktrader/db/bot-state"
import type { BotSaved } from "@ktrader/db/bot-state"
import { readCash } from "@ktrader/kalshi/account-record"
import { CRYPTO_SHARD } from "@ktrader/kalshi/portfolio"

import type { AccountToRead } from "./books-account"
import type { JobTools } from "./report"
import { sleep } from "./report"

const SECOND = 1_000
const MINUTE = 60 * SECOND
/** The bot reads its cash every 30 seconds and right after a trade. */
const LOOK_AGAIN_MS = 40 * SECOND
/** No difference counts before the third look. */
const LEAST_LOOKS = 3
/** Enough for a payout to come, for the bot to read its cash after it, and for one more trade in between. */
const MOST_LOOKS = 12
/** Until the bot has read its cash once more after a payout may be late. */
const READ_AGAIN_MS = MINUTE

/**
 * The cash by the bot's last status and by Kalshi. Null while no bot trades with real
 * money: its number is then as old as its last run.
 *
 * What differs is looked at again, and only counts when the bot held nothing at two looks
 * in a row and no payout can be on its way. While the bot holds something it goes by its
 * own sum, so an order under way, a trade by hand or a deposit makes a difference that is
 * none. So does a result that is booked: Kalshi may take `PAYOUT_MS` to pay it. Once the
 * bot holds nothing it takes the number of Kalshi (`takeCash` in `apps/bot/src/trader.ts`).
 * Null as well when nothing can be said, and the next run tries again.
 *
 * @param before What the last run found, for how long they have differed.
 */
export async function compareCash(
  { store, clock, deadline, signal }: JobTools,
  { rest, subaccount }: AccountToRead,
  owner: BotOwner,
  before: CashCheck | null
): Promise<CashCheck | null> {
  // Kalshi is left alone while there is nothing to compare its number with.
  if (!(await tradingStatus(store, owner, clock.now()))) return null
  const shard = shardOf((await readBotState(store, owner)).saved)
  let wasIdle = false
  for (let look = 1; look <= MOST_LOOKS; look++) {
    const kalshi = await readCash(rest, { subaccount, shard }, signal)
    const ts = clock.now()
    const status = await tradingStatus(store, owner, ts)
    if (!status) return null
    const found = { ts, booked: status.cash, kalshi }
    if (!isCashOff(found)) return found
    const isIdle =
      status.positions.length === 0 && status.openOrders.length === 0
    const { saved } = await readBotState(store, owner)
    if (
      look >= LEAST_LOOKS &&
      isIdle &&
      wasIdle &&
      ts - lastResultOf(saved) > PAYOUT_MS + READ_AGAIN_MS
    )
      return { ...found, offSince: before?.offSince ?? ts }
    wasIdle = isIdle
    if (ts + LOOK_AGAIN_MS >= deadline) return null
    await sleep(clock, LOOK_AGAIN_MS)
  }
  return null
}

/** The last status of the bot. Null unless it trades with real money right now. */
async function tradingStatus(
  store: JobTools["store"],
  owner: BotOwner,
  now: number
): Promise<BotStatus | null> {
  const status = await readBotStatus(store, owner)
  return status?.mode === "live" &&
    status.runId !== null &&
    status.stopReason === null &&
    !isBotSilent(status.heartbeatTs, now)
    ? status
    : null
}

/** When the bot last booked a result: from then on Kalshi may still have to pay it. */
const lastResultOf = (saved: BotSaved | null): number =>
  Object.values(saved?.account.settled ?? {}).reduce(
    (last, { ts }) => Math.max(last, ts),
    0
  )

/** The exchange that the bot trades on. Its books name one only after it moved (`shardOf` in `apps/bot/src/saved.ts`). */
const shardOf = (saved: object | null): number =>
  saved && "shard" in saved && typeof saved.shard === "number"
    ? saved.shard
    : CRYPTO_SHARD
