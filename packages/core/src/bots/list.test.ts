import { describe, expect, it } from "vitest"

import {
  addBot,
  type BotList,
  isBotId,
  type ListedBot,
  OLD_BOTS,
  putAway,
  renameBot,
  seriesProblem,
  sharesProblem,
  WHOLE_SHARE,
  withRealMoney,
  withShares,
} from "./list"

const real = (id: string, share: number, series: string | null = null) => ({
  id,
  name: `Bot ${id}`,
  side: "real" as const,
  series,
  share,
  version: null,
  createdTs: 1,
})
const paper = (id: string) => ({
  ...real(id, 0),
  side: "paper" as const,
  share: null,
})

const sharesOf = (bots: BotList): Record<string, number | null> =>
  Object.fromEntries(withRealMoney(bots).map(({ id, share }) => [id, share]))
const sumOf = (bots: BotList): number =>
  Object.values(sharesOf(bots)).reduce<number>(
    (sum, one) => sum + (one ?? 0),
    0
  )

describe("the shares of the bots with real money", () => {
  it("begin with all of the capital for the old bot", () => {
    expect(sharesOf(OLD_BOTS)).toEqual({ real: WHOLE_SHARE })
  })

  it("make room for a new bot, and the others keep their proportions", () => {
    const two = addBot(OLD_BOTS, real("b00001", 4_000, "KXETH15M"))
    expect(sharesOf(two)).toEqual({ real: 6_000, b00001: 4_000 })
    const three = addBot(two, real("b00002", 5_000, "KXBTCD"))
    expect(sharesOf(three)).toEqual({
      real: 3_000,
      b00001: 2_000,
      b00002: 5_000,
    })
  })

  it("go to the others when a bot is put away, and its place in the list stays", () => {
    const three = addBot(
      addBot(OLD_BOTS, real("b00001", 4_000, "KXETH15M")),
      real("b00002", 5_000, "KXBTCD")
    )
    const after = putAway(three, "b00002", 9)
    expect(sharesOf(after)).toEqual({ real: 6_000, b00001: 4_000 })
    expect(after.find(({ id }) => id === "b00002")).toMatchObject({
      archivedTs: 9,
      share: 5_000,
    })
  })

  it("always add up to all of it, whatever is changed in whatever order", () => {
    let bots: BotList = OLD_BOTS
    for (let at = 1; at <= 7; at++) {
      bots = addBot(bots, real(`b0000${at}`, (at * 1_237) % 9_999, `S${at}`))
      expect(sumOf(bots)).toBe(WHOLE_SHARE)
      bots = withShares(bots, { [`b0000${at}`]: (at * 3_331) % WHOLE_SHARE })
      expect(sumOf(bots)).toBe(WHOLE_SHARE)
    }
    for (const { id } of withRealMoney(bots).slice(1)) {
      bots = putAway(bots, id, 5)
      expect(sumOf(bots)).toBe(WHOLE_SHARE)
    }
  })

  it("give a bot that is alone all of it, whatever is asked", () => {
    const none = OLD_BOTS.filter(({ side }) => side === "paper")
    expect(sharesOf(addBot(none, real("b00001", 2_000, "A")))).toEqual({
      b00001: WHOLE_SHARE,
    })
    expect(sharesProblem(OLD_BOTS, { real: 2_000 })).toBe(
      "The shares add up to 20%. Together they have to be 100%."
    )
  })

  it("split what is left evenly when the others had nothing", () => {
    const bots = addBot(
      addBot(OLD_BOTS, real("b00001", WHOLE_SHARE, "A")),
      real("b00002", WHOLE_SHARE, "B")
    )
    expect(sharesOf(withShares(bots, { b00002: 5_000 }))).toEqual({
      real: 2_500,
      b00001: 2_500,
      b00002: 5_000,
    })
  })

  it("can be set for some, and the others share what is left", () => {
    const bots = addBot(
      addBot(OLD_BOTS, real("b00001", 4_000, "A")),
      real("b00002", 2_000, "B")
    )
    expect(sharesOf(bots)).toEqual({
      real: 4_800,
      b00001: 3_200,
      b00002: 2_000,
    })
    expect(sharesOf(withShares(bots, { b00002: 5_000 }))).toEqual({
      real: 3_000,
      b00001: 2_000,
      b00002: 5_000,
    })
    expect(sharesOf(withShares(bots, { real: 7_000, b00001: 3_000 }))).toEqual({
      real: 7_000,
      b00001: 3_000,
      b00002: 0,
    })
    expect(sharesProblem(bots, { real: 7_000, b00001: 3_001 })).toBe(
      "The shares add up to 100.01%. Together they have to be 100%."
    )
  })

  it("can be set all at once, and only when they add up to 100%", () => {
    const bots = addBot(OLD_BOTS, real("b00001", 4_000, "A"))
    expect(sharesOf(withShares(bots, { real: 2_500, b00001: 7_500 }))).toEqual({
      real: 2_500,
      b00001: 7_500,
    })
    expect(sharesProblem(bots, { real: 5_000, b00001: 4_000 })).toBe(
      "The shares add up to 90%. Together they have to be 100%."
    )
    expect(
      sharesProblem(bots, { real: 5_000, b00001: 5_000, gone: 0 })
    ).toContain("no longer there")
    expect(sharesProblem(bots, { real: 10_500, b00001: -500 })).toContain(
      "from 0 to 100"
    )
    expect(() => withShares(bots, { real: 1, b00001: 1 })).toThrow("add up to")
  })

  it("say nothing about paper bots, which have accounts of their own", () => {
    const bots = addBot(OLD_BOTS, paper("b00001"))
    expect(sharesOf(bots)).toEqual({ real: WHOLE_SHARE })
    expect(() => withShares(bots, { b00001: 10 })).toThrow("no longer there")
  })
})

