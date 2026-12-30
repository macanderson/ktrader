/**
 * Compares what ktrader booked with what Kalshi says, once for every day of New York.
 *
 * With real money that is the account at Kalshi, in the subaccount that the bot trades
 * in: the orders with their fees, what every market paid, and the cash. Every request
 * is a GET. The bot takes its cash from Kalshi all day long, so a fee that it booked
 * wrong would leave no trace there: only this check finds it. On paper it is the result
 * of every market that was traded.
 *
 * A day is compared some hours after it ended, when its results are in, and again every
 * hour for three days while something differs or a result is missing. What was found is
 * in `books-check.json` beside the bot's own documents (`@ktrader/db/books-check`). The
 * Bot page shows it, and `booksProblems` says it to `/api/jobs/health`, which sends the
 * messages. The math is in `@ktrader/core/records/books-check`.
 */
import { endingOf } from "@ktrader/core"
import type { BotSide, BotStatus } from "@ktrader/core"
import { isBotSilent } from "@ktrader/core/bot"
import {
  booksAgreement,
  compareAccount,
  compareResults,
  endedDays,
  isCashOff,
} from "@ktrader/core/records/books-check"
import type {
  BooksCheck,
  BooksDay,
  CashCheck,
  DayRange,
  OrderBooks,
  PublishedResult,
} from "@ktrader/core/records/books-check"
import type { BotOwner, Db, Viewer } from "@ktrader/db"
import { notedPayouts, readBotStatus } from "@ktrader/db"
import { readBotState } from "@ktrader/db/bot-state"
import {
  listBookedMarkets,
  listBookedOrders,
  listRunStarts,
  readBooksCheck,
  saveBooksCheck,
} from "@ktrader/db/books-check"
import { isOrderOf } from "@ktrader/db/deleted-runs"
import {
  readCash,
  readFills,
  readOrderNames,
  readSettlements,
} from "@ktrader/kalshi/account-record"
import type { ReadOnlyRest } from "@ktrader/kalshi/account-record"
import type { FillReport } from "@ktrader/kalshi/order-wire"
import { createBudget } from "@ktrader/kalshi/budget"
import { CRYPTO_SHARD } from "@ktrader/kalshi/portfolio"
import { KalshiRest } from "@ktrader/kalshi/rest"
import { authHeaders } from "@ktrader/kalshi/sign"

import type { ReadKey } from "../open-hub"
import { sentenceOf } from "./learn"
import { KALSHI_LEASE, waitForLease } from "./lease"
import type { Lease } from "./lease"
import { keyProblemOf } from "./record/settings"
import type { JobReport, JobTools } from "./report"
import { reportOf, sleep } from "./report"

const SECOND = 1_000
const HOUR = 60 * 60 * SECOND
const DAY = 24 * HOUR
/** The minute job looks three hours for a result. */
const AFTER_MS = 3 * HOUR
/** The repair job finds a lost result a day later. After this a difference stays as it is. */
const LOOK_AGAIN_MS = 3 * DAY
/** How far back the first run begins. */
const DAYS_BACK = 7
/** A market that was traded and has no result yet is asked about for this long. */
const OPEN_MARKETS_MS = 45 * DAY
/** The most markets that Kalshi takes in one request. */
const AT_ONCE = 100
/** The most markets of a day that a bot can trade take this long at the pace of the bulk readers. */
const LONGEST_DAY_MS = 90 * SECOND
const LEASE_MARGIN_MS = 30 * SECOND
/** A day that found no turn for this long is a failure, or nobody would hear that nothing is compared. */
const OVERDUE_MS = DAY
/**
 * A signed request counts against the account and not against the address. The bot trades
 * with the same account, so this leaves it nearly all of the allowance: five requests at
 * once, then one a second.
 */
const ACCOUNT_PACE = { capacity: 50, perSecond: 10 }
/** The bot reads its cash every 30 seconds and right after a trade. */
const CASH_AGAIN_MS = 40 * SECOND
const CASH_TRIES = 3
/** For how long after its end a day with a difference, and cash that differed, is a problem of the health check. An alarm that never ends would hide the next one. */
const TOLD_MS = 4 * DAY

export interface AccountToRead {
  rest: ReadOnlyRest
  /** The one that the bot with real money trades in. 0 is the main account. */
  subaccount: number
}

export interface BooksRequest extends JobTools {
  viewer: Viewer
  /** The permanent journal. Null when there is none. */
  openDb: () => Promise<Db | null>
  /** Kalshi without a key, for the results that it published. At the pace of the bulk readers: the job takes its turn with them. */
  rest: Pick<KalshiRest, "markets">
  /** The account at Kalshi, or why it cannot be read. */
  account: AccountToRead | { problem: string }
}

