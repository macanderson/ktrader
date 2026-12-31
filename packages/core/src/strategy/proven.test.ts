import { describe, expect, it } from "vitest"

import {
  bestProfit,
  isProven,
  passesBar,
  type SetupScore,
  standingsOf,
  type VersionScore,
} from "./proven"

const score = (
  hash: string,
  profit: number | null,
  series = "A"
): VersionScore => ({ hash, series, profit })

const setup = (
  name: string,
  profit: number | null,
  hashes: readonly string[],
  over: Partial<Pick<SetupScore, "group">> & { series?: string } = {}
): SetupScore => ({
  name,
  group: over.group ?? "crypto",
  profit,
  parts: hashes.map((hash) => ({ hash, series: over.series ?? "A" })),
})

describe("the bar", () => {
  it.each([
    [90, 100, true],
    [89, 100, false],
    [100, 100, true],
    // Nine tenths of 7 are 6.3.
    [7, 7, true],
    [6, 7, false],
    // The best that made nothing carries nobody over the bar.
    [1, 1, false],
    [1, null, false],
    [null, 50, false],
  ])("a score of %s with a best of %s passes: %s", (profit, best, passes) => {
    expect(passesBar(profit, best)).toBe(passes)
  })

  it("finds no best where nothing made anything", () => {
    expect(bestProfit([])).toBeNull()
    expect(bestProfit([1, null, 1])).toBeNull()
    expect(bestProfit([1, 12, null])).toBe(12)
  })
})

describe("how a strategy stands", () => {
  it("holds it against the others on the same series, and on no other", () => {
    const standing = standingsOf(
      [
        score("best", 60),
        score("near", 54),
        score("far", 53),
        score("nothing", 1),
        score("untested", null),
        // Far behind the best of the other series, and the best of its own.
        score("far", 10, "B"),
      ],
      []
    )
    expect(standing("best", "A")).toEqual({ kind: "alone", setups: [] })
    expect(standing("near", "A").kind).toBe("alone")
    expect(standing("far", "A")).toEqual({
      ...{ kind: "behind", best: 60, bestHash: "best" },
    })
    expect(standing("nothing", "A").kind).toBe("made_nothing")
    expect(standing("untested", "A").kind).toBe("no_score")
    expect(standing("far", "B").kind).toBe("alone")
    expect(standing("nobody", "A").kind).toBe("no_score")
  })

  it("keeps a part of a setup that passes, on the series that it trades there", () => {
    const standing = standingsOf(
      [score("best", 50), score("part", 20), score("part", 15, "B")],
      [setup("Both", 40, ["best", "part"]), setup("Part alone", 20, ["part"])]
    )
    expect(standing("part", "A")).toEqual({
      kind: "in_setup",
      setups: ["Both"],
    })
    expect(standing("best", "A")).toEqual({ kind: "alone", setups: ["Both"] })
    // On B it is the best by itself, and in no setup.
    expect(standing("part", "B")).toEqual({ kind: "alone", setups: [] })
  })

  it("holds setups against those of their own class only", () => {
    const standing = standingsOf(
      [],
      [
        setup("Coins", 40, ["coins"]),
        setup("Indexes", 12, ["indexes"], { group: "stock-indexes" }),
        setup("Nothing", 1, ["nothing"], { group: "commodities" }),
        setup("Not tested", null, ["later"]),
      ]
    )
    expect(standing("coins", "A").kind).toBe("in_setup")
    expect(standing("indexes", "A").kind).toBe("in_setup")
    expect(standing("nothing", "A").kind).toBe("no_score")
    expect(standing("later", "A").kind).toBe("no_score")
  })

  it("names a setup once that is tested for two engines", () => {
    const standing = standingsOf(
      [],
      [setup("Both", 40, ["part"]), setup("Both", 39, ["part"])]
    )
    expect(standing("part", "A")).toEqual({
      kind: "in_setup",
      setups: ["Both"],
    })
  })

  it("passes nothing where no test made anything", () => {
    const standing = standingsOf([score("one", 1), score("two", null)], [])
    expect(isProven(standing("one", "A"))).toBe(false)
    expect(isProven(standing("two", "A"))).toBe(false)
  })
})
