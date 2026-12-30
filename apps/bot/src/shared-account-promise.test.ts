/**
 * What the owner was promised: an account that holds a dollar or more keeps the bot
 * trading, window after window, whatever people do with the money and whatever they
 * trade by hand in between.
 *
 * Real-money mode against the stand-in exchange on this computer. No order of these
 * tests leaves it.
 */
import { CONTRACT, DOLLAR, tradeFee } from "@ktrader/core"
import { createRandom } from "@ktrader/core/testing/random"
import { windowSpec } from "@ktrader/kalshi/testing/markets"
import { afterEach, expect, it } from "vitest"

import { gainOfRun } from "./saved"
import { first, stopAll } from "./testing/exchange-desk"
import type { Desk } from "./testing/shared-account"
import {
  dollars,
  ownContracts,
  PLENTY,
  running,
  sent,
  settled,
  started,
  toTurn,
  turnedDown,
} from "./testing/shared-account"

afterEach(stopAll)

const WINDOWS = 6
const ALL = PLENTY * CONTRACT
const BID = 8_600
const ASK = 8_800
const fee = (price: number, qty: number): number =>
  tradeFee(price, qty, first.fees, "taker")

/** Someone takes money out, often all but a dollar, or pays some in. */
function moveMoney({ exchange: { floor } }: Desk, uniform: () => number): void {
  const spare = Math.max(0, floor.cash - DOLLAR)
  const pick = uniform()
  if (pick < 0.3) floor.deposit(-spare)
  else if (pick < 0.6) floor.deposit(-Math.floor(spare * uniform()))
  else floor.deposit(Math.floor(dollars(5) * uniform()))
}

/** Someone buys one side or the other by hand, for no more than half of what is there beside a dollar. */
function tradeByHand(
  { exchange: { floor } }: Desk,
  ticker: string,
  uniform: () => number
): void {
  const spare = Math.max(0, floor.cash - DOLLAR)
  const qty = Math.floor((spare / DOLLAR) * CONTRACT * 0.5)
  if (qty === 0 || uniform() < 0.5) return
  floor.setBook(ticker, { bid: [[BID, ALL]], ask: [[ASK, ALL]] })
  if (uniform() < 0.5) floor.byHand(ticker, "bid", ASK, qty)
  else floor.byHand(ticker, "ask", BID, qty)
}

it.each([
  { seed: 1, isLate: false, when: "some time before each turn" },
  { seed: 2, isLate: false, when: "some time before each turn" },
  { seed: 1, isLate: true, when: "in the last seconds before each turn" },
  { seed: 3, isLate: true, when: "in the last seconds before each turn" },
])(
  "buys in every turn of six windows, from one dollar on, while people move money and trade $when ($seed)",
  async ({ seed, isLate }) => {
    const random = createRandom(seed)
    const uniform = () => random.uniform()
    const { desk, trader: old } = await started(dollars(1))
    const { floor } = desk.exchange
    const runId = old.state?.run?.id
    let trader = old
    let spec = first
    /** What the bot's own orders made. Nothing that a person does counts. */
    let made = 0
    let orders = 0
    for (let window = 0; window < WINDOWS; window++) {
      if (window > 0) {
        spec = windowSpec(spec.closeTs)
        desk.list(spec)
        await toTurn(desk, 14, spec)
      }
      const { ticker } = spec
      // The account always holds a dollar: after a loss somebody pays in what is missing.
      if (floor.cash < DOLLAR) floor.deposit(DOLLAR - floor.cash)
      let bought = 0
      for (const minutesLeft of [13, 12]) {
        moveMoney(desk, uniform)
        tradeByHand(desk, ticker, uniform)
        const { cash } = floor
        if (!isLate) await settled(desk, trader)
        await toTurn(desk, minutesLeft, spec)
        desk.show(ticker, BID / 100, ASK / 100, PLENTY)
        orders += 1
        await desk.until(() => {
          expect(sent(desk).length - turnedDown(desk).length).toBe(orders)
        })
        await settled(desk, trader)
        const last = sent(desk).at(-1)
        const qty = Math.round((last?.contracts ?? 0) * CONTRACT)
        const worst = (last?.cents ?? 0) * 100
        expect(qty).toBeGreaterThan(0)
        expect(qty * worst + fee(worst, qty)).toBeLessThanOrEqual(cash)
        made -= fee(ASK, qty)
        bought += qty
        expect(ownContracts(trader, ticker)).toBe(bought / CONTRACT)
      }
      // The program starts again in the middle of a window, while the account holds contracts of both.
      if (window === 2) {
        desk.kill(trader)
        trader = desk.trader("b")
        await running(desk)
      }
      const isWon = uniform() < 0.6
      desk.settle(ticker, isWon ? "yes" : "no")
      made += bought * (isWon ? 10_000 - ASK : -ASK)
      await desk.until(() => {
        expect(trader.state?.account.results[ticker]).toBeDefined()
      })
      await settled(desk, trader)
    }
    // Money that left a moment before the turn can cost a refusal. The bot then read the balance and bought in the same turn, as every turn above shows.
    if (!isLate) expect(turnedDown(desk)).toEqual([])
    const { state } = trader
    expect(state?.run?.id).toBe(runId)
    expect(state?.run && gainOfRun(state, state.run).pnl).toBe(made)
    const lines = await desk.signals()
    expect(lines.filter(({ kind }) => kind === "stop")).toEqual([])
    expect(await desk.status()).toMatchObject({
      state: "running",
      stopReason: null,
      problem: null,
    })
  }
)
