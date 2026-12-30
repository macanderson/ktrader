/**
 * What the tests of one account with three users have in common: the bot, a
 * person who trades by hand, and a person who pays money in and takes it out.
 * Everything runs against the stand-in exchange on this computer.
 */
import type {
  BotControl,
  BotMoney,
  MarketSpec,
  RiskLimits,
} from "@ktrader/core"
import { CONTRACT, DOLLAR } from "@ktrader/core"
import { openOrders } from "@ktrader/core/risk/order-machine"
import { ruleWith } from "@ktrader/core/sim/testing"
import { CRYPTO_EXCHANGE } from "@ktrader/kalshi/testing/memory-exchange"
import { expect } from "vitest"

import type { Trader, TraderOptions } from "../trader"
import { CREATE, first, setUp } from "./exchange-desk"

export type Desk = Awaited<ReturnType<typeof setUp>>

/** The favourite in every minute: buys YES from 70 cents on, and the order may pay up to 10 cents more than the price it saw. */
export const FAVORITE = ruleWith({
  every: 60,
  maxEntries: 14,
  filters: { price: { min: 70, max: 99 }, maxSpread: 20 },
  order: { kind: "take", maxSlippage: 10 },
})

/** The same with a bid that goes first: it waits at the best bid for five seconds, and what is left is then bought at once. */
export const BID_FIRST = ruleWith({
  every: 60,
  maxEntries: 14,
  filters: { price: { min: 70, max: 99 }, maxSpread: 20 },
  order: { kind: "take", maxSlippage: 10, bidFirst: 5 },
})

export const NO_LIMITS: RiskLimits = {
  maxOrderContracts: null,
  maxMarketLoss: null,
  maxOpenLoss: null,
  maxDailyLoss: null,
  maxTotalLoss: null,
  maxDrawdown: null,
  maxOrdersPerMinute: null,
  maxOpenOrders: null,
  maxQuoteAgeMs: null,
  minSecondsToClose: null,
}

/** Half of what the account is worth in every trade, so that a size shows what the bot takes the account to be worth. */
export const HALF: BotMoney = {
  bankroll: 0,
  openedTs: 0,
  sizing: { kind: "percent", percent: 50 },
  minTrade: 0,
  maxTrade: null,
}

/** So many contracts in every trade. */
export const contracts = (n: number): BotMoney => ({
  ...HALF,
  sizing: { kind: "contracts", contracts: n },
})

/** A desk with real money, an account that holds `cash` on the crypto exchange, and a bot that the owner started. */
export async function started(
  cash: number,
  changes: Partial<BotControl> = {},
  elsewhere = 0,
  options: Partial<TraderOptions> = {}
): Promise<{ desk: Desk; trader: Trader }> {
  const desk = await setUp("real")
  desk.exchange.floor.open(cash, elsewhere)
  const trader = desk.trader("a", options)
  await desk.arm(FAVORITE, {
    limits: NO_LIMITS,
    armedUntil: null,
    money: HALF,
    ...changes,
  })
  await running(desk)
  return { desk, trader }
}

export async function running(desk: Desk): Promise<void> {
  await desk.until(async () => {
    expect(await desk.status()).toMatchObject({
      state: "running",
      stopReason: null,
    })
  })
}

/**
 * Moves the clock to the turn with so many minutes left. An answer that is on
 * its way during a long jump looks as old as the jump, and the gateway trusts
 * nothing older than five seconds. So the long jump ends three seconds before
 * the turn, and the short one waits until the gateway has read the exchange's
 * records again.
 */
export async function toTurn(
  desk: Desk,
  minutesLeft: number,
  { closeTs }: Pick<MarketSpec, "closeTs"> = first
): Promise<void> {
  const { clock } = desk
  const turnTs = closeTs - minutesLeft * 60_000
  await jump(desk, turnTs - 3_000 - clock.now())
  clock.jump(turnTs + 200 - clock.now())
}

/** Moves the clock ahead, and waits until the gateway has read the exchange's records again. */
async function jump(desk: Desk, ms: number): Promise<void> {
  const readings = () =>
    desk.exchange.requests.filter(
      ({ call }) => call === "GET /exchange/user_data_timestamp"
    ).length
  desk.clock.jump(ms)
  const before = readings()
  await desk.until(() => {
    expect(readings()).toBeGreaterThanOrEqual(before + 2)
  })
}

/** Lets so many seconds of the test's clock pass while the gateway keeps up. It trusts nothing older than five seconds, so no step is longer than three. */
export async function seconds(desk: Desk, n: number): Promise<void> {
  for (let left = n; left > 0; left -= 3)
    await jump(desk, Math.min(3, left) * 1_000)
}

/** The turn with so many minutes left, with these prices in cents on the first market and plenty on offer. */
export async function turn(
  desk: Desk,
  minutesLeft: number,
  bid: number,
  ask: number
): Promise<void> {
  await toTurn(desk, minutesLeft)
  desk.show(first.ticker, bid, ask, PLENTY)
}

/** More contracts than any of these tests buys. */
export const PLENTY = 400

/** The orders that the bot sent to the exchange, oldest first: contracts and the worst price in cents. */
export const sent = (desk: Desk): { contracts: number; cents: number }[] =>
  desk.exchange.requests
    .filter(({ call }) => call === CREATE)
    .map(({ body }) => ({
      contracts: Number(body?.count),
      cents: Math.round(Number(body?.price) * 100),
    }))

/** The orders that the exchange turned down by itself. */
export const turnedDown = (desk: Desk): string[] =>
  desk.exchange.turnedDown
    .filter(({ call }) => call === CREATE)
    .map(({ code }) => code)

/** Every order that the bot made, oldest first, also those that the exchange refused: contracts and what became of it. */
export const tried = (
  trader: Trader
): { contracts: number; status: string }[] =>
  Object.values(trader.state?.ledger ?? {}).map(({ order }) => ({
    contracts: order.qty / CONTRACT,
    status: order.status,
  }))

/** The books say what the exchange `shard` holds and has, and nothing of the bot's is on its way. */
export async function settled(
  desk: Desk,
  trader: Trader,
  shard = CRYPTO_EXCHANGE
): Promise<void> {
  await desk.until(() => {
    const { floor } = desk.exchange
    const { money, positions: all } = floor.account(0)
    const cash = money.get(shard) ?? 0
    const positions = all.filter(
      ({ ticker }) => floor.markets.get(ticker)?.shard === shard
    )
    const books = trader.state?.account
    expect(openOrders(trader.state?.ledger ?? {})).toEqual([])
    // The exchange tells its cash to a hundredth of a cent.
    expect(Math.abs((books?.cash ?? NaN) - cash)).toBeLessThan(100)
    // A market that the bot does not follow is not in its books, whatever a person holds there.
    for (const { ticker, qty } of positions)
      if (trader.state?.markets[ticker] !== undefined)
        expect(books?.positions[ticker]?.qty ?? 0).toBe(qty)
    for (const { ticker, qty } of Object.values(books?.positions ?? {}))
      if (!books?.results[ticker])
        expect(positions.find((one) => one.ticker === ticker)?.qty ?? 0).toBe(
          qty
        )
  })
}

/** What the run's own orders hold on a market, in contracts. */
export const ownContracts = (trader: Trader, ticker: string): number => {
  const { run, shares } = trader.state ?? {}
  return (shares?.[ticker]?.[run?.id ?? ""]?.qty ?? 0) / CONTRACT
}

export const dollars = (n: number): number => Math.round(n * DOLLAR)
