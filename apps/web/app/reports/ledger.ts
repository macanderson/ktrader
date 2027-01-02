/**
 * Reads the whole ledger of the owner's account at Kalshi for a statement: every fill,
 * settlement, deposit, withdrawal and credit, today's cash, and who placed each order.
 * It only reads, with the web app's read key, which never leaves this server.
 *
 * An order is a bot's when ktrader booked a fill of it, or when it carries a name of its
 * owner's: a program gives every order one, and Kalshi's own pages give none. What was
 * placed by hand is everything else.
 *
 * The balance is the cash of all subaccounts on all of Kalshi's exchanges together, as
 * on every page.
 */
import { endingOf } from "@ktrader/core"
import type {
  AccountLedger,
  LedgerFill,
  LedgerTransfer,
  MarketEnd,
  PlacedBy,
} from "@ktrader/core/records/statement-cash"
import {
  readCredits,
  readFillsEver,
  readOrderNamesEver,
  readSettlementsEver,
  readTransfers,
} from "@ktrader/kalshi/account-ledger"
import type { Credit, Transfer } from "@ktrader/kalshi/account-ledger"
import { readAllCash } from "@ktrader/kalshi/account-record"
import type { ReadOnlyRest } from "@ktrader/kalshi/account-record"
import type { KalshiRest } from "@ktrader/kalshi/rest"

/** The most markets that Kalshi takes in one request. */
const MARKETS_AT_ONCE = 100
/** An order can rest this long before its first fill. No contract that ktrader trades runs longer. */
const ORDER_BEFORE_FILL_MS = 7 * 86_400_000

export interface LedgerSources {
  /** Signed with the read key. */
  account: ReadOnlyRest
  /**
   * Kalshi's public markets, for the results of the markets that the account traded. Named
   * `rest` so that `sealed-readers.test.ts` sees the reading and holds its reason.
   */
  rest: Pick<KalshiRest, "markets">
  /** The ids of the orders that ktrader booked a fill of. Null without a database. */
  bookedOrders(): Promise<ReadonlySet<string> | null>
  signal?: AbortSignal
}

const STATES: Record<Transfer["status"], LedgerTransfer["state"]> = {
  applied: "done",
  pending: "waiting",
  failed: "failed",
  // A deposit that the bank took back did not stay in the account.
  returned: "failed",
}

const transferOf = ({
  finalizedTs: _,
  status,
  ...transfer
}: Transfer): LedgerTransfer => ({ ...transfer, state: STATES[status] })

const creditOf = ({ id, ts, amount, ...credit }: Credit): LedgerTransfer => ({
  ...{ id, kind: "credit", ts, amount, fee: 0 },
  method: credit.reason || credit.type,
  state: credit.isApplied ? "done" : "waiting",
})

/** How the markets ended that the list of settlements does not name: first among the new ones, then in the archive. */
async function readEnds(
  { rest, signal }: Pick<LedgerSources, "rest" | "signal">,
  tickers: readonly string[]
): Promise<Record<string, MarketEnd>> {
  const ends: Record<string, MarketEnd> = {}
  for (const archive of [false, true]) {
    const open = tickers.filter((ticker) => !(ticker in ends))
    for (let at = 0; at < open.length; at += MARKETS_AT_ONCE) {
      const some = open.slice(at, at + MARKETS_AT_ONCE)
      const found = await rest.markets({ tickers: some, archive }, signal)
      for (const { spec, settledTs } of found)
        ends[spec.ticker] = {
          result: endingOf(spec),
          ts: settledTs ?? spec.closeTs,
        }
    }
  }
  return ends
}

export async function readLedger(
  sources: LedgerSources
): Promise<AccountLedger> {
  const { account, signal } = sources
  const [fills, settlements, transfers, credits, cash, booked] =
    await Promise.all([
      readFillsEver(account, signal),
      readSettlementsEver(account, signal),
      readTransfers(account, signal),
      readCredits(account, signal),
      readAllCash(account, signal),
      sources.bookedOrders(),
    ])

  const isNamed = (fill: (typeof fills)[number]): boolean =>
    fill.clientId !== null || Boolean(booked?.has(fill.orderId))
  const unnamed = fills.filter((fill) => !isNamed(fill))
  // Kalshi's fills name the order and not its owner's name for it, so the orders are asked.
  const names = new Map(
    unnamed.length === 0
      ? []
      : (
          await readOrderNamesEver(
            account,
            Math.min(...unnamed.map(({ ts }) => ts)) - ORDER_BEFORE_FILL_MS,
            signal
          )
        ).map(({ orderId, clientId }) => [orderId, clientId])
  )
  const placedBy = (fill: (typeof fills)[number]): PlacedBy | null => {
    if (isNamed(fill)) return "bot"
    const name = names.get(fill.orderId)
    return name === undefined ? null : name === null ? "manual" : "bot"
  }

  const settled = new Set(settlements.map(({ ticker }) => ticker))
  const unsettled = [...new Set(fills.map(({ ticker }) => ticker))].filter(
    (ticker) => !settled.has(ticker)
  )
  return {
    fills: fills.map((fill): LedgerFill => ({
      ...{ id: fill.id, orderId: fill.orderId, ticker: fill.ticker },
      ...{ book: fill.book, price: fill.price, qty: fill.qty, fee: fill.fee },
      ...{ maker: fill.maker, ts: fill.ts, subaccount: fill.subaccount },
      by: placedBy(fill),
    })),
    settlements: settlements.map(({ ticker, ts, result, paid, fee }) => ({
      ...{ ticker, ts, result, paid, fee },
    })),
    ends: await readEnds(sources, unsettled),
    transfers: [...transfers.map(transferOf), ...credits.map(creditOf)],
    cash: cash.reduce((sum, place) => sum + place.cash, 0),
  }
}
