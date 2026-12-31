/**
 * Completes the books of a bot whose disk is gone. The Blob store has them as they
 * were at the last copy, and orders may have left after that. Kalshi knows them by
 * the ids that this bot gave them, so it is asked before anybody takes the lease.
 *
 * Only what is certain goes into the books: that the order exists. It goes in as
 * one whose end nobody has seen, the same as an order that was open when a process
 * died. The start of the place to trade then finds out what it filled, and the
 * trader books that. So there is one way to take in a lost order, not two.
 */
import { UNKNOWN_SHARD } from "@ktrader/core"
import type { MarketSpec, OrderStatus } from "@ktrader/core"
import { tallyKey } from "@ktrader/core/edge-track"
import { newClientId } from "@ktrader/core/risk/order-machine"
import type { TrackedOrder } from "@ktrader/core/risk/order-machine"
import { marketKey } from "@ktrader/core/rules/ladder"
import { NEW_RULE_STATE, sinceTurn } from "@ktrader/core/sim/rule-engine"
import { ruleKey } from "@ktrader/core/plan-legs"
import type { BotSaved, LostJournal } from "@ktrader/db"
import {
  botFolder,
  memoryStore,
  readBotState,
  replaceBotState,
} from "@ktrader/db"
import type { KalshiHosts } from "@ktrader/kalshi/hosts"
import { orderReportFrom } from "@ktrader/kalshi/order-wire"
import type { OrderReport } from "@ktrader/kalshi/order-wire"
import { listsCompleteUntil, ordersEverywhere } from "@ktrader/kalshi/portfolio"
import { KalshiRest } from "@ktrader/kalshi/rest"
import { authHeaders } from "@ktrader/kalshi/sign"
import type { KalshiCredentials } from "@ktrader/kalshi/sign"

import { noteOpening } from "./edge"
import type { EdgeBooks } from "./edge"
import { legOfOrder } from "./legs"
import type { Log } from "./log"
import { booksOf, runIdOf, shardOf } from "./saved"
import type { Books } from "./saved"

/** Our clock and Kalshi's may differ by less than this. Orders that the books know are left out by their ids. */
const EARLIER_MS = 60_000
/** The last order of a holder has arrived this long before its lease ends, or never will: `ROOM_MS` less the 30 seconds that Kalshi takes a signature. */
const ARRIVED_MS = 5_000

/** What is asked of an exchange here. All of it only reads. */
export interface OrderBookkeeper {
  /** Every order on the account from `fromTs` on, on all of Kalshi's exchanges. Throws unless the list is complete up to `untilTs`. */
  orders(fromTs: number, untilTs: number): Promise<OrderReport[]>
  market(ticker: string): Promise<MarketSpec | null>
}

/**
 * Asks Kalshi. Without `allowLive`, the client behind it cannot change anything there.
 *
 * `subaccount` is the one that the gateway trades in, and it has no default on
 * purpose: orders looked for in the wrong one are simply not there.
 */
export function kalshiBookkeeper(
  credentials: KalshiCredentials,
  hosts: KalshiHosts,
  now: () => number,
  subaccount: number | undefined
): OrderBookkeeper {
  const rest = new KalshiRest({
    hosts,
    sign: (method, path, ts) => authHeaders(credentials, method, path, ts),
    now,
    timeoutMs: 5_000,
    tries: 2,
  })
  return {
    async orders(fromTs, untilTs) {
      // Read first: the list that comes after it is at least as new.
      if ((await listsCompleteUntil(rest)) < untilTs)
        throw new Error("Kalshi's list of our orders is not complete yet.")
      // The bot may have gone to another exchange since the last copy of its books.
      const rows = await ordersEverywhere(rest, subaccount ?? 0, fromTs)
      return rows.map(orderReportFrom)
    },
    async market(ticker) {
      const rows = await rest.markets({ tickers: [ticker] })
      return rows.find(({ spec }) => spec.ticker === ticker)?.spec ?? null
    },
  }
}

export interface RecoveryOptions {
  /** The account that these books trade on, or one sentence that says why it cannot be asked. */
  bookkeeper: (
    mode: "demo" | "live",
    books: Books
  ) => Promise<OrderBookkeeper | string>
  log: Log
}

/** For `journalStore`. Throws when the exchange cannot say what was sent. */
export function bookRecovery({ bookkeeper, log }: RecoveryOptions) {
  return async (text: string, lost: LostJournal): Promise<string> => {
    const { owner, savedTs, leaseUntil } = lost
    const shelf = memoryStore()
    const name = `${botFolder(owner)}state.json`
    const etag = await shelf.write(name, text)
    const { saved } = await readBotState(shelf, owner)
    // The trader reads the same text and says what is wrong with it.
    if (!saved) return text
    const from = new Date(savedTs).toISOString()
    if (saved.mode === "paper") {
      log(
        "warn",
        `The disk of the last process is not here. The paper books go on from ${from}. Paper orders after that are lost.`,
        { event: "books_recovered", runId: saved.run?.id }
      )
      return text
    }
    const exchange = await bookkeeper(saved.mode, booksOf(saved).books)
    if (typeof exchange === "string")
      throw new Error(
        `The disk of the last process is not here, and the exchange cannot be asked what it sent. ${exchange}`
      )
    const reports = await exchange.orders(
      savedTs - EARLIER_MS,
      leaseUntil - ARRIVED_MS
    )
    const found = await withLostOrders(saved, reports, (ticker) =>
      exchange.market(ticker)
    )
    log(
      "warn",
      `The disk of the last process is not here. The books go on from ${from}. Kalshi was asked for later orders: ${found.count} were missing.`,
      { event: "books_recovered", runId: saved.run?.id }
    )
    if ((await replaceBotState(shelf, owner, found.saved, etag)) === null)
      throw new Error("The books could not be completed.")
    const whole = await shelf.read(name)
    return new TextDecoder().decode(whole?.body)
  }
}

