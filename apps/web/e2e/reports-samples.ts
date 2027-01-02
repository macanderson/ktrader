/**
 * Made-up ledgers of an account at Kalshi for the Reports page, by the name in the cookie
 * `ktrader-sample`. Nothing here is a real trade, and none of it is read on an ordinary server
 * (`app/reports/tools.ts`).
 *
 * - `reports-account`: six weeks of a bot's trades with some by hand, two deposits, a
 *   withdrawal, a credit, interest that was entered by hand and a deposit that the bank took
 *   back. The same numbers for the same day, so a picture of it holds still.
 *   On paper the same bot's trades, as those of the main paper bot, from $1,000 of play money.
 * - `reports-empty`: an account that nothing ever happened in.
 */
import { newYorkDayStart } from "@ktrader/core"
import { cashLinesOf } from "@ktrader/core/records/statement-cash"
import type {
  AccountLedger,
  LedgerFill,
  LedgerSettlement,
  LedgerTransfer,
  MarketEnd,
} from "@ktrader/core/records/statement-cash"
import { formatMarket } from "@ktrader/kalshi/tickers"

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const CONTRACT = 100
const DOLLAR = 1_000_000
const DAYS = 42
/** Kalshi's list of settlements holds the newest weeks: the older ones are known by the market's result. */
const LISTED_DAYS = 20

/** The same numbers every time, from 0 to 1. */
function numbers(seed: number): () => number {
  let state = seed
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state)
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296
  }
}

/** Kalshi's fee for taking an offer: seven cents on a dollar of p times (1 - p), up to the next cent. */
const feeOf = (price: number, qty: number): number =>
  Math.ceil(
    0.07 * (qty / CONTRACT) * (price / 10_000) * (1 - price / 10_000) * 100
  ) * 10_000

const transfer = (
  id: string,
  kind: LedgerTransfer["kind"],
  ts: number,
  dollars: number,
  method: string,
  state: LedgerTransfer["state"] = "done"
): LedgerTransfer => ({
  ...{ id, kind, ts, amount: dollars * DOLLAR, method, state },
  // A deposit by card costs two percent, as at Kalshi.
  fee: kind === "deposit" && method === "debit" ? dollars * 0.02 * DOLLAR : 0,
})