/** Kalshi's subaccounts are numbered from 0, the main account, to this. */
const LAST_SUBACCOUNT = 63

/**
 * The account that the read key of the web app belongs to. `KALSHI_TRADE_SUBACCOUNT` is
 * the same setting as on the bot's server (`apps/bot/src/config.ts`). The client may
 * only read: without `allowLive` it refuses everything but GET.
 */
export function openAccount(
  key: ReadKey,
  env: Readonly<Record<string, string | undefined>>
): BooksRequest["account"] {
  const { credentials } = key
  if (!credentials)
    return {
      problem: `The account at Kalshi can only be read with a key. ${keyProblemOf(key) ?? ""} Set KALSHI_API_KEY_ID and KALSHI_PRIVATE_KEY to a read-only key and deploy again.`,
    }
  const setting = env.KALSHI_TRADE_SUBACCOUNT?.trim() || "0"
  const subaccount = Number(setting)
  if (
    !Number.isInteger(subaccount) ||
    subaccount < 0 ||
    subaccount > LAST_SUBACCOUNT
  )
    return {
      problem: `KALSHI_TRADE_SUBACCOUNT is ${JSON.stringify(setting)}. Set it to the same whole number from 0 to ${LAST_SUBACCOUNT.toString()} as on the bot's server, or leave it out for the main account.`,
    }
  return {
    subaccount,
    rest: new KalshiRest({
      budget: createBudget(ACCOUNT_PACE),
      sign: (method, path, ts) => authHeaders(credentials, method, path, ts),
    }),
  }
}

export interface SideDid {
  state:
    | "compared"
    | "up_to_date"
    | "never_traded"
    | "failed"
    /** The time ran out with days left. */
    | "behind"
    /** Another job read Kalshi in bulk all the while. */
    | "busy"
  /** The days that this run compared. */
  days: string[]
  /** Those among them on which something differs. */
  differ: string[]
}

export interface BooksDid {
  real: SideDid | null
  paper: SideDid | null
}

const SIDES = ["real", "paper"] as const
const NAMES: Record<BotSide, string> = {
  real: "the bot with real money",
  paper: "the paper bot",
}

const isOpen = ({ differences, waiting }: BooksDay): boolean =>
  differences.length > 0 || waiting > 0

/** The days that have to be compared now, oldest first. */
function daysDue(
  saved: BooksCheck | null,
  startedTs: number,
  now: number
): DayRange[] {
  const known = new Map((saved?.days ?? []).map((one) => [one.day, one]))
  const from = Math.max(startedTs, now - DAYS_BACK * DAY)
  return endedDays(from, now - AFTER_MS).filter(({ day, to }) => {
    const before = known.get(day)
    return !before || (isOpen(before) && now - to < LOOK_AGAIN_MS)
  })
}

export async function runBooks(
  request: BooksRequest
): Promise<JobReport<BooksDid>> {
  const { store, clock, viewer } = request
  const startedTs = clock.now()
  const did: BooksDid = { real: null, paper: null }
  if (store.kind === "memory")
    return reportOf("books", request, startedTs, {
      did,
      left: "The check of the books needs file storage. Nothing was compared.",
    })
  const db = await request.openDb()
  if (!db)
    return reportOf("books", request, startedTs, {
      did,
      left: "There is no database, so there are no books to compare.",
      missing: ["database"],
    })

  const failed: string[] = []
  for (const side of SIDES) {
    const owner: BotOwner = { ...viewer, side }
    try {
      did[side] = await (side === "real"
        ? compareReal(request, db, owner)
        : comparePaper(request, db, owner))
    } catch (error) {
      const problem = sentenceOf(error)
      did[side] = { state: "failed", days: [], differ: [] }
      failed.push(`The books of ${NAMES[side]} were not compared. ${problem}`)
      await saveBooksCheck(store, owner, { problem })
    }
  }
  return reportOf("books", request, startedTs, {
    did,
    left:
      did.paper?.state === "busy"
        ? "Another job is reading Kalshi's past right now. The next run tries again."
        : did.paper?.state === "behind"
          ? "There are finished days left to compare. The next run carries on."
          : null,
    failed: failed.length === 0 ? null : failed.join(" "),
  })
}

const NEVER: SideDid = { state: "never_traded", days: [], differ: [] }

const didWith = (days: readonly BooksDay[]): SideDid => ({
  state: days.length === 0 ? "up_to_date" : "compared",
  days: days.map(({ day }) => day),
  differ: days
    .filter(({ differences }) => differences.length > 0)
    .map(({ day }) => day),
})

