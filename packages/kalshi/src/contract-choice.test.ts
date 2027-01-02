import { describe, expect, it } from "vitest"

import {
  choiceIn,
  choiceKey,
  choiceOf,
  choiceProblem,
  choiceWords,
  EVERY_CONTRACT,
  FACETS,
  isChosen,
  isEveryContract,
  optionsAmong,
  pressed,
  searchWith,
  seriesChosen,
} from "./contract-choice"
import { SERIES_FACTS } from "./contract-kinds"

const BITCOIN = "KXBTC15M-27JAN051530-30"
const LEVEL = "KXBTCD-27JAN0515-T50199.99"
const ETHER = "KXETH15M-27JAN051530-30"
const EURO = "KXEURUSD15M-27JAN051530-30"
const WEATHER = "KXHIGHNY-27JAN05-B53.5"
const ALL = [EURO, BITCOIN, LEVEL, WEATHER, ETHER, BITCOIN]

const chosen = (params: Parameters<typeof choiceOf>[0]): string[] => {
  const choice = choiceOf(params)
  return [...new Set(ALL)].filter((ticker) => isChosen(choice, ticker))
}
const names = (list: readonly { name: string }[]) => list.map((one) => one.name)

describe("which contracts a choice means", () => {
  it("is every contract while nothing is chosen", () => {
    expect(chosen({})).toEqual([...new Set(ALL)])
    expect(isEveryContract(choiceOf({ class: "" }))).toBe(true)
  })

  it("is the contracts of either of two, and of both a class and a kind", () => {
    expect(chosen({ class: "currencies" })).toEqual([EURO])
    expect(chosen({ asset: "BTC,EURUSD" })).toEqual([EURO, BITCOIN, LEVEL])
    expect(chosen({ asset: "BTC", kind: "above-60" })).toEqual([LEVEL])
    expect(chosen({ class: "currencies", asset: "BTC" })).toEqual([])
  })

  it("can be a series that is not in the list, by its ticker", () => {
    expect(chosen({ class: "other" })).toEqual([WEATHER])
    expect(chosen({ asset: "KXHIGHNY" })).toEqual([WEATHER])
  })

  it("is a list of series for a table that names them", () => {
    expect(seriesChosen(choiceOf({ class: "currencies" }))).toEqual([
      "KXEURUSD15M",
      "KXEURUSDAH",
      "KXUSDJPY15M",
      "KXGBPUSD15M",
      "KXUSDCAD15M",
      "KXAUDUSD15M",
    ])
    expect(
      seriesChosen(choiceOf({ asset: "BTC,KXHIGHNY", kind: "above-60,other" }))
    ).toEqual(["KXBTCD", "KXHIGHNY"])
  })

  it("puts every contract into exactly one class, asset and kind, so that parts make the whole", () => {
    const options = optionsAmong(ALL, EVERY_CONTRACT)
    for (const facet of FACETS)
      expect(
        options[facet].flatMap(({ id }) => chosen({ [facet]: id })).sort()
      ).toEqual([...new Set(ALL)].sort())
  })
})

describe("a choice in an address", () => {
  it("is read back as it was written, and leaves the rest of the address alone", () => {
    const choice = choiceOf({ class: ["crypto"], asset: ["ETH", "BTC"] })
    const search = searchWith(new URLSearchParams("tab=history"), choice)
    expect(search.get("tab")).toBe("history")
    expect(choiceIn(search)).toEqual(choice)
    expect(searchWith(search, EVERY_CONTRACT).toString()).toBe("tab=history")
  })

  it("has one key for one choice, whatever the order it was made in", () => {
    expect(choiceKey(choiceOf({ asset: "ETH,BTC" }))).toBe(
      choiceKey(choiceOf({ asset: ["BTC", "ETH", "BTC"] }))
    )
    expect(choiceKey(EVERY_CONTRACT)).toBe("")
  })

  it("leaves out what cannot be an id", () => {
    expect(choiceOf({ asset: "BTC,<b>, ,BTC'--" }).asset).toEqual(["BTC"])
  })
})

