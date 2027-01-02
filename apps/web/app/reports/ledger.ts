/**
 * Reads the whole ledger of a tenant's account at Kalshi for a statement: every fill,
 * settlement, deposit, withdrawal, credit and move of cash, today's cash, and who placed each
 * order. It only reads, with that tenant's read key, which never leaves this server.
 *
 * Kalshi takes old rows out of its lists, so `@ktrader/db/statement-kept` keeps what was read.
 * With that, only the newest fills are asked for again, and what Kalshi lists no more is there
 * all the same.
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
  LedgerTransfer,
  MarketEnd,
  PlacedBy,
} from "@ktrader/core/records/statement-cash"
import {
  type FreshHistory,
  joined,
  type KeptFill,
  type KeptHistory,
} from "@ktrader/db/statement-kept"
import {
  readCredits,
  readExchangeMoves,
  readFillsEver,
  readOrderNamesEver,
  readSettlementsEver,
  readSubaccountMoves,
  readTransfers,
} from "@ktrader/kalshi/account-ledger"
import type { CashMove, Credit, Transfer } from "@ktrader/kalshi/account-ledger"
import { readAllCash } from "@ktrader/kalshi/account-record"
import type { ReadOnlyRest } from "@ktrader/kalshi/account-record"
import { KalshiError } from "@ktrader/kalshi/rest"
import type { KalshiRest } from "@ktrader/kalshi/rest"

/** The most markets that Kalshi takes in one request. */
const MARKETS_AT_ONCE = 100
const DAY_MS = 86_400_000
/** An order can rest this long before its first fill. No contract that ktrader trades runs longer. */
const ORDER_BEFORE_FILL_MS = 7 * DAY_MS
/** A fill can come into Kalshi's list late, so the last days are read again each time. */
const READ_AGAIN_MS = 2 * DAY_MS

/** How often the lists are read anew when the cash moved meanwhile. An account that trades all the time has to end too. */
const READ_LISTS_AGAIN = 2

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
  /** What earlier readings found. Left out: nothing. */
  kept?: KeptHistory
  /** Now. Left out, the reading has no time and no cash of it is kept. */
  now?: number
  signal?: AbortSignal
}

/** The lists that Kalshi did not give, in words, with its answer. */
export type Unread = NonNullable<AccountLedger["unread"]>

export const NOTHING_KEPT: KeptHistory = {
  ...{ fills: [], settlements: [], transfers: [], entered: [], looks: [] },
  ...{ ends: {}, readTs: 0 },
}

const STATES: Record<Transfer["status"], LedgerTransfer["state"]> = {
  applied: "done",
  pending: "waiting",
  failed: "failed",
  // A deposit that the bank took back did not stay in the account.
  returned: "returned",
}

/** Kalshi's documents say that the cash moves when a payment is applied. A bank transfer takes days until then. */
const transferOf = ({
  finalizedTs,
  status,
  ts,
  ...transfer
}: Transfer): LedgerTransfer => ({
  ...transfer,
  ts: status === "applied" ? (finalizedTs ?? ts) : ts,
  state: STATES[status],
})

const creditOf = ({ id, ts, amount, ...credit }: Credit): LedgerTransfer => ({
  // Kalshi has no list of interest. It can only say so in the words of a credit.
  kind: /interest/i.test(`${credit.type} ${credit.reason}`)
    ? "interest"
    : "credit",
  ...{ id, ts, amount, fee: 0 },
  method: credit.reason || credit.type,
  state: credit.isApplied ? "done" : "waiting",
})