async function compareReal(
  { store, clock, viewer, account, signal }: BooksRequest,
  db: Db,
  owner: BotOwner
): Promise<SideDid> {
  const now = clock.now()
  const runs = await listRunStarts(db, viewer, "live")
  const [first] = runs
  if (!first) return NEVER
  const saved = await readBooksCheck(store, owner)
  const due = daysDue(saved, first.startedTs, now)
  const [oldest] = due
  const newestEnd = endedDays(now - 2 * DAY, now - AFTER_MS).at(-1)?.to ?? now
  // One that differed is looked at every hour, so that the alarm ends with its cause.
  const known = saved?.cash ?? null
  const isCashDue = !known || known.ts < newestEnd || isCashOff(known)
  if (!oldest && !isCashDue) {
    if (saved?.problem) await saveBooksCheck(store, owner, {})
    return didWith([])
  }
  if ("problem" in account) throw new Error(account.problem)
  const { rest, subaccount } = account

  let days: BooksDay[] = []
  if (oldest) {
    // A day more, so that no order is cut in two at midnight.
    const range = { subaccount, fromTs: oldest.from - DAY, signal }
    const [orders, markets, fills, settlements] = await Promise.all([
      listBookedOrders(db, viewer, "live", range.fromTs),
      listBookedMarkets(
        db,
        viewer,
        "live",
        range.fromTs - OPEN_MARKETS_MS,
        await notedPayouts(store)
      ),
      readFills(rest, range),
      readSettlements(rest, range),
    ])
    const booked = new Set(orders.map(({ orderId }) => orderId))
    const strange = fills.filter(({ orderId }) => !booked.has(orderId))
    // An order that ktrader has no fill of was either placed by a person or is missing in the books. Its other name tells.
    const names =
      strange.length === 0
        ? []
        : await readOrderNames(rest, { ...range, fromTs: range.fromTs - DAY })
    // The run that is on may not be in the database yet, when that did not answer.
    const running = (await readBotStatus(store, owner))?.runId ?? null
    const runIds = [...runs.map(({ id }) => id), ...(running ? [running] : [])]
    const lost = new Set(
      names
        .filter(
          ({ clientId }) =>
            clientId !== null && runIds.some((id) => isOrderOf(clientId, id))
        )
        .map(({ orderId }) => orderId)
    )
    days = compareAccount(
      due.map(({ day }) => day),
      {
        booked: { orders, markets },
        kalshi: {
          orders: ordersOf(
            fills.filter(
              ({ orderId }) => booked.has(orderId) || lost.has(orderId)
            )
          ),
          settlements,
        },
      },
      clock.now()
    )
  }
  const cash = isCashDue
    ? await compareCash({ store, clock, signal }, account, owner)
    : null
  await saveBooksCheck(store, owner, { days, ...(cash && { cash }) })
  return didWith(days)
}

/** Kalshi's fills added up for each order. */
function ordersOf(fills: readonly FillReport[]): OrderBooks[] {
  const orders = new Map<string, OrderBooks>()
  for (const { orderId, ticker, ts, book, qty, price, fee } of fills) {
    const known = orders.get(orderId)
    orders.set(orderId, {
      orderId,
      ticker,
      ts: Math.min(ts, known?.ts ?? ts),
      qty: (known?.qty ?? 0) + (book === "bid" ? qty : -qty),
      value: (known?.value ?? 0) + price * qty,
      fees: (known?.fees ?? 0) + fee,
    })
  }
  return [...orders.values()]
}

/**
 * The cash by the bot's last status and by Kalshi. Null while no bot trades with real
 * money: its number is then as old as its last run.
 *
 * What differs is looked at again, and only counts when the bot held nothing at the last
 * two looks. While it holds something it goes by its own sum, so an order under way, a
 * trade by hand or a deposit makes a difference that is none. Once it holds nothing it
 * takes the number of Kalshi (`takeCash` in `apps/bot/src/trader.ts`). Null as well when
 * nothing can be said, and the next run tries again.
 */
async function compareCash(
  { store, clock, signal }: Pick<BooksRequest, "store" | "clock" | "signal">,
  { rest, subaccount }: AccountToRead,
  owner: BotOwner
): Promise<CashCheck | null> {
  let status = await tradingStatus(store, owner, clock.now())
  // Kalshi is left alone while there is nothing to compare its number with.
  if (!status) return null
  const shard = shardOf((await readBotState(store, owner)).saved)
  let wasIdle = false
  for (let attempt = 1; ; attempt++) {
    const kalshi = await readCash(rest, { subaccount, shard }, signal)
    const ts = clock.now()
    status = await tradingStatus(store, owner, ts)
    if (!status) return null
    const found = { ts, booked: status.cash, kalshi }
    if (!isCashOff(found)) return found
    const isIdle =
      status.positions.length === 0 && status.openOrders.length === 0
    if (attempt === CASH_TRIES) return isIdle && wasIdle ? found : null
    wasIdle = isIdle
    await sleep(clock, CASH_AGAIN_MS)
  }
}

