import type { Line } from "@ktrader/core/gap-scan/line"
import { describe, expect, it } from "vitest"

import {
  etherLevels,
  etherRanges,
  event,
  game,
  market,
  spread,
} from "../testing"
import { FAMILIES } from "./families"
import { linesFrom, type ListedEvent } from "./lines"

const only = (events: readonly ListedEvent[]): Line => {
  const { lines } = linesFrom(events)
  expect(lines).toHaveLength(1)
  const [first] = lines
  if (!first) throw new Error("no line")
  return first.line
}

/** The relations that hold on a line, as "order sure". */
const relations = (line: Line): string[] => [
  ...new Set(
    line.contracts.flatMap((_, at) =>
      line
        .cheapWith(at, () => 0)
        .map(({ relation, certainty }) => `${relation} ${certainty}`)
    )
  ),
]

describe("contracts on one declared number", () => {
  it("are one line although they are in two series", () => {
    const line = only([
      etherLevels([2_999.99, 3_099.99]),
      etherRanges([
        [3_000, 3_099.99],
        [3_100, 3_199.99],
      ]),
    ])
    expect(line.rules).toMatchObject({
      family: "crypto-average",
      inside: { certainty: "sure" },
    })
    expect(line.contracts).toHaveLength(4)
    // The cent between 2,999.99 and 3,000 is seen in the strikes and not said by the rules.
    expect(line.rules.step).toEqual({ size: 0.01, isInRules: false })
    expect(relations(line)).toContain("order sure")
    expect(relations(line)).toContain("range nearly_sure")
  })

  it("are two lines when one word of the sentence differs", () => {
    const later = etherLevels([2_999.99, 3_099.99])
    const { lines } = linesFrom([
      etherLevels([2_999.99, 3_099.99]),
      {
        ...later,
        ticker: "KXETHD-27JAN0418",
        markets: later.markets.map((one) => ({
          ...one,
          ticker: `${one.ticker}X`,
          primary: one.primary.replaceAll("5 PM", "6 PM"),
        })),
      },
    ])
    expect(lines).toHaveLength(2)
  })

  it("are two lines when the sentence does not say which quarter it is about", () => {
    const quarter = (name: string) =>
      event(`KXGDP-${name}`, "GDP", [
        ...[1, 2].map((at) =>
          market(
            `KXGDP-${name}-T${at}`,
            `If real GDP increases by more than ${at}.0, then the market resolves to Yes.`,
            { type: "greater", floor: at }
          )
        ),
      ])
    const { lines } = linesFrom([quarter("27JAN28"), quarter("27APR29")])
    expect(lines.map(({ line }) => line.contracts.length)).toEqual([2, 2])
    expect(lines[0]?.line.rules.family).toBe("jobs-and-growth")
  })

  it("are only a guess when Kalshi changed the contract terms", () => {
    const line = only([{ ...etherLevels([2_999.99, 3_099.99]), terms: "ETH2" }])
    expect(line.rules.inside.certainty).toBe("unconfirmed")
  })

  it("are only a guess when the small print of two differs", () => {
    const levels = etherLevels([2_999.99, 3_099.99])
    const line = only([
      {
        ...levels,
        markets: levels.markets.map((one, i) => ({
          ...one,
          secondary: i === 0 ? "" : "Except on Sundays.",
        })),
      },
    ])
    expect(line.rules.inside).toEqual({
      certainty: "unconfirmed",
      why: "The small print of two of its contracts is not the same.",
    })
  })
})

describe("the outcomes of an event", () => {
  it("are nearly sure for a game, because a fair price is paid when it is called off", () => {
    const winner = linesFrom([game()]).lines.find(
      ({ line }) => line.rules.family === "game-winner"
    )
    if (!winner) throw new Error("no line")
    expect(relations(winner.line).sort()).toEqual([
      "every_no nearly_sure",
      "every_yes nearly_sure",
    ])
  })

  it("are never taken from Kalshi's flag alone, and then need not be all of them", () => {
    const line = only([
      event(
        "KXCLUB-27",
        "TITLE",
        ["Ajax", "Porto", "Celtic"].map((who) =>
          market(`KXCLUB-27-${who}`, `If ${who} wins the cup, then it is Yes.`)
        ),
        { isExclusive: true }
      ),
    ])
    expect(relations(line)).toEqual(["every_no unconfirmed"])
  })

  it("are not put together without that flag", () => {
    const { lines, leftOut } = linesFrom([
      event(
        "KXCLUB-27",
        "TITLE",
        ["Ajax", "Porto"].map((who) =>
          market(`KXCLUB-27-${who}`, `If ${who} wins the cup, then it is Yes.`)
        )
      ),
    ])
    expect(lines).toEqual([])
    expect(leftOut.unread).toBe(2)
  })
})

describe("the winner of a game and its spread", () => {
  it("are on the number of points that the team is ahead", () => {
    const margin = linesFrom([game(), spread("Phoenix", 3.5)]).lines.filter(
      ({ line }) => line.rules.family === "game-margin"
    )
    expect(margin).toHaveLength(1)
    const line = margin[0]?.line
    expect(line?.contracts.map(({ ticker }) => ticker).sort()).toEqual([
      "KXNBAGAME-27JAN04SACPHX-PHO",
      "KXNBASPREAD-27JAN04SACPHX-PHO4",
    ])
    expect(line && relations(line)).toEqual(["order nearly_sure"])
  })
})

describe("the declared list", () => {
  it("names each series once and never the sealed ones", () => {
    const all = FAMILIES.flatMap(({ series }) => series)
    expect(new Set(all).size).toBe(all.length)
    expect(all.filter((series) => /15M|5M/.test(series))).toEqual([])
  })

  it("gives a reason for everything that pays a price of Kalshi's own", () => {
    for (const { id, noData, doubtInside } of FAMILIES)
      if (noData === "a_price") expect(doubtInside, id).not.toBeNull()
  })
})
