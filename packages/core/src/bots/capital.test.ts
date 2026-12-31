import { describe, expect, it } from "vitest"

import type { Position } from "../orders"
import { DOLLAR } from "../units"
import {
  allotted,
  type CapitalClaim,
  partInForce,
  seesSeries,
  sharersOf,
} from "./capital"

const seriesOf = (ticker: string): string => ticker.split("-")[0] ?? ""
const position = (ticker: string, dollars: number): Position => ({
  ticker,
  qty: 100,
  cost: dollars * DOLLAR,
  realized: 0,
  fees: 0,
})
const claim = (
  id: string,
  share: number,
  series: string,
  isOn = true
): CapitalClaim => ({ id, share, isOn, series: [series] })

const TWO = [claim("btc", 6_000, "BTC"), claim("eth", 4_000, "ETH")]
const cashOf = (
  id: string,
  cash: number,
  positions: Position[] = [],
  claims = TWO
): number =>
  allotted({ cash: cash * DOLLAR, positions }, claims, id, seriesOf).cash /
  DOLLAR

describe("the part of the capital that a bot may use", () => {
  it("is its share while all bots are on", () => {
    expect(cashOf("btc", 1_000)).toBe(600)
    expect(cashOf("eth", 1_000)).toBe(400)
  })

  it("is all of it for a bot that trades alone, because the others are off", () => {
    const claims = [
      claim("btc", 6_000, "BTC", false),
      claim("eth", 4_000, "ETH"),
    ]
    expect(cashOf("eth", 1_000, [], claims)).toBe(1_000)
    // The one that is off counts itself in: it asks because it is about to trade.
    expect(cashOf("btc", 1_000, [], claims)).toBe(600)
  })

  it("adds up to all of the capital over the bots that are on, whichever they are", () => {
    const shares = [1_700, 3_300, 1_234, 3_766]
    for (let on = 1; on < 16; on++) {
      const claims = shares.map((share, at) =>
        claim(`${at}`, share, `S${at}`, (on & (1 << at)) !== 0)
      )
      const parts = claims
        .filter(({ isOn }) => isOn)
        .map(({ id }) => partInForce(claims, id))
      const whole = parts[0]?.whole
      expect(parts.every((part) => part.whole === whole)).toBe(true)
      expect(parts.reduce((sum, { of }) => sum + of, 0)).toBe(whole)
    }
  })

  it("counts what is held at its cost: what one bot holds is part of its own share", () => {
    // $1,000 of capital, of which the first bot has spent $200.
    const positions = [position("BTC-1", 200)]
    expect(cashOf("btc", 800, positions)).toBe(400)
    expect(cashOf("eth", 800, positions)).toBe(400)
  })

  it("follows every profit, loss and payment of the account", () => {
    expect(cashOf("eth", 1_500)).toBe(600)
    expect(cashOf("eth", 10)).toBe(4)
  })

  it("is never more than the cash that is there, and never less than nothing", () => {
    // The second bot was given its share while the first one still holds nearly everything.
    expect(cashOf("eth", 100, [position("BTC-1", 900)])).toBe(100)
    // The first one holds more than its new share, so it buys nothing until results come in.
    expect(cashOf("btc", 100, [position("BTC-1", 900)])).toBe(0)
  })

  it("leaves out what a person holds on markets of no bot", () => {
    const positions = [position("OIL-1", 5_000)]
    expect(cashOf("btc", 1_000, positions)).toBe(600)
  })

  it("is the exact cash of the account for a bot that shares with nobody", () => {
    const alone = [claim("real", 10_000, "BTC")]
    const account = { cash: 123_456_789, positions: [position("BTC-1", 77)] }
    expect(allotted(account, alone, "real", seriesOf).cash).toBe(123_456_789)
    // A bot that nobody has told of the others does as it always did.
    expect(allotted(account, [], "real", seriesOf).cash).toBe(123_456_789)
  })

  it("stays exact for a large account", () => {
    const account = { cash: 9_000_000 * DOLLAR + 1, positions: [] }
    expect(allotted(account, TWO, "btc", seriesOf).cash).toBe(
      5_400_000 * DOLLAR
    )
  })

  it("is nothing with a share of nothing", () => {
    const claims = [claim("btc", 10_000, "BTC"), claim("eth", 0, "ETH")]
    expect(cashOf("eth", 1_000, [], claims)).toBe(0)
    expect(cashOf("btc", 1_000, [], claims)).toBe(1_000)
  })
})

describe("the bots that share one account", () => {
  const at = (id: string, account?: number): CapitalClaim => ({
    ...claim(id, 5_000, id),
    ...(account !== undefined && { account }),
  })
  const idsOf = (claims: CapitalClaim[], id: string, account: number) =>
    sharersOf(claims, id, account).map((one) => one.id)

  it("are those that trade in it, and those that have not said where they are", () => {
    const claims = [at("a", 0), at("b", 3), at("c")]
    expect(idsOf(claims, "a", 0)).toEqual(["a", "c"])
    expect(idsOf(claims, "b", 3)).toEqual(["b", "c"])
  })

  it("go by where the bot itself trades now, also when its claim still names the account before", () => {
    const claims = [at("a", 0), at("b", 3)]
    expect(idsOf(claims, "a", 3)).toEqual(["a", "b"])
  })
})

describe("the positions that are a bot's business", () => {
  it("are those of its own series, and for the old bot all that no other claims", () => {
    const claims = [claim("real", 5_000, "BTC"), claim("b1", 5_000, "ETH")]
    const old = { id: "real", series: null }
    const eth = { id: "b1", series: "ETH" }
    expect(
      ["BTC", "ETH", "OIL"].map((one) => seesSeries(claims, old, one))
    ).toEqual([true, false, true])
    expect(
      ["BTC", "ETH", "OIL"].map((one) => seesSeries(claims, eth, one))
    ).toEqual([false, true, false])
  })
})
