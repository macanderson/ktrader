/** The list of bots by the way that programs take: what an agent can make, what it is refused, and what it reads of a run. */
import { planFor } from "@ktrader/core"
import { addBot, isOldBot, putAway } from "@ktrader/core/bots/list"
import { newRunId } from "@ktrader/core/bots/run-id"
import {
  BEST_SETUPS,
  findVersion,
  STRATEGY_VERSIONS,
} from "@ktrader/core/strategy/catalog"
import { ENGINE_VERSION } from "@ktrader/core/strategy/version"
import {
  botFolder,
  changeBotList,
  ownerOfBot,
  readBotControl,
  readBotList,
  saveBotHistory,
  writeBotStatus,
} from "@ktrader/db"
import { ensureSchema } from "@ktrader/db/client"
import { outcomes } from "@ktrader/db/schema"
import { openTestDatabase } from "@ktrader/db/testing/database"
import { fill, order, outcome, run } from "@ktrader/db/testing/samples"
import { partsOfSetup } from "@ktrader/kalshi/setup-parts"
import { beforeEach, describe, expect, it } from "vitest"

import { sendCommand } from "../../app/api/bot/service"
import { changeBots } from "../../app/api/bots/changes"
import { listRecord } from "../../app/api/bots/list-log"
import {
  botStatus,
  NOW,
  OWNER,
  type TestTools,
  testTools,
} from "../testing/tools"
import { invokeWithWhy as invoke } from "../testing/invoke"

import { type Asker, forModel } from "./invoke"

const HOUR = 3_600_000
/** The versions that get a paper bot each (`each-version.ts`): those of the test of a pace are set up in pairs. */
const WITH_A_BOT = STRATEGY_VERSIONS.filter(
  ({ rule }) => rule.pace === undefined
)

let tools: TestTools
let asker: Asker
beforeEach(async () => {
  tools = testTools()
  asker = { viewer: OWNER, tools, via: "cli", conversation: null }
  // A program on the server that reads the list.
  for (const side of ["real", "paper"] as const)
    await writeBotStatus(tools.store, ownerOfBot(OWNER, { id: side, side }), {
      ...botStatus(side === "real" ? "live" : "paper"),
      ...{ engine: ENGINE_VERSION, grows: true, sets: true, shares: true },
      listed: true,
    })
})

const ask = async (name: string, input: object) => {
  const answer = await invoke(name, input, asker)
  if (!answer.ok) throw new Error(answer.refusal.error)
  return answer.value.value as Record<string, unknown>
}
const refusal = async (name: string, input: object) => {
  const answer = await invoke(name, input, asker)
  if (answer.ok) throw new Error("It was not refused.")
  return answer.refusal
}
const bots = async () => (await readBotList(tools.store, OWNER))?.bots ?? []
const controlOf = async (id: "paper" | "real") =>
  (await readBotControl(tools.store, ownerOfBot(OWNER, { id, side: id })))
    .control
const idOf = async (name: string) =>
  (await bots()).find((bot) => bot.name === name)?.id ?? ""

const on = (strategy: string, series: string) => ({
  strategies: [{ strategy, markets: [{ series }] }],
})
const PAPER = {
  ...{ name: "Above 98", money: "paper" },
  ...on("version:above-98@1", "KXBTC15M"),
}

const ETHER = "KXETH15M"
/** The strategy that our best setups have for Ethereum. */
const best = (): string => {
  const parts = BEST_SETUPS.flatMap((setup) => partsOfSetup(setup, null) ?? [])
  const part = parts.find(({ market }) => market.series === ETHER)
  if (!part) throw new Error("None of our best setups trades Ethereum.")
  return `version:${part.version.id}`
}
const real = (name = "Mine") => ({
  ...{ name, money: "real", series: ETHER, sharePercent: 40 },
  ...on(best(), ETHER),
})