describe("a choice that a program asks for", () => {
  it.each([
    {},
    { class: "crypto,currencies", asset: "", kind: ["updown-15"] },
    { class: "other", asset: "BTC,KXHIGHNY", kind: "other" },
  ])("is taken when each id names something: %j", (params) => {
    expect(choiceProblem(params)).toBeNull()
  })

  it("is refused with the ids there are, and never read as every contract", () => {
    expect(choiceProblem({ class: "crypto,metals" })).toBe(
      'There is no class "metals". These are: crypto, currencies, stock-indexes, commodities, interest-rates, other.'
    )
    expect(choiceProblem({ asset: "Bitcoin" })).toMatch(
      /^There is no asset "Bitcoin"\. These are: BTC, ETH, .* A series that is not in the list is chosen by its ticker\.$/
    )
    expect(choiceProblem({ kind: "updown" })).toMatch(/updown-15, above-60/)
    expect(choiceProblem({ asset: "<b>" })).toMatch(/no asset "<b>"/)
  })

  it("is refused for the ticker of a series in the list, with what to ask for", () => {
    expect(choiceProblem({ asset: "ETH,KXBTCD" })).toBe(
      '"KXBTCD" is a series and no asset. Its contracts are those of asset "BTC" with kind "above-60".'
    )
    expect(choiceProblem({ kind: "KXBTC15M" })).toMatch(
      /^"KXBTC15M" is a series and no kind\./
    )
    for (const { series, asset, kind } of SERIES_FACTS) {
      expect(choiceProblem({ asset: series }), series).toContain(
        `asset "${asset.id}" with kind "${kind.id}"`
      )
      expect(choiceProblem({ asset: asset.id, kind: kind.id })).toBeNull()
    }
  })

  it("is taken for each id that is offered", () => {
    const offered = optionsAmong(ALL, EVERY_CONTRACT)
    for (const facet of FACETS)
      expect(
        choiceProblem({ [facet]: offered[facet].map(({ id }) => id) })
      ).toBeNull()
  })
})

describe("what can be chosen", () => {
  it("is what the contracts have, once each and in the order of the list", () => {
    const { class: classes, asset, kind } = optionsAmong(ALL, EVERY_CONTRACT)
    expect(names(classes)).toEqual(["Crypto", "Currencies", "Other"])
    expect(names(asset)).toEqual(["Bitcoin", "Ethereum", "Euro", "KXHIGHNY"])
    expect(names(kind)).toEqual([
      "15-minute up or down",
      "Hourly levels",
      "Other",
    ])
  })

  it("is the assets and kinds of the chosen classes, and what is chosen already", () => {
    const choice = choiceOf({ class: "currencies", asset: "GOLD" })
    const options = optionsAmong(ALL, choice)
    expect(names(options.class)).toEqual(["Crypto", "Currencies", "Other"])
    expect(names(options.asset)).toEqual(["Euro", "Gold"])
    expect(names(options.kind)).toEqual(["15-minute up or down"])
  })

  it("has what is chosen already under its own id and its one name, whatever it is", () => {
    const choice = choiceOf({
      ...{ class: "other", asset: "BTC,KXBTCD,KXHIGHNY", kind: "other" },
    })
    const other = [{ id: "other", name: "Other" }]
    expect(optionsAmong([], choice)).toEqual({
      class: other,
      // The ticker of a series with a row is no asset, so it does not pass for Bitcoin.
      asset: ["Bitcoin", "KXBTCD", "KXHIGHNY"].map((name) => ({
        ...{ id: name === "Bitcoin" ? "BTC" : name, name },
      })),
      kind: other,
    })
  })
})

describe("a press", () => {
  it("adds to the choice, and takes away again", () => {
    const one = pressed(EVERY_CONTRACT, "asset", "ETH", ALL)
    const two = pressed(one, "asset", "BTC", ALL)
    expect(two.asset).toEqual(["BTC", "ETH"])
    expect(pressed(two, "asset", "ETH", ALL).asset).toEqual(["BTC"])
  })

  it("on a class drops the assets and kinds that the class does not have", () => {
    const choice = choiceOf({ asset: "BTC,EURUSD", kind: "above-60" })
    expect(pressed(choice, "class", "currencies", ALL)).toEqual({
      class: ["currencies"],
      asset: ["EURUSD"],
      kind: [],
    })
    // Without a class left, the others stay as they are.
    const euro = choiceOf({ class: "currencies", asset: "EURUSD" })
    expect(pressed(euro, "class", "currencies", ALL)).toEqual({
      ...EVERY_CONTRACT,
      asset: ["EURUSD"],
    })
  })
})

describe("a choice in words", () => {
  it("names what is chosen, and nothing for everything", () => {
    expect(choiceWords(EVERY_CONTRACT)).toBeNull()
    expect(
      choiceWords(choiceOf({ asset: "BTC,EURUSD,GOLD", kind: "updown-15" }))
    ).toBe("Bitcoin, Euro and Gold, 15-minute up or down")
    expect(choiceWords(choiceOf({ asset: "KXHIGHNY", kind: "no-such" }))).toBe(
      "KXHIGHNY, no-such"
    )
    expect(choiceWords(choiceOf({ class: "crypto", kind: "other" }))).toBe(
      "Crypto, Other"
    )
    expect(choiceWords(choiceOf({ asset: "BTC,KXBTCD" }))).toBe(
      "Bitcoin and KXBTCD"
    )
  })
})
