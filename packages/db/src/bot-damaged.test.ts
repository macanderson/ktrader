/** A damaged control document reads as off, and no start fills it in with what the owner did not choose. */
import {
  DEFAULT_LIMITS,
  type OwnChoice,
  planFor,
  type RiskLimits,
} from "@ktrader/core"
import { PAPER_RUN_PLAN } from "@ktrader/core/go-live/paper-run"
import { LEARNED_ODDS } from "@ktrader/core/rules/learned-odds"
import { beforeEach, describe, expect, it } from "vitest"

import { type DocumentStore, memoryStore } from "./blob"
import {
  armBot,
  assignRule,
  clearBotOrder,
  type MoneySettings,
  readBotControl,
  readBotSwitch,
  setBotLimits,
  setBotMoney,
  startPaperRun,
  stopBot,
} from "./bot"
import { type BotOwner, botFolder } from "./bot-owner"
import { NOW } from "./testing/samples"

const EVERYTHING: OwnChoice[] = ["plan", "money", "limits"]
const MONEY: MoneySettings = {
  bankroll: 0,
  sizing: { kind: "percent", percent: 3 },
  minTrade: 2_000_000,
  maxTrade: 40_000_000,
}
const LIMITS: RiskLimits = { ...DEFAULT_LIMITS, maxDailyLoss: 70_000_000 }

describe.each(["real", "paper"] as const)("damaged commands: %s", (side) => {
  const owner: BotOwner = { userId: "owner", role: "owner", side }
  const file = `${botFolder(owner)}control.json`
  let store: DocumentStore

  const saveMoney = () => setBotMoney(store, owner, NOW, MONEY, LIMITS, false)
  const saveStrategy = () => assignRule(store, owner, NOW, LEARNED_ODDS)
  const start = () => armBot(store, owner, NOW + 1, null)
  const read = () => readBotControl(store, owner)
  const written = async (): Promise<string> =>
    new TextDecoder().decode((await store.read(file))?.body)

  beforeEach(async () => {
    store = memoryStore()
    await saveStrategy()
    await saveMoney()
    await start()
    await store.write(file, (await written()).slice(0, -1))
  })

  it("are not written anew by a start, which says what is lost", async () => {
    const before = await written()
    expect(await start()).toEqual(EVERYTHING)
    expect(await written()).toBe(before)
    expect(await read()).toMatchObject({
      control: { enabled: false, plan: null },
      problem: "damaged",
      lost: EVERYTHING,
    })
  })

  it.each([
    ["the strategy first", saveStrategy, ["money", "limits"], saveMoney],
    ["the settings first", saveMoney, ["plan"], saveStrategy],
  ] as const)(
    "start again on exactly what the owner saved: %s",
    async (_, first, missing, second) => {
      await first()
      expect(await start()).toEqual(missing)
      expect(await read()).toMatchObject({
        control: { enabled: false },
        problem: null,
        lost: missing,
      })
      await second()
      expect(await start()).toEqual([])
      const { control, problem, lost } = await read()
      expect([problem, lost]).toEqual([null, undefined])
      expect(control).toMatchObject({
        enabled: true,
        armedTs: NOW + 1,
        plan: planFor(LEARNED_ODDS),
        money: MONEY,
        limits: LIMITS,
      })
      // A bot from before this was written down takes a part that it does not know for damage.
      expect(await written()).not.toContain("lost")
    }
  )

  it("still miss the size when only the limits were saved", async () => {
    await saveStrategy()
    await setBotLimits(store, owner, NOW, LIMITS)
    expect(await start()).toEqual(["money"])
  })

  it("stay off after a stop, and are no less lost after one", async () => {
    await stopBot(store, owner, NOW)
    await stopBot(store, owner, NOW, true)
    const { control, lost } = await read()
    expect([control.enabled, lost]).toEqual([false, EVERYTHING])
    expect(await start()).toEqual(EVERYTHING)
  })

  it("say off in the store itself after a stop, which is what a bot that is running goes by", async () => {
    expect(await readBotSwitch(store, owner)).toBeNull()
    await stopBot(store, owner, NOW)
    expect(await readBotSwitch(store, owner)).toEqual({
      enabled: false,
      flattenOnStop: false,
    })
  })

  it.each([true, false])(
    "keep whether a stop sells when that can still be read: %s",
    async (flattenOnStop) => {
      const newer = { enabled: true, flattenOnStop, somethingNew: true }
      await store.write(file, JSON.stringify(newer))
      await stopBot(store, owner, NOW)
      expect(await readBotSwitch(store, owner)).toEqual({
        enabled: false,
        flattenOnStop,
      })
      expect((await read()).lost).toEqual(EVERYTHING)
    }
  )

  it("are left as they are by a stop when they say off already, for the app that can read them", async () => {
    const newer = JSON.stringify({
      enabled: false,
      flattenOnStop: false,
      somethingNew: true,
    })
    await store.write(file, newer)
    await stopBot(store, owner, NOW)
    expect(await written()).toBe(newer)
  })

  it("are no less lost after a change that saves none of them", async () => {
    await clearBotOrder(store, owner, NOW, "run-1-A-1")
    expect(await read()).toMatchObject({ problem: null, lost: EVERYTHING })
    expect(await start()).toEqual(EVERYTHING)
  })
})

describe("damaged commands on paper", () => {
  const owner: BotOwner = { userId: "owner", role: "owner", side: "paper" }
  let store: DocumentStore
  beforeEach(async () => {
    store = memoryStore()
    await store.write(`${botFolder(owner)}control.json`, "{")
  })

  it("do not keep the paper run from starting, which brings its own settings", async () => {
    await startPaperRun(store, owner, NOW, true)
    const { control, lost } = await readBotControl(store, owner)
    expect(control).toMatchObject({ enabled: true, plan: PAPER_RUN_PLAN })
    expect(lost).toBeUndefined()
  })

  it("need no size for a bot that cannot read one", async () => {
    await assignRule(store, owner, NOW, LEARNED_ODDS)
    await setBotLimits(store, owner, NOW, LIMITS)
    expect(await armBot(store, owner, NOW, null, false)).toEqual([])
    const { control, lost } = await readBotControl(store, owner)
    expect(control).toMatchObject({ enabled: true, money: null })
    expect(lost).toBeUndefined()
  })
})