describe("an agent", () => {
  it("makes as many bots on paper as it likes, each with its own commands", async () => {
    await ask("bot_create", PAPER)
    const made = await ask("bot_create", { ...PAPER, name: "Another" })
    const id = await idOf("Another")
    expect(made.done).toBe(
      `Made the bot "Another" and started it. Its id is ${id}.`
    )
    expect(await bots()).toHaveLength(4)
    const read = await ask("bot_status", { bot: id })
    expect(read).toMatchObject({ id, name: "Another", side: "paper" })

    await ask("bot_stop", { bot: id })
    const owner = ownerOfBot(OWNER, { id, side: "paper" })
    const first = { id: await idOf("Above 98"), side: "paper" as const }
    const enabled = async (of: typeof owner) =>
      (await readBotControl(tools.store, of)).control.enabled
    expect(await enabled(owner)).toBe(false)
    expect(await enabled(ownerOfBot(OWNER, first))).toBe(true)
  })

  it.each(["above-98@2", "above-98@3"])(
    "gives a paper bot %s on Dogecoin, when it makes the bot and later",
    async (version) => {
      const doge = on(`version:${version}`, "KXDOGE15M")
      await ask("bot_create", { ...PAPER, name: "Doge", ...doge })
      await ask("bot_assign_strategies", { bot: "paper", ...doge })
      for (const id of [await idOf("Doge"), "paper"]) {
        const owner = ownerOfBot(OWNER, { id, side: "paper" })
        const { control } = await readBotControl(tools.store, owner)
        expect(control.plan).toMatchObject({
          kind: "set",
          legs: [
            {
              rule: findVersion(version)?.rule,
              markets: [{ series: "KXDOGE15M", share: 1 }],
            },
          ],
        })
      }
      const money = { money: "real", series: "KXDOGE15M", sharePercent: 40 }
      for (const refused of [
        await refusal("bot_create", { name: "Real", ...money, ...doge }),
        await refusal("bot_assign_strategies", { bot: "real", ...doge }),
      ])
        expect(refused.error).toContain("cannot trade the series KXDOGE15M")
    }
  )

  it("finds the call for the paper bot of each strategy version, and nothing more to make once they are carried out", async () => {
    type ToMake = {
      version: string
      toCarryOut: { capability: string; input: object }
    }[]
    const missing = async () => {
      const read = await ask("bots_list", {})
      const { versionsWithoutPaperBot, versionsLeftOut } = read
      return { toMake: versionsWithoutPaperBot as ToMake, versionsLeftOut }
    }
    const nothing = { toMake: [], versionsLeftOut: 0 }
    const [gone, ...kept] = WITH_A_BOT.map(({ id }) => id)
    await ask("strategy_delete", { strategies: [`version:${gone}`] })
    const before = await controlOf("paper")

    const first = await missing()
    expect(first.toMake.length).toBeGreaterThan(0)
    expect(first.versionsLeftOut).toBe(kept.length - first.toMake.length)
    for (
      let next = first.toMake;
      next.length > 0;
      next = (await missing()).toMake
    )
      for (const { toCarryOut } of next) {
        const { capability, input } = toCarryOut
        const { done } = await ask(capability, input)
        expect(done).toMatch(/ and started it\. Its id is /)
      }
    expect(await missing()).toEqual(nothing)
    const made = (await bots()).filter(({ id }) => !isOldBot(id))
    expect(made.map(({ version, side }) => [version, side])).toEqual(
      kept.map((version) => [version, "paper"])
    )
    // The bots that were there go on as they were.
    expect(await controlOf("paper")).toEqual(before)

    // Neither one that was stopped nor one that was put away is made again.
    const [stopped, away] = made
    await ask("bot_stop", { bot: stopped?.id })
    await ask("bot_put_away", { bot: away?.id })
    expect(await missing()).toEqual(nothing)
  })

  it("is offered no bot for a version while it cannot be known which ones have one", async () => {
    const paper = ownerOfBot(OWNER, { id: "paper", side: "paper" })
    const name = `${botFolder(paper)}control.json`
    await tools.store.write(name, "not json")
    expect((await ask("bots_list", {})).versionsWithoutPaperBot).toBe(null)
    // A stop writes commands that can be read, and what the bot was to trade is still lost.
    const stopped = await sendCommand(await tools.bot("paper"), {
      kind: "stop",
    })
    expect(stopped.ok).toBe(true)
    expect((await controlOf("paper")).plan).toBe(null)
    expect((await ask("bots_list", {})).versionsWithoutPaperBot).toBe(null)
    // A program from before the list runs no other bot.
    await writeBotStatus(tools.store, paper, botStatus("paper"))
    expect(await ask("bots_list", {})).toMatchObject({
      ...{ whyNoNewBot: expect.any(String), versionsWithoutPaperBot: null },
    })
  })

  it("reads each of our best setups as an input for the bot that it asked about", async () => {
    await ask("bot_create", { ...PAPER, name: "Second paper" })
    await ask("bot_create", real("Second real"))
    for (const name of ["Second paper", "Second real"]) {
      const id = await idOf(name)
      const read = (await ask("bot_status", { bot: id })) as {
        bestSetups: { setups: Record<string, unknown>[] } | null
      }
      const inputs = (read.bestSetups?.setups ?? []).map((setup) =>
        Object.entries(setup).filter(([key]) => key.startsWith("inputOf"))
      )
      expect(inputs.length, name).toBeGreaterThan(0)
      for (const input of inputs)
        expect(input, name).toMatchObject([[expect.any(String), { bot: id }]])
    }
  })

  it("gives a bot with real money a contract type and a share, and the others keep the rest", async () => {
    const made = await ask("bot_create", real())
    expect(made.details).toContainEqual({
      label: "Share of the capital",
      value: "40%",
    })
    const { bots: listed } = (await ask("bots_list", {})) as {
      bots: { name: string; sharePercent: number | null }[]
    }
    expect(listed.map((bot) => [bot.name, bot.sharePercent])).toEqual([
      ["Real money", 60],
      ["Mine", 40],
      ["Paper", null],
    ])
  })

  it("says in which account at Kalshi a new bot trades, and puts it there", async () => {
    const cash = { cash: 500_000_000, cashElsewhere: 0 }
    const usable = [0, 3].map((subaccount) => ({ subaccount, ...cash }))
    await writeBotStatus(
      tools.store,
      ownerOfBot(OWNER, { id: "real", side: "real" }),
      {
        ...{ ...botStatus("live"), engine: ENGINE_VERSION, listed: true },
        ...{ grows: true, sets: true, shares: true },
        accounts: { used: 0, usable, isBound: false },
      }
    )
    const label = "Account at Kalshi"
    const made = await ask("bot_create", { ...real(), subaccount: 3 })
    expect(made.details).toContainEqual({ label, value: "subaccount 3" })
    const { control } = await readBotControl(
      tools.store,
      ownerOfBot(OWNER, { id: await idOf("Mine"), side: "real" })
    )
    expect(control).toMatchObject({ enabled: true, subaccount: 3 })
    const paper = await refusal("bot_create", { ...PAPER, subaccount: 3 })
    expect(paper.error).toMatch(/no subaccount/)
  })

  it("gives a bot with real money any strategy that an agent chooses", async () => {
    const older = on("version:learned-odds@1", ETHER)
    await ask("bot_create", { ...real(), ...older })
    expect(await bots()).toHaveLength(3)
    await ask("bot_assign_strategies", { bot: await idOf("Mine"), ...older })
  })

  it("hears why a bot cannot be made before anything is written down", async () => {
    await ask("bot_create", real())
    const taken = await refusal("bot_create", real("Twice"))
    expect(taken.reason).toBe("series_taken")
    const same = await refusal("bot_create", { ...PAPER, name: "mine" })
    expect(same.error).toBe("There is a bot called mine already.")
    const half = await refusal("bot_create", { ...real("Half"), series: null })
    expect(half.error).toMatch(/needs series and sharePercent/)
    expect(await bots()).toHaveLength(3)
  })

  it("calls a program that gave its name an agent, and not the owner", async () => {
    asker = { ...asker, agentId: "fx-paper-bot" }
    await ask("bot_create", PAPER)
    const signed = {
      by: "an agent, with the command line",
      agent: "fx-paper-bot",
    }
    const { newestChanges } = await ask("bots_list", {})
    expect(newestChanges).toMatchObject([signed])
    const { newestCommands } = await ask("bot_status", {
      bot: await idOf(PAPER.name),
    })
    expect(newestCommands).toEqual(
      expect.arrayContaining([expect.objectContaining(signed)])
    )
  })

  it("shares out the capital, and reads what each had before", async () => {
    await ask("bot_create", real())
    const id = await idOf("Mine")
    const done = await ask("bot_shares_set", {
      shares: [{ bot: id, percent: 25 }],
    })
    expect(done.details).toEqual([
      { label: "Money", value: "Real money, on your Kalshi account" },
      { label: "Real money", value: "From 60% to 75%" },
      { label: "Mine", value: "From 40% to 25%" },
    ])
    const twice = { bot: id, percent: 10 }
    expect(
      (await refusal("bot_shares_set", { shares: [twice, twice] })).error
    ).toBe("Name each bot once.")
    expect(
      (
        await refusal("bot_shares_set", {
          shares: [
            { bot: id, percent: 50 },
            { bot: "real", percent: 60 },
          ],
        })
      ).error
    ).toMatch(/add up to 110%/)
  })

  it("renames a bot and puts it away, and its share goes back", async () => {
    await ask("bot_create", real())
    const id = await idOf("Mine")
    await ask("bot_rename", { bot: id, name: "Ether" })
    await ask("bot_put_away", { bot: id })
    const read = await ask("bots_list", {})
    expect(read.putAway).toMatchObject([{ bot: id, name: "Ether" }])
    expect(read.bots).toMatchObject([{ bot: "real", sharePercent: 100 }, {}])
    expect((await refusal("bot_put_away", { bot: id })).error).toMatch(
      /put away already/
    )
  })

  it("puts a bot away whose commands cannot be read, and stops it with that", async () => {
    await ask("bot_create", real())
    const id = await idOf("Mine")
    const owner = ownerOfBot(OWNER, { id, side: "real" })
    await tools.store.write(`${botFolder(owner)}control.json`, "{")
    await ask("bot_put_away", { bot: id })
    expect((await ask("bots_list", {})).putAway).toMatchObject([{ bot: id }])
    expect(await readBotControl(tools.store, owner)).toMatchObject({
      problem: null,
      control: { enabled: false },
    })
  })

  it("reads who changed the list last, and the commands of a change have the same giver", async () => {
    const byHand = {
      ...{ kind: "create", name: "By hand", side: "paper", series: null },
      ...{ share: null, starts: true },
      legs: [
        {
          ...{ id: "a", strategy: "version:above-98@1" },
          markets: [{ series: "KXBTC15M", share: 1 }],
        },
      ],
    }
    await changeBots(await tools.bot("paper"), byHand, "page")
    await ask("bot_create", real())
    const id = await idOf("Mine")
    asker = { ...asker, via: "shepherd" }
    await ask("bot_shares_set", { shares: [{ bot: id, percent: 30 }] })
    await ask("bot_put_away", { bot: id })

    const owner = { by: "the owner, on the Bot page" }
    const program = {
      by: "the owner or another agent, with the command line",
      agent: "cli",
    }
    const shepherd = { by: "the shepherd", agent: "shepherd" }
    expect((await ask("bots_list", {})).newestChanges).toEqual([
      {
        ...{ time: "2026-12-28T19:22:30.000Z", ...shepherd },
        change: expect.any(String) as string,
        ...{ what: "Stop Mine and put it away.", outcome: "Done." },
      },
      expect.objectContaining({
        ...{ ...shepherd, what: "Share out the capital: Mine 30%." },
      }),
      expect.objectContaining(program),
      expect.objectContaining({
        ...{ ...owner, what: "Make the paper bot By hand and start it." },
      }),
    ])
    const commandsOf = async (bot: string) =>
      (await ask("bot_status", { bot })).newestCommands
    expect(await commandsOf(await idOf("By hand"))).toMatchObject([owner])
    expect(await commandsOf(id)).toMatchObject([
      { ...shepherd, title: "Stop" },
      program,
      program,
    ])
  })

  it("is told when nobody can read who changed the list", async () => {
    const name = `${listRecord(OWNER)}000000001.json`
    await tools.store.write(name, "not json")
    const damaged = { state: "damaged", name }
    expect((await ask("bots_list", {})).newestChanges).toEqual(damaged)
    tools.store.list = () => Promise.reject(new Error("no answer"))
    const { newestChanges, bots: listed } = await ask("bots_list", {})
    expect(newestChanges).toEqual({ state: "unreachable" })
    expect(listed).toHaveLength(2)
  })

  it("cannot start or change a bot that was put away, and still reads it", async () => {
    await ask("bot_create", PAPER)
    const bot = await idOf("Above 98")
    await ask("bot_put_away", { bot })
    const other = { bot, strategy: "version:above-98@1" }
    for (const [name, input] of [
      ["bot_start", { bot, minutes: null }],
      ["bot_assign_strategy", other],
      ["bot_start_over", other],
    ] as const)
      expect((await refusal(name, input)).error, name).toMatch(/was put away/)
    expect(await ask("bot_status", { bot })).toMatchObject({ id: bot })
    await ask("bot_stop", { bot })
  })

  it("is told of a bot that is not on the list", async () => {
    for (const name of ["bot_status", "bot_start", "bot_ledger"])
      expect((await refusal(name, { bot: "b00000" })).reason, name).toBe(
        "no_such_bot"
      )
    expect((await refusal("bots_compare", { of: "b00000" })).reason).toBe(
      "no_such_bot"
    )
  })
})

