/**
 * The ledger of bots on paper, in the same form as that of the account at Kalshi: the fills
 * that ktrader booked are its trades, and the play money that an account began with is its
 * deposit. Each bot has an account of its own, so a market that two of them traded is never
 * set off between them.
 *
 * The settings of a bot say what its account began with and when. An account from before that
 * moment began with the same sum as far as anybody knows, so that line is marked as worked out.
 * What the bot says its cash is now closes the ledger, and what the lines do not explain of it
 * shows as unexplained, as with real money.
 */
import type {
  AccountLedger,
  LedgerTransfer,
} from "@ktrader/core/records/statement-cash"
import { cashLinesOf } from "@ktrader/core/records/statement-cash"
import {
  type DocumentStore,
  type Db,
  ownerOfBot,
  readBotStatus,
  type Viewer,
} from "@ktrader/db"
import { notedMarkets } from "@ktrader/db/payouts"
import { type BookedFills, listBookedFills } from "@ktrader/db/statement-rows"

import type { placedOrders } from "./names"

/** What a bot says of its paper account. */
export interface PaperAccount {
  bot: string
  /** The play money that the account began with. Null when its settings do not say. */
  began: number | null
  /** When somebody last asked for a new account. 0 for never. */
  openedTs: number
  cash: number | null
}

export async function readPaperAccounts(
  store: DocumentStore,
  viewer: Viewer,
  bots: readonly string[]
): Promise<PaperAccount[]> {
  return Promise.all(
    bots.map(async (bot) => {
      const found = await readBotStatus(
        store,
        ownerOfBot(viewer, { id: bot, side: "paper" })
      )
      // What another bot names is no play money, such as the cash at Kalshi.
      const status = found?.mode === "paper" ? found : null
      return {
        bot,
        began: status?.money?.bankroll || null,
        openedTs: status?.paperOpenedTs ?? 0,
        cash: status?.cash ?? null,
      }
    })
  )
}

export const readPaperFills = async (
  db: Db,
  store: DocumentStore,
  viewer: Viewer
): Promise<BookedFills> =>
  listBookedFills(db, viewer, "paper", await notedMarkets(store))

/** The play money of one bot, as the lines that put it into the account. */
function startsOf(
  { bot, began, openedTs, cash }: PaperAccount,
  fills: AccountLedger["fills"],
  ends: AccountLedger["ends"]
): LedgerTransfer[] {
  const { lines } = cashLinesOf({
    ...{ fills, ends, settlements: [], transfers: [], cash: null },
  })
  const first = lines.at(0)
  const made = (until: number): number =>
    lines.reduce((sum, line) => sum + (line.ts < until ? line.cash : 0), 0)
  const start = (
    id: string,
    ts: number,
    amount: number,
    method: string,
    isWorkedOut: boolean
  ): LedgerTransfer => ({
    ...{ id: `${bot}:${id}`, kind: "start", ts, amount, fee: 0, method },
    state: "done",
    source: isWorkedOut ? "worked_out" : "exchange",
  })
  const opens = Math.max(openedTs, 0)
  if (began === null)
    return first && cash !== null
      ? [
          start(
            "first",
            first.ts,
            cash - made(Infinity),
            "Play money, worked out from the cash now",
            true
          ),
        ]
      : []
  if (!first)
    return opens > 0 ? [start("new", opens, began, "Play money", false)] : []
  if (opens <= first.ts)
    return [
      start(
        "new",
        Math.min(opens || first.ts, first.ts),
        began,
        "Play money",
        opens === 0
      ),
    ]
  return [
    start("first", first.ts, began, "Play money of the account before", true),
    start(
      "new",
      opens,
      -made(opens),
      "A new account with the play money again",
      true
    ),
  ]
}

/** @param accounts Of the bots that the statement is about, each once. */
export function paperLedger(
  { fills, ends }: BookedFills,
  accounts: readonly PaperAccount[],
  whoPlaced: ReturnType<typeof placedOrders>
): AccountLedger {
  const own = new Map(
    accounts.map(({ bot }): [string, AccountLedger["fills"][number][]] => [
      bot,
      [],
    ])
  )
  // Every bot is an account of its own. The number only keeps them apart.
  const places = new Map(accounts.map(({ bot }, at) => [bot, at]))
  for (const { runId, clientId, ...fill } of fills) {
    const { bot, strategy } = whoPlaced({
      runId,
      clientId,
      ticker: fill.ticker,
    })
    if (bot === null) continue
    own.get(bot)?.push({
      ...{ ...fill, by: "bot", bot, strategy },
      subaccount: places.get(bot) ?? null,
    })
  }
  const isKnown = accounts.every(({ cash }) => cash !== null)
  return {
    fills: [...own.values()].flat().sort((a, b) => a.ts - b.ts),
    ...{ ends, settlements: [] },
    transfers: accounts.flatMap((account) =>
      startsOf(account, own.get(account.bot) ?? [], ends)
    ),
    cash: isKnown
      ? accounts.reduce((sum, { cash }) => sum + (cash ?? 0), 0)
      : null,
  }
}