const moveOf = ({
  id,
  ts,
  amount,
  words,
  status,
  way,
}: CashMove): LedgerTransfer => ({
  ...{ id, kind: "move", ts, amount, fee: 0, method: words },
  state: STATES[status],
  ...(way && { way }),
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

/** Kalshi's answer in a few words, without an address or a key. */
const answerOf = (error: unknown): string =>
  error instanceof KalshiError && error.status !== null
    ? `Kalshi answered with status ${error.status}`
    : "Kalshi did not answer"

/** What Kalshi says now. The lists that a statement can do without may fail: then they are named. */
async function readNew(
  sources: LedgerSources,
  kept: KeptHistory
): Promise<{ fresh: FreshHistory; unread: Unread }> {
  const { account, signal, now } = sources
  const unread: { list: string; problem: string }[] = []
  const orNone = <T>(list: string, read: Promise<T[]>): Promise<T[]> =>
    read.catch((error: unknown) => {
      unread.push({ list, problem: answerOf(error) })
      return []
    })
  const last = Math.max(0, ...kept.fills.map(({ ts }) => ts))
  const readLists = () => {
    unread.length = 0
    return Promise.all([
      readFillsEver(
        account,
        signal,
        last === 0 ? undefined : last - READ_AGAIN_MS
      ),
      readSettlementsEver(account, signal),
      readTransfers(account, signal),
      orNone("Credits", readCredits(account, signal)),
      orNone("Moves between subaccounts", readSubaccountMoves(account, signal)),
      orNone(
        "Moves between Kalshi's exchanges",
        readExchangeMoves(account, signal)
      ),
    ])
  }
  const readCash = async (): Promise<number> =>
    (await readAllCash(account, signal)).reduce((sum, one) => sum + one.cash, 0)

  // A market that pays while the lists are read is in one of them and not in the cash, or the other
  // way round, and would look like money that nobody can explain. So the cash has to stand still.
  let cash = await readCash()
  let lists = await readLists()
  for (let again = 0; again < READ_LISTS_AGAIN; again++) {
    const before = cash
    cash = await readCash()
    if (cash === before) break
    lists = await readLists()
  }
  const [fills, settlements, transfers, credits, moves, shifts] = lists
  const booked = await sources.bookedOrders()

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
  return {
    unread,
    fresh: {
      fills: fills.map((fill): KeptFill => ({
        ...{ id: fill.id, orderId: fill.orderId, ticker: fill.ticker },
        ...{ book: fill.book, price: fill.price, qty: fill.qty, fee: fill.fee },
        ...{ maker: fill.maker, ts: fill.ts, subaccount: fill.subaccount },
        by: placedBy(fill),
        clientId: fill.clientId ?? names.get(fill.orderId) ?? null,
      })),
      settlements: settlements.map(({ ticker, ts, result, paid }) => ({
        ...{ ticker, ts, result, paid },
      })),
      transfers: [
        ...transfers.map(transferOf),
        ...credits.map(creditOf),
        ...moves.map(moveOf),
        ...shifts.map(moveOf),
      ],
      look: { ts: now ?? 0, cash },
      ends: {},
      readTs: now ?? 0,
    },
  }
}

export interface LedgerRead {
  history: KeptHistory
  /** What is new in it, for `keepHistory`. */
  fresh: FreshHistory
  cash: number
  unread: Unread
}

/** What Kalshi says now, together with what was kept of earlier readings. */
export async function readHistory(sources: LedgerSources): Promise<LedgerRead> {
  const kept = sources.kept ?? NOTHING_KEPT
  const { fresh, unread } = await readNew(sources, kept)
  const history = joined(kept, fresh)
  const known = new Set([
    ...history.settlements.map(({ ticker }) => ticker),
    ...Object.keys(history.ends),
  ])
  const unsettled = [
    ...new Set(history.fills.map(({ ticker }) => ticker)),
  ].filter((ticker) => !known.has(ticker))
  const found = await readEnds(sources, unsettled)
  // One that is still open is asked again the next time.
  const ends = Object.fromEntries(
    Object.entries(found).filter(([, { result }]) => result !== null)
  )
  return {
    history: { ...history, ends: { ...history.ends, ...ends } },
    fresh: { ...fresh, ends },
    cash: fresh.look?.cash ?? 0,
    unread,
  }
}

/** What is kept, as the core counts it. */
export const ledgerOf = (
  { fills, settlements, ends, transfers, entered, looks }: KeptHistory,
  cash: number | null,
  unread: Unread = []
): AccountLedger => ({
  fills: fills.map(({ clientId: _, ...fill }) => fill),
  ...{ settlements, ends, looks, cash, unread },
  transfers: [...transfers, ...entered],
})

export async function readLedger(
  sources: LedgerSources
): Promise<AccountLedger> {
  const { history, cash, unread } = await readHistory(sources)
  return ledgerOf(history, cash, unread)
}