it("reads the ledger of a run: what was bought, and that it was held to the close", async () => {
  const database = await openTestDatabase()
  await ensureSchema(database.db)
  const withDatabase = testTools(OWNER, () => Promise.resolve(database.db))
  asker = { ...asker, tools: withDatabase }

  const rule = findVersion("above-98@1")?.rule
  if (!rule) throw new Error("The catalog has no above-98@1.")
  const id = newRunId(false, NOW - 5 * HOUR)
  const ticker = "KXBTC15M-26DEC281300-00"
  const one = { clientId: `${id}-1`, ticker }
  await saveBotHistory(database.db, OWNER, {
    run: run({ id, plan: planFor(rule), startedTs: NOW - 5 * HOUR }),
    orders: [order(one)],
    fills: [
      fill({
        ...{ ...one, id: "1", price: 9_800, qty: 1_000, fee: 20_000 },
        ts: NOW - 3 * HOUR,
      }),
    ],
  })
  await database.db.insert(outcomes).values({
    ...outcome({ ticker, seriesTicker: "KXBTC15M", result: "yes" }),
    recordedTs: NOW,
  })

  const read = await ask("bot_ledger", { bot: "paper" })
  expect(read.run).toMatchObject({
    ...{ run: id, profitDollars: 0.18, wins: 1, heldToTheClose: 1 },
    // No strategy had a test before this run.
    monthsAgainstTheProjection: {
      nothingProjected: expect.stringContaining("had no test") as string,
    },
    trades: [
      {
        ...{ ticker, contract: "yes", ended: "held to the close", sold: null },
        ...{ profitDollars: 0.18, paidOutDollars: 10 },
        bought: { contracts: 10, averagePriceCents: 98, feesDollars: 0.02 },
      },
    ],
  })
  expect(read.run).toMatchObject({
    // The status is about no run, so nobody knows how often the bot checked in this one.
    whatTheBotDid: { minutesChecked: null, contractsBought: 10 },
  })

  // Beside the other bots the same result is too early to tell, and comes with how to read it.
  const compared = await ask("bots_compare", {})
  expect(compared).toMatchObject({
    howToReadAVerdict: expect.stringContaining("30 trades on 5 days") as string,
    ...{ botsThatTheMarginsAreFor: 1, paperBotsLeftOut: 0 },
    bots: [
      { bot: "real", verdict: "No trades yet" },
      {
        ...{ bot: "paper", verdict: "Too early to tell", tradesOver: 1 },
        forOneContract: { madeCents: 1.8, marginCents: null },
        deepestFall: { percentOfTheAccount: null, dollars: 0 },
        alikeWithTheMainPaperBot: "This is the main paper bot.",
        ...{ minutesCheapEnough: null, ordersSent: null, contractsBought: 10 },
      },
    ],
  })

  const { runs } = await ask("strategy_runs", {
    strategy: "version:above-98@1",
  })
  expect(runs).toMatchObject([{ run: id, botName: "Paper" }])
  await database.close()
})

