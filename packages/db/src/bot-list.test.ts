import { DEFAULT_MONEY } from "@ktrader/core"
import { addBot, OLD_BOTS } from "@ktrader/core/bots/list"
import { describe, expect, it } from "vitest"

import { memoryStore } from "./blob"
import { armBot, readBotControl, setBotLimits, stopBot } from "./bot"
import { changeBotList, noteCommands, readBotList } from "./bot-list"
import { botFolder, botIdOf, ownerOfBot } from "./bot-owner"
import type { Viewer } from "./viewer"

const viewer: Viewer = { userId: "owner", role: "owner" }
const NOW = 1_800_000_000_000
const LIST = "bot/owner/bots.json"

const eth = {
  id: "b00001",
  name: "Ether",
  side: "real",
  series: "KXETH15M",
  share: 4_000,
  version: null,
  createdTs: NOW,
} as const
const paper = {
  ...eth,
  id: "b00002",
  name: "Above 98",
  side: "paper",
  series: null,
  share: null,
  version: "above-98@1",
} as const

describe("the list of bots", () => {
  it("is the two old bots for somebody who never made one, and nothing is written", async () => {
    const store = memoryStore()
    expect(await readBotList(store, viewer)).toEqual({
      bots: OLD_BOTS,
      changed: {},
    })
    await changeBotList(store, viewer, (bots) => bots)
    expect((await store.list("", null)).documents).toEqual([])
  })

  it("keeps what was made, and two changes at once both count", async () => {
    const store = memoryStore()
    await Promise.all([
      changeBotList(store, viewer, (bots) => addBot(bots, eth)),
      changeBotList(store, viewer, (bots) => addBot(bots, paper)),
    ])
    const list = await readBotList(store, viewer)
    expect(list?.bots.map(({ id, share }) => [id, share]).sort()).toEqual([
      ["b00001", 4_000],
      ["b00002", null],
      ["paper", null],
      ["real", 6_000],
    ])
  })

  it("is never written over when it is damaged", async () => {
    const store = memoryStore()
    await store.write(LIST, "{")
    expect(await readBotList(store, viewer)).toBe(null)
    await expect(
      changeBotList(store, viewer, (bots) => addBot(bots, eth))
    ).rejects.toThrow("cannot be read")
    await noteCommands(store, ownerOfBot(viewer, eth), 5)
    expect(await readBotList(store, viewer)).toBe(null)
  })

  it("loads with fields that a later version adds, because a bot's process can be older", async () => {
    const store = memoryStore()
    const [old] = OLD_BOTS
    await store.write(
      LIST,
      JSON.stringify({
        version: 1,
        bots: [{ ...old, colour: "blue" }],
        changed: {},
        later: true,
      })
    )
    expect((await readBotList(store, viewer))?.bots[0]).toMatchObject({
      id: "real",
    })
  })
})

describe("where a bot keeps its documents", () => {
  it("is the folder of before for the old two, so that a bot from before the list finds its own", () => {
    const [real, simulated] = OLD_BOTS
    expect(botFolder(ownerOfBot(viewer, real!))).toBe("bot/owner/real/")
    expect(botFolder(ownerOfBot(viewer, simulated!))).toBe("bot/owner/")
    expect(ownerOfBot(viewer, simulated!)).toEqual(viewer)
    expect(ownerOfBot(viewer, real!)).toEqual({ ...viewer, side: "real" })
  })

  it("is a folder of its own for every other bot", () => {
    expect(botFolder(ownerOfBot(viewer, eth))).toBe("bot/owner/bots/b00001/")
    expect(botFolder(ownerOfBot(viewer, paper))).toBe("bot/owner/bots/b00002/")
    for (const bot of [...OLD_BOTS, eth, paper])
      expect(botIdOf(ownerOfBot(viewer, bot))).toBe(bot.id)
  })
})

describe("the commands of a bot on the list", () => {
  it("are its own, and begin with real money for a bot that has some", async () => {
    const store = memoryStore()
    const owner = ownerOfBot(viewer, eth)
    await armBot(store, owner, NOW, null)
    expect((await readBotControl(store, owner)).control).toMatchObject({
      enabled: true,
      mode: "live",
    })
    for (const other of [viewer, { ...viewer, side: "real" as const }])
      expect((await readBotControl(store, other)).control.enabled).toBe(false)
    const other = ownerOfBot(viewer, paper)
    await armBot(store, other, NOW, null)
    expect((await readBotControl(store, other)).control).toMatchObject({
      mode: "paper",
      money: DEFAULT_MONEY,
    })
  })

  it("say on the list that they changed, each time to a higher number, and only when they did", async () => {
    const store = memoryStore()
    const owner = ownerOfBot(viewer, paper)
    await changeBotList(store, viewer, (bots) => addBot(bots, paper))
    const changed = async () =>
      (await readBotList(store, viewer))?.changed[paper.id]
    expect(await changed()).toBe(undefined)
    await armBot(store, owner, NOW, null)
    expect(await changed()).toBe(NOW)
    await stopBot(store, owner, NOW + 1)
    expect(await changed()).toBe(NOW + 1)
    await stopBot(store, owner, NOW + 2)
    expect(await changed()).toBe(NOW + 1)
    expect((await readBotControl(store, owner)).control.revision).toBe(NOW + 1)
  })

  it("of the two old bots leave the list alone", async () => {
    const store = memoryStore()
    const { control } = await readBotControl(store, viewer)
    await setBotLimits(store, viewer, NOW, control.limits)
    await armBot(store, { ...viewer, side: "real" }, NOW, null)
    expect(
      (await store.list("", null)).documents.map(({ name }) => name)
    ).not.toContain(LIST)
  })
})
