/**
 * The cash of every bot with real money, by its books and by Kalshi. Part of the check of
 * the books (`books.ts`).
 *
 * All these bots trade one account, and each holds in its books the cash of its part of it
 * (`@ktrader/core/bots/capital`, `apps/bot/src/shared-capital.ts`). So the job works that
 * part out as the bot does, from what Kalshi says now, and compares every bot on its own.
 * A bot that shares with nobody has the cash of the whole account.
 */
import type { BotStatus, Micros, Position } from "@ktrader/core"
import type { BotStatusDetails } from "@ktrader/core/bot"
import { isBotSilent, PAYOUT_MS } from "@ktrader/core/bot"
import { ALL_CAPITAL, cashOfPart } from "@ktrader/core/bots/capital"
import type { CapitalPart } from "@ktrader/core/bots/capital"
import { withRealMoney } from "@ktrader/core/bots/list"
import type { BotList, ListedBot } from "@ktrader/core/bots/list"
import { legsOf } from "@ktrader/core/plan-legs"
import { endedDays, isCashOff } from "@ktrader/core/records/books-check"
import type { CashCheck } from "@ktrader/core/records/books-check"
import { ownerOfBot, readBotList, readBotStatus } from "@ktrader/db"
import { readBooksCheck, saveBooksCheck } from "@ktrader/db/books-check"
import { readBotState } from "@ktrader/db/bot-state"
import type { BotSaved } from "@ktrader/db/bot-state"
import { readCash, readPositions } from "@ktrader/kalshi/account-record"
import { seriesOf } from "@ktrader/kalshi/coins"
import { DEFAULT_SERIES } from "@ktrader/kalshi/plan-series"
import { CRYPTO_SHARD } from "@ktrader/kalshi/portfolio"

import type { AccountToRead } from "./books-account"
import { AFTER_MS } from "./books-days"
import type { BooksRequest } from "./books-days"
import { sleep } from "./report"

const SECOND = 1_000
const MINUTE = 60 * SECOND
const DAY = 24 * 60 * MINUTE
/** A bot reads its cash every 30 seconds and right after a trade. */
const LOOK_AGAIN_MS = 40 * SECOND
/** No difference counts before the third look. */
const LEAST_LOOKS = 3
/** Enough for a payout to come, for the bot to read its cash after it, and for one more trade in between. */
const MOST_LOOKS = 12
/** Until the bot has read its cash once more after a payout may be late. */
const READ_AGAIN_MS = MINUTE

/** A bot whose cash has to be compared now. */
interface CashDue {
  bot: ListedBot
  /** What the last run found, for how long they have differed. */
  before: CashCheck | null
}

/** One bot with real money as it says of itself. */
interface BotNow {
  bot: ListedBot
  status: (BotStatus & BotStatusDetails) | null
  saved: BotSaved | null
  /** Whether it trades with real money right now. Its number is as old as its last run otherwise. */
  isTrading: boolean
}

/** Of each bot once a day, and every hour while it differs, so that the page says when that is over. */
export async function compareRealCash(request: BooksRequest): Promise<void> {
  const { store, clock, viewer, account } = request
  const now = clock.now()
  const newestEnd = endedDays(now - 2 * DAY, now - AFTER_MS).at(-1)?.to ?? now
  const list = await readBotList(store, viewer)
  if (!list)
    throw new Error(
      "The list of the bots cannot be read, so nobody knows which of them share the account."
    )
  const bots = withRealMoney(list.bots)
  const due: CashDue[] = []
  for (const bot of bots) {
    const saved = await readBooksCheck(store, ownerOfBot(viewer, bot))
    const before = saved?.cash ?? null
    if (!before || before.ts < newestEnd || isCashOff(before))
      due.push({ bot, before })
  }
  if (due.length === 0) return
  if ("problem" in account) throw new Error(account.problem)
  await compareCash(request, account, bots, due)
}

/**
 * Keeps for each of these bots what its last status and Kalshi say. Nothing for one that
 * does not trade, and for one about which nothing can be said: the next run tries again.
 *
 * What differs is looked at again, and only counts when at two looks in a row the bot held
 * nothing and Kalshi's number was the same, and no payout can be on its way. While the bot
 * holds something it may go by its own sum, so an order under way, a trade by hand or a
 * deposit makes a difference that is none. So does a result that is booked: Kalshi may take
 * `PAYOUT_MS` to pay it. A trade of another bot, or another share, moves Kalshi's number for
 * this one, which then needs a moment to read it (`takeCash` in `apps/bot/src/trader.ts`).
 *
 * @param bots All that share the account.
 */