/** The last status of the bot. Null unless it trades with real money right now. */
async function tradingStatus(
  store: BooksRequest["store"],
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

/** The exchange that the bot trades on. Its books name one only after it moved (`shardOf` in `apps/bot/src/saved.ts`). */
const shardOf = (saved: object | null): number =>
  saved && "shard" in saved && typeof saved.shard === "number"
    ? saved.shard
    : CRYPTO_SHARD

/** Day by day, so that a run that is cut off keeps what it found. */
async function comparePaper(
  { store, clock, viewer, rest, deadline, signal }: BooksRequest,
  db: Db,
  owner: BotOwner
): Promise<SideDid> {
  const [first] = await listRunStarts(db, viewer, "paper")
  if (!first) return NEVER
  const saved = await readBooksCheck(store, owner)
  const due = daysDue(saved, first.startedTs, clock.now())
  const [oldest] = due
  if (!oldest) {
    if (saved?.problem) await saveBooksCheck(store, owner, {})
    return didWith([])
  }
  const markets = await listBookedMarkets(
    db,
    viewer,
    "paper",
    oldest.from - OPEN_MARKETS_MS,
    await notedPayouts(store)
  )
  const published = new Map<string, PublishedResult>()
  /** Nobody knows when these closed. Kalshi says it, once for all days. */
  const undated = markets.filter(({ closeTs }) => closeTs === null)
  const done: BooksDay[] = []
  let lease: Lease | null = null
  try {
    for (const { day, from, to } of due) {
      if (done.length > 0 && clock.now() + LONGEST_DAY_MS > deadline)
        return { ...didWith(done), state: "behind" }
      const asked = [
        ...undated,
        ...markets.filter(
          ({ closeTs }) => closeTs !== null && closeTs >= from && closeTs < to
        ),
      ]
        .map(({ ticker }) => ticker)
        .filter((ticker) => !published.has(ticker))
      if (asked.length > 0 && !lease) {
        lease = await waitForLease({
          ...{ store, job: KALSHI_LEASE, clock, signal },
          until: deadline + LEASE_MARGIN_MS,
        })
        if (!lease) {
          const isKnown = saved?.days.some((one) => one.day === day) ?? false
          if (!isKnown && clock.now() - to > OVERDUE_MS)
            throw new Error(
              `Other jobs read Kalshi's past all the while, so ${day} still waits for its turn.`
            )
          return { ...didWith(done), state: "busy" }
        }
      }
      for (let at = 0; at < asked.length; at += AT_ONCE) {
        const tickers = asked.slice(at, at + AT_ONCE)
        for (const { spec } of await rest.markets({ tickers }, signal))
          published.set(spec.ticker, {
            ticker: spec.ticker,
            closeTs: spec.closeTs,
            result: endingOf(spec),
          })
      }
      const days = compareResults(
        [day],
        markets,
        [...published.values()],
        clock.now()
      )
      await saveBooksCheck(store, owner, { days })
      done.push(...days)
    }
    return didWith(done)
  } finally {
    await lease?.release().catch(() => undefined)
  }
}

/**
 * What the check found and somebody should look at, one sentence for each bot. It
 * names days and no amounts: the answer of `/api/jobs/health` leaves the app.
 */
export function booksProblems(
  checks: Readonly<Record<BotSide, BooksCheck | null>>,
  now: number
): string[] {
  const recent = new Set(endedDays(now - TOLD_MS, now).map(({ day }) => day))
  return SIDES.flatMap((side) => {
    const check = checks[side]
    if (!check) return []
    const days = (booksAgreement(check.days)?.except ?? []).filter((day) =>
      recent.has(day)
    )
    const isPaper = side === "paper"
    return [
      ...(days.length === 0
        ? []
        : [
            isPaper
              ? `The results that ${NAMES.paper} went by differ from Kalshi's on ${days.join(", ")}. The Bot page has them, under "Checked against Kalshi".`
              : `What ktrader booked for ${NAMES.real} differs from the account at Kalshi on ${days.join(", ")}. The Bot page has both sides, under "Checked against Kalshi".`,
          ]),
      ...(check.cash && isCashOff(check.cash) && now - check.cash.ts < TOLD_MS
        ? [
            `The cash of ${NAMES.real} differs from the account at Kalshi. The Bot page has both numbers, under "Checked against Kalshi".`,
          ]
        : []),
    ]
  })
}

/** What the check found for both bots. */
export async function readBooksChecks(
  store: BooksRequest["store"],
  viewer: Viewer
): Promise<Record<BotSide, BooksCheck | null>> {
  const [real, paper] = await Promise.all(
    SIDES.map((side) => readBooksCheck(store, { ...viewer, side }))
  )
  return { real: real ?? null, paper: paper ?? null }
}