/**
 * The books with every order in them that one of their runs sent and that they do
 * not know. They go on where the newest of these went: the bot is on one of
 * Kalshi's exchanges at a time, and looks for its orders there.
 */
export async function withLostOrders(
  saved: BotSaved & Pick<Books, "shard">,
  reports: readonly OrderReport[],
  market: (ticker: string) => Promise<MarketSpec | null>
): Promise<{
  saved: BotSaved & Pick<Books, "edge" | "shard">
  count: number
}> {
  const { books } = booksOf(saved)
  const runIds = [
    ...(books.run ? [books.run.id] : []),
    ...books.pastRuns.map(({ row }) => row.id),
  ]
  const ledger = { ...saved.ledger }
  const markets = { ...saved.markets }
  const rules = { ...saved.rules }
  let { edge } = books
  /** The turns that were counted, so that two orders of one turn count once. */
  const turns = new Set<string>()
  let count = 0
  let newest: { ts: number; shard: number } | null = null
  for (const report of reports) {
    const { clientId, ticker } = report
    if (clientId === null || Object.hasOwn(ledger, clientId)) continue
    const runId = runIdOf(clientId, runIds)
    if (runId === null) continue
    count += 1
    // A sale after a stop. Its number is a time, and no rule counts it.
    const isSale = clientId.startsWith(`${runId}x-`)
    // An order that is over and traded nothing changes nothing. Its number is still used up.
    const isKept = report.isOpen !== false || report.filledQty > 0
    const { run } = saved
    const isCounted = !isSale && run?.id === runId
    // Only these need the market. One that Kalshi no longer lists must not hold up the lease for nothing.
    if (!isKept && !isCounted) continue
    const spec = markets[ticker] ?? (await market(ticker))
    if (spec === null)
      throw new Error(`Kalshi does not say what the market ${ticker} is.`)
    const ts = report.createdTs ?? 0
    const { shard } = spec
    if (shard !== UNKNOWN_SHARD && (newest === null || ts > newest.ts))
      newest = { ts, shard }
    if (isKept) {
      markets[ticker] = spec
      ledger[clientId] = trackedFrom(clientId, report, isSale)
      // Nobody knows what the rule expected of it, so its market is left out of the measure. A rule's own sale looks like a buy here, and leaves it out too.
      const tally = isSale ? null : tallyOf(books, edge, report)
      if (tally !== null) edge = noteOpening(edge, clientId, tally, null)
    }
    if (!isCounted) continue

    const leg = legOfOrder(run, { clientId, ticker })
    const rule = run.legs?.find(({ id }) => id === leg)?.rule ?? run.rule
    const key = ruleKey(leg, marketKey(rule, spec))
    const before = rules[key] ?? NEW_RULE_STATE
    const number = Number(/-(\d+)$/.exec(clientId)?.[1] ?? 0)
    let { entries } = before
    if (rule.every !== undefined && report.createdTs !== null) {
      const late = sinceTurn(rule.every * 1_000, spec.closeTs, report.createdTs)
      const turn = `${key}@${report.createdTs - late}`
      const bidsFirst =
        rule.order.kind === "take" && rule.order.bidFirst !== undefined
      if (!turns.has(turn) && (!bidsFirst || report.filledQty > 0)) {
        turns.add(turn)
        entries += 1
      }
    }
    rules[key] = { ...before, entries, sent: Math.max(before.sent, number) }
  }
  const shard = newest?.shard ?? shardOf(books)
  return {
    saved: {
      ...saved,
      ledger,
      markets,
      rules,
      edge,
      ...(shard !== shardOf(books) && { shard }),
    },
    count,
  }
}

/**
 * The tally that a lost order belongs to. Null for an order of an earlier run that
 * nothing is measured of on this market: then there is nothing to leave out.
 */
function tallyOf(
  { run }: Pick<Books, "run">,
  { open }: Pick<EdgeBooks, "open">,
  { clientId, ticker }: OrderReport
): string | null {
  if (clientId === null) return null
  const first = clientId.replace(/\d+$/, "1")
  const measured = Object.entries(open[ticker] ?? {}).find(
    ([buyer]) => newClientId(buyer, ticker, 1) === first
  )
  if (measured) return measured[1].key
  if (!run || runIdOf(clientId, [run.id]) === null) return null
  const leg = legOfOrder(run, { clientId, ticker })
  const rule = run.legs?.find(({ id }) => id === leg)?.rule ?? run.rule
  return tallyKey(run.mode, rule, leg ?? undefined)
}

function trackedFrom(
  clientId: string,
  report: OrderReport,
  isSale: boolean
): TrackedOrder {
  const { ticker, book, price, expiresTs, orderId } = report
  const createdTs = report.createdTs ?? 0
  const status: OrderStatus = "unknown"
  return {
    order: {
      clientId,
      ticker,
      book,
      price,
      qty: report.qty,
      tif: expiresTs === null ? "ioc" : "gtc",
      postOnly: false,
      reduceOnly: isSale,
      expiresTs,
      reason: "Found at the exchange after the disk was lost.",
      orderId,
      status,
      filledQty: 0,
      avgPrice: null,
      fees: 0,
      createdTs,
      updatedTs: createdTs,
      error: null,
    },
    until: expiresTs,
    booked: 0,
    mayHaveClosed: 0,
  }
}