describe("which bot may trade a series", () => {
  const bots = addBot(OLD_BOTS, real("b00001", 4_000, "KXETH15M"))
  const eth = bots.at(-1) as ListedBot
  const [old] = bots as [ListedBot]
  const traded = { real: ["KXBTC15M", "KXSOL15M"] }

  it("is one bot with real money at most", () => {
    expect(seriesProblem(bots, old, ["KXETH15M"], traded)).toContain(
      "Bot b00001 already trades KXETH15M with real money"
    )
    expect(seriesProblem(bots, old, ["KXBTC15M"], traded)).toBe(null)
    const next = { ...eth, id: "b00002", series: "KXSOL15M" }
    expect(seriesProblem(bots, next, ["KXSOL15M"], traded)).toContain(
      "Real money already trades KXSOL15M"
    )
  })

  it("is only its own series for a bot that has one", () => {
    expect(seriesProblem(bots, eth, ["KXETH15M"], traded)).toBe(null)
    expect(seriesProblem(bots, eth, ["KXETH15M", "KXXRP15M"], traded)).toBe(
      "Bot b00001 trades KXETH15M only. Make another bot for KXXRP15M."
    )
  })

  it("is free again once the other bot is put away", () => {
    const after = putAway(bots, "b00001", 5)
    expect(seriesProblem(after, old, ["KXETH15M"], traded)).toBe(null)
  })

  it("is every paper bot", () => {
    const one = { ...paper("b00009"), archivedTs: null }
    expect(seriesProblem(bots, one, ["KXETH15M", "KXBTC15M"], traded)).toBe(
      null
    )
  })
})

describe("the two bots from before the list", () => {
  it("stay on it, because the server and older versions of the bot count on them", () => {
    for (const { id } of OLD_BOTS)
      expect(() => putAway(OLD_BOTS, id, 5)).toThrow("stays on the list")
  })

  it("can get another name, and keep their ids", () => {
    const bots = renameBot(OLD_BOTS, "real", "Bitcoin")
    expect(bots.map(({ id, name }) => [id, name])).toEqual([
      ["real", "Bitcoin"],
      ["paper", "Paper"],
    ])
  })
})

describe("the id of a bot", () => {
  it("fits into run and order ids, and is never one of the old two", () => {
    expect(isBotId("b0a9z1")).toBe(true)
    for (const id of ["paper", "real", "b-1234", "B0A9Z1", "b12345678", ""])
      expect(isBotId(id)).toBe(false)
  })

  it("is on the list once", () => {
    const bots = addBot(OLD_BOTS, paper("b00001"))
    expect(() => addBot(bots, paper("b00001"))).toThrow("already")
  })
})