function account(now: number): AccountLedger {
  const random = numbers(20_270_102)
  const pick = (from: number, to: number): number =>
    from + Math.floor(random() * (to - from + 1))
  const today = newYorkDayStart(now)
  const fills: LedgerFill[] = []
  const settlements: LedgerSettlement[] = []
  const ends: Record<string, MarketEnd> = {}
  let next = 0
  const fill = (
    more: Omit<LedgerFill, "id" | "orderId" | "subaccount" | "maker">
  ) =>
    fills.push({
      ...{
        id: `fill-${(next += 1)}`,
        orderId: `${next.toString(16).padStart(8, "0")}-order`,
      },
      ...{ subaccount: null, maker: random() < 0.15 },
      ...more,
    })

  for (let ago = DAYS; ago >= 0; ago -= 1) {
    const day = today - ago * DAY
    const count = pick(3, 11)
    const used = new Set<number>()
    for (let at = 0; at < count; at += 1) {
      // A window that closes between 9:45 AM and 8 PM, each once a day.
      const slot = pick(0, 41)
      if (used.has(slot)) continue
      used.add(slot)
      const kind = random()
      const isHourly = kind > 0.82
      const closeTs = isHourly
        ? day + (10 + Math.floor(slot / 4)) * HOUR
        : day + 9 * HOUR + 45 * MINUTE + slot * 15 * MINUTE
      if (closeTs > now + 15 * MINUTE) continue
      const ticker = isHourly
        ? formatMarket({
            ...{ series: "KXBTCD", closeTs },
            strike: { kind: "above", floor: 93_999.99 + pick(0, 8) * 250 },
          })
        : formatMarket({
            series: kind > 0.68 ? "KXETH15M" : "KXBTC15M",
            ...{ closeTs, strike: { kind: "updown" } },
          })
      const by = random() < 0.09 ? "manual" : "bot"
      const buysYes = random() < 0.55
      const sidePrice = pick(32, 68) * 100
      const price = buysYes ? sidePrice : 10_000 - sidePrice
      const qty = pick(4, 28) * CONTRACT
      const ts = Math.min(closeTs - pick(3, 12) * MINUTE, now - MINUTE)
      // Made-up names: no rule of ktrader's is called like this.
      const placed =
        by === "bot"
          ? {
              bot: "real",
              strategy: isHourly ? "Sample levels" : "Sample odds",
            }
          : { bot: null, strategy: null }
      fill({
        ...placed,
        ...{ ticker, ts, by, qty, price, book: buysYes ? "bid" : "ask" },
        fee: feeOf(price, qty),
      })
      const isOpen = closeTs > now
      // The side that was bought wins a little more often than its price says.
      const wins = random() < sidePrice / 10_000 + 0.045
      const result = wins === buysYes ? "yes" : "no"
      if (random() < 0.22 && !isOpen) {
        // Sold again before the end, at a target or a stop.
        const move = (wins ? 1 : -1) * pick(6, 18) * 100
        const soldAt = Math.min(
          9_700,
          Math.max(300, price + (buysYes ? move : -move))
        )
        fill({
          ...placed,
          ...{ ticker, by, qty, price: soldAt, ts: ts + pick(1, 2) * MINUTE },
          ...{ book: buysYes ? "ask" : "bid", fee: feeOf(soldAt, qty) },
        })
        ends[ticker] = { result, ts: closeTs + MINUTE }
      } else if (!isOpen) {
        if (ago <= LISTED_DAYS)
          settlements.push({
            ...{ ticker, ts: closeTs + MINUTE, result },
            paid: wins ? qty * 10_000 : 0,
          })
        else ends[ticker] = { result, ts: closeTs + MINUTE }
      }
    }
  }

  const first = today - DAYS * DAY
  const ledger: AccountLedger = {
    fills,
    settlements,
    ends,
    transfers: [
      transfer("dep-1", "deposit", first - 2 * HOUR, 250, "ach"),
      transfer("cred-1", "credit", first + 3 * DAY, 10, "Welcome bonus"),
      transfer("dep-2", "deposit", first + 19 * DAY + 14 * HOUR, 100, "debit"),
      transfer("wd-1", "withdrawal", today - 6 * DAY + 11 * HOUR, 75, "ach"),
      transfer(
        "dep-3",
        "deposit",
        today - DAY + 16 * HOUR,
        50,
        "ach",
        "waiting"
      ),
      transfer(
        "dep-4",
        "deposit",
        today - 9 * DAY + 10 * HOUR,
        40,
        "ach",
        "returned"
      ),
      {
        ...transfer(
          "int-1",
          "interest",
          today - 2 * DAY + 9 * HOUR,
          1,
          "Interest of the month"
        ),
        source: "entered",
      },
    ],
    cash: 0,
  }
  // Today's cash is what the lines leave, so nothing is unexplained.
  return { ...ledger, cash: -(cashLinesOf(ledger).unexplained ?? 0) }
}

const EMPTY: AccountLedger = {
  ...{ fills: [], settlements: [], ends: {}, transfers: [], cash: 0 },
}

/** The bot's trades of `account` alone, in an account of play money. */
function paper(now: number): AccountLedger {
  const real = account(now)
  const fills = real.fills
    .filter(({ by }) => by === "bot")
    .map((fill) => ({ ...fill, bot: "paper" }))
  const held = new Set(fills.map(({ ticker }) => ticker))
  const ledger: AccountLedger = {
    fills,
    settlements: [],
    ends: {
      ...real.ends,
      ...Object.fromEntries(
        real.settlements
          .filter(({ ticker }) => held.has(ticker))
          .map(({ ticker, result, ts }) => [ticker, { result, ts }])
      ),
    },
    transfers: [
      transfer(
        "play",
        "start",
        newYorkDayStart(now) - DAYS * DAY,
        1_000,
        "Play money"
      ),
    ],
    cash: 0,
  }
  return { ...ledger, cash: -(cashLinesOf(ledger).unexplained ?? 0) }
}

export const samplePaperLedger = (name: string, now: number): AccountLedger =>
  name === "reports-empty" ? EMPTY : paper(now)

export const sampleLedger = (name: string, now: number): AccountLedger =>
  name === "reports-empty" ? EMPTY : account(now)
