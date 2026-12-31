import { OLD_BOTS } from "@ktrader/core/bots/list"
import { OFFERED_VERSIONS } from "@ktrader/core/strategy/catalog"
import { describe, expect, it } from "vitest"

import {
  emptyForm,
  fitted,
  nameOf,
  newContracts,
  newStrategies,
  type Others,
  othersWords,
  readForm,
} from "./new-bot"

const ETHEREUM = "KXETH15M"
const two: Others = { bots: OLD_BOTS, taken: [] }
const eth: Others = {
  taken: [ETHEREUM],
  bots: [
    ...OLD_BOTS.map((bot) =>
      bot.side === "real" ? { ...bot, share: 6_000 } : bot
    ),
    {
      ...{ id: "b00001", name: "Ethereum", side: "real", series: ETHEREUM },
      ...{ share: 4_000, version: null, createdTs: 1, archivedTs: null },
    },
  ],
}
const [first] = newStrategies()
const upDown = newStrategies().find(({ value }) => value.includes("above-98@2"))

describe("the form for a new bot", () => {
  it("offers only what a bot can trade, and starts with a paper bot that trades at once", () => {
    expect(newStrategies().map(({ value }) => value)).toEqual(
      OFFERED_VERSIONS.map(({ id }) => `version:${id}`)
    )
    const form = emptyForm(two)
    expect(form).toMatchObject({
      ...{ side: "paper", strategy: first?.value, starts: true, percent: 50 },
    })
    expect(newContracts(form, two).map(({ value }) => value)).toContain(
      form.series
    )
  })

  it("finds a name that is free, and keeps the one that is typed", () => {
    const form = { ...emptyForm(two, upDown?.value), series: ETHEREUM }
    const name = nameOf(form, two)
    expect(name).toBe("Favorites above 98¢ 2 on Ethereum")
    const taken = {
      ...eth,
      bots: eth.bots.map((bot) => ({ ...bot, name })),
    }
    expect(nameOf(form, taken)).toBe(`${name}, 2`)
    expect(nameOf({ ...form, name: "Mine" }, taken)).toBe("Mine")
  })

  it("asks for a paper bot without a share or a contract type of its own", () => {
    const read = readForm(emptyForm(two), two)
    expect(read).toMatchObject({
      ok: true,
      change: { kind: "create", side: "paper", series: null, share: null },
    })
    expect(read.ok && read.change.legs).toMatchObject([
      { strategy: first?.value, markets: [{ share: 1 }] },
    ])
  })

  it("asks for a bot with real money on one contract type, with its share", () => {
    const form = {
      ...emptyForm(two),
      ...{ side: "real" as const, series: ETHEREUM, percent: 12.5 },
    }
    expect(readForm(form, two)).toMatchObject({
      ok: true,
      change: { side: "real", series: ETHEREUM, share: 1_250 },
    })
    expect(readForm({ ...form, percent: null }, two)).toMatchObject({
      ok: false,
      share: "Type a number from 0 to 100.",
    })
    expect(readForm({ ...form, percent: 101 }, two).ok).toBe(false)
  })

  it("leaves out contracts that another bot with real money has, and moves on to a free one", () => {
    const form = { ...emptyForm(eth, upDown?.value), series: ETHEREUM }
    expect(fitted(form, eth).series).toBe(ETHEREUM)
    const real = fitted({ ...form, side: "real" }, eth)
    expect(real.series).not.toBe(ETHEREUM)
    expect(newContracts(real, eth).map(({ value }) => value)).not.toContain(
      ETHEREUM
    )
    expect(readForm({ ...real, series: "" }, eth)).toMatchObject({
      ok: false,
      share: null,
    })
  })

  it("says what is left for the others, who keep their proportions", () => {
    const form = {
      ...emptyForm(eth, upDown?.value),
      ...{ side: "real" as const, percent: 50 },
    }
    expect(othersWords(form, eth)).toBe(
      "Then Real money has 30%, Ethereum has 20%."
    )
    expect(othersWords({ ...form, side: "paper" }, eth)).toBeNull()
  })
})
