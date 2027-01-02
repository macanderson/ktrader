import { describe, expect, it } from "vitest"

import { keptMarks, type MarkSource, readMarks } from "./marks"

const HOUR = 3_600_000
const NOW = Date.UTC(2027, 0, 2, 20)
const THEN = NOW - 24 * HOUR
/** A market of ether, which no test has sealed, and the newest Bitcoin windows, which one has. */
const ETHER = "KXETH15M-27JAN011500-00"
const SEALED = "KXBTC15M-27JAN011500-00"

function source() {
  const asked: string[] = []
  const rest = {
    markets: ({ tickers = [] }: { tickers?: readonly string[] }) => {
      asked.push(`markets ${tickers.join(" ")}`)
      return Promise.resolve(
        tickers.map((ticker) => ({
          spec: { ticker },
          quote: { bid: 4_000, ask: 4_200 },
        }))
      )
    },
    candles: (
      tickers: readonly string[],
      { archive }: { archive?: boolean }
    ) => {
      asked.push(`${archive ? "archive" : "candles"} ${tickers.join(" ")}`)
      const candle = (endTs: number, bid: number, ask: number) => ({
        ...{ endTs, bid: { close: bid }, ask: { close: ask } },
      })
      return Promise.resolve(
        new Map(
          archive
            ? tickers.map((ticker) => [
                ticker,
                [
                  candle(THEN - 60_000, 1_000, 1_100),
                  candle(THEN, 2_000, 2_100),
                  candle(THEN + 60_000, 9_000, 9_100),
                ],
              ])
            : []
        )
      )
    },
  } as unknown as MarkSource
  return { rest, asked }
}

describe("what open contracts could be sold for", () => {
  it("is the market's own price now", async () => {
    const { rest, asked } = source()
    expect(
      await readMarks(rest, [ETHER, ETHER], {
        ...{ atTs: NOW, now: NOW, caller: "person" },
      })
    ).toEqual({ [ETHER]: { bid: 4_000, ask: 4_200 } })
    expect(asked).toEqual([`markets ${ETHER}`])
  })

  it("is the last minute up to the end of the period, and never a later one", async () => {
    const { rest, asked } = source()
    expect(
      await readMarks(rest, [ETHER], {
        ...{ atTs: THEN, now: NOW, caller: "person" },
      })
    ).toEqual({ [ETHER]: { bid: 2_000, ask: 2_100 } })
    expect(asked).toEqual([`candles ${ETHER}`, `archive ${ETHER}`])
  })

  it("gives an agent no price of a market that is kept for a test", async () => {
    const { rest, asked } = source()
    for (const atTs of [THEN, NOW])
      expect(
        await readMarks(rest, [SEALED], { atTs, now: NOW, caller: "agent" })
      ).toEqual({})
    expect(asked).toEqual([])
  })

  it("is asked once a minute, and not for an agent what a person was told", async () => {
    const { rest, asked } = source()
    const at = { atTs: THEN, now: NOW, caller: "person" as const }
    const first = await keptMarks(rest, [ETHER], at)
    expect(await keptMarks(rest, [ETHER], { ...at, now: NOW + 1_000 })).toBe(
      first
    )
    expect(asked).toHaveLength(2)
    await keptMarks(rest, [ETHER], { ...at, now: NOW + 60_000 })
    expect(asked).toHaveLength(4)
    await keptMarks(rest, [SEALED], at)
    expect(asked).toHaveLength(6)
    expect(await keptMarks(rest, [SEALED], { ...at, caller: "agent" })).toEqual(
      {}
    )
    expect(asked).toHaveLength(6)
  })
})