async function compareCash(
  request: BooksRequest,
  account: AccountToRead,
  bots: BotList,
  due: readonly CashDue[]
): Promise<void> {
  const { store, clock, viewer, deadline, signal } = request
  /** The last look at a bot, when it held nothing: what Kalshi said for it. */
  const calm = new Map<string, Micros>()
  let open = [...due]
  let known = await readBots(request, bots)
  for (let look = 1; look <= MOST_LOOKS; look++) {
    const trading = (id: string): BotNow | undefined =>
      known.find(({ bot, isTrading }) => isTrading && bot.id === id)
    // Kalshi is left alone while there is nothing to compare its number with.
    open = open.filter(({ bot }) => trading(bot.id))
    if (open.length === 0) return
    const shards = open.map(({ bot }) =>
      shardOf(trading(bot.id)?.saved ?? null)
    )
    const accounts = await readAccounts(account, new Set(shards), signal)
    const ts = clock.now()
    // After Kalshi has answered, so that no bot knows less than it did.
    known = await readBots(request, bots)
    const all = new Set(known.flatMap(seriesClaimed))
    const isDone = async ({ bot, before }: CashDue): Promise<boolean> => {
      const one = trading(bot.id)
      // Its number is of no use any more.
      if (!one?.status) return true
      const { status, saved } = one
      const last = calm.get(bot.id)
      calm.delete(bot.id)
      const part = partOf(status)
      const there = accounts.get(shardOf(saved))
      // It has not looked at the account yet, or went to another exchange just now.
      if (!part || !there) return false
      const own = new Set(seriesClaimed(one))
      const { cash } = cashOfPart(there, part, { own, all }, seriesOf)
      const found: CashCheck = {
        ts,
        booked: status.cash,
        kalshi: cash,
        ...(part.of !== part.whole && { part }),
      }
      const keep = async (check: CashCheck): Promise<true> => {
        await saveBooksCheck(store, ownerOfBot(viewer, bot), { cash: check })
        return true
      }
      if (!isCashOff(found)) return keep(found)
      if (status.positions.length > 0 || status.openOrders.length > 0)
        return false
      calm.set(bot.id, cash)
      return look >= LEAST_LOOKS &&
        last === cash &&
        ts - lastResultOf(saved) > PAYOUT_MS + READ_AGAIN_MS
        ? keep({ ...found, offSince: before?.offSince ?? ts })
        : false
    }
    const left: CashDue[] = []
    for (const one of open) if (!(await isDone(one))) left.push(one)
    open = left
    if (open.length === 0 || ts + LOOK_AGAIN_MS >= deadline) return
    await sleep(clock, LOOK_AGAIN_MS)
  }
}

/** What the account has on each of these exchanges of Kalshi. */
async function readAccounts(
  { rest, subaccount }: AccountToRead,
  shards: ReadonlySet<number>,
  signal?: AbortSignal
): Promise<Map<number, { cash: Micros; positions: Position[] }>> {
  const read = async (shard: number) => {
    const [cash, positions] = await Promise.all([
      readCash(rest, { subaccount, shard }, signal),
      readPositions(rest, { subaccount, shard }, signal),
    ])
    return [shard, { cash, positions }] as const
  }
  return new Map(await Promise.all([...shards].map(read)))
}

const readBots = (
  { store, clock, viewer }: BooksRequest,
  bots: BotList
): Promise<BotNow[]> =>
  Promise.all(
    bots.map(async (bot) => {
      const owner = ownerOfBot(viewer, bot)
      const [status, { saved }] = await Promise.all([
        readBotStatus(store, owner),
        readBotState(store, owner),
      ])
      const isTrading =
        status?.mode === "live" &&
        status.runId !== null &&
        status.stopReason === null &&
        !isBotSilent(status.heartbeatTs, clock.now())
      return { bot, status, saved, isTrading }
    })
  )

/** The part of the account that a bot goes by. Null before it has looked at the account for the first time. */
function partOf({ capital, listed }: BotStatusDetails): CapitalPart | null {
  if (capital) return { of: capital.of, whole: capital.whole }
  // A process from before the list of bots knows of no other bot, and runs none.
  return listed ? null : ALL_CAPITAL
}

/**
 * The series on which a bot's positions are its part of the capital: as it tells the
 * others (`Crew.claims` in `apps/bot/src/crew.ts`), what its run trades and what it holds.
 */
function seriesClaimed({ bot, status, saved }: BotNow): string[] {
  if (bot.series !== null) return [bot.series]
  const run = saved?.run?.endedTs === null ? saved.run : null
  const legs =
    run &&
    (run.legs ??
      legsOf(
        { kind: "rule", rule: run.rule, counted: run.counted, checksum: null },
        DEFAULT_SERIES
      ))
  return [
    ...(legs ?? []).flatMap(({ markets }) => markets.map((one) => one.series)),
    ...[...(status?.positions ?? []), ...(status?.openOrders ?? [])].map(
      ({ ticker }) => seriesOf(ticker)
    ),
  ]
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