it("tells a model of 60 bots at once, each with its newest run, of versions without a paper bot, and of the newest that were put away", async () => {
  const database = await openTestDatabase()
  await ensureSchema(database.db)
  const withDatabase = testTools(OWNER, () => Promise.resolve(database.db))
  asker = { ...asker, tools: withDatabase }
  const rule = findVersion("learned-odds@1")?.rule
  if (!rule) throw new Error("The catalog has no learned-odds@1.")
  // 58 in use beside the first two, and 25 that were put away, the last one last.
  const made = Array.from({ length: 83 }, (_, index) => ({
    id: `b${String(index).padStart(5, "0")}`,
    name: `Learned odds on every coin, number ${index}`,
  }))
  const away = made.slice(58)
  await changeBotList(withDatabase.store, OWNER, (bots) =>
    away.reduce(
      (list, { id }, index) => putAway(list, id, NOW + index),
      made.reduce(
        (list, bot) =>
          addBot(list, {
            ...{ ...bot, side: "paper", series: null, share: null },
            ...{ version: null, createdTs: NOW - 5 * HOUR },
          }),
        bots
      )
    )
  )
  for (const bot of made) {
    const id = newRunId(false, NOW - 5 * HOUR, bot.id)
    await saveBotHistory(database.db, OWNER, {
      run: run({ id, plan: planFor(rule), startedTs: NOW - 5 * HOUR }),
      orders: [],
      fills: [],
    })
  }
  const answer = await invoke("bots_list", {}, asker)
  if (!answer.ok) throw new Error(answer.refusal.error)
  const text = forModel("bots_list", answer.value)
  expect(text).not.toMatch(/Cut off here/)
  const read = JSON.parse(text) as {
    versionsWithoutPaperBot: unknown[]
    versionsLeftOut: number
    bots: { bot: string; newestRun: { run: string } | null }[]
    putAway: { bot: string }[]
    putAwayLeftOut: number
  }
  expect(read.bots).toHaveLength(60)
  expect(read.versionsWithoutPaperBot.length + read.versionsLeftOut).toBe(
    WITH_A_BOT.length
  )
  expect(read.bots.filter(({ newestRun }) => newestRun !== null)).toHaveLength(
    58
  )
  expect(read.putAway.map(({ bot }) => bot)).toEqual(
    away
      .map(({ id }) => id)
      .toReversed()
      .slice(0, 10)
  )
  expect(read.putAwayLeftOut).toBe(15)
  // These bots never traded. One that did takes about 100 letters more, and that has to fit as well.
  expect(text.length + 100 * read.bots.length).toBeLessThan(40_000)
  await database.close()
})
