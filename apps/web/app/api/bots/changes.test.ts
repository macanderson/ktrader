/** What can be done to the list of bots, and what is refused before anything is written. */
import { type BotAccounts } from "@ktrader/core"
import { WHOLE_SHARE } from "@ktrader/core/bots/list"
import { findVersion } from "@ktrader/core/strategy/catalog"
import { ENGINE_VERSION } from "@ktrader/core/strategy/version"
import {
  botFolder,
  changeBotList,
  ownerOfBot,
  readBotControl,
  readBotList,
  setKalshiAccount,
  writeBotStatus,
} from "@ktrader/db"
import { describe, expect, it } from "vitest"

import { botStatus, NOW, OWNER, testTools } from "../../../server/testing/tools"
import type { BotListChange } from "../../bots/api"
import { type BotTools, sendCommand } from "../bot/service"
import { changeBots } from "./changes"
import { readBots } from "./list"
import { type ListLogEntry, listRecord, readListChanges } from "./list-log"

const leg = (series: string, share = 1) => ({
  id: "a",
  strategy: "version:above-98@1",
  markets: [{ series, share }],
})
const PAPER: BotListChange = {
  ...{ kind: "create", name: "Above 98", side: "paper", series: null },
  ...{ share: null, legs: [leg("KXBTC15M")], starts: true },
}
const ETHER: BotListChange = {
  ...{ kind: "create", name: "Ether", side: "real", series: "KXETH15M" },
  ...{ share: 4_000, legs: [leg("KXETH15M")], starts: true },
}

/** A program on the server that reads the list, and has said so for both old bots. */
async function bench(listed: boolean | undefined = true): Promise<BotTools> {
  const tools = await testTools().bot("paper")
  for (const side of ["real", "paper"] as const)
    await writeBotStatus(tools.store, ownerOfBot(OWNER, { id: side, side }), {
      ...botStatus(side === "real" ? "live" : "paper"),
      ...{ engine: ENGINE_VERSION, grows: true, sets: true, shares: true },
      ...(listed && { listed }),
    })
  return tools
}
const changed = async (tools: BotTools, change: unknown) => {
  const answer = await changeBots(tools, change)
  if (!answer.ok) throw new Error(answer.refusal.error)
  return answer.value
}
const refusal = async (tools: BotTools, change: unknown) => {
  const answer = await changeBots(tools, change)
  if (answer.ok) throw new Error("It was not refused.")
  return [answer.status, answer.refusal.reason, answer.refusal.error]
}
const listOf = async ({ store }: BotTools) =>
  (await readBotList(store, OWNER))?.bots ?? []
const controlOf = async (
  { store }: BotTools,
  bot: { id: string; side: "real" | "paper" }
) => (await readBotControl(store, ownerOfBot(OWNER, bot))).control
/** Oldest first. */
const logOf = async ({ store }: BotTools) => {
  const log = await readListChanges(store, OWNER, 100)
  if (log.state !== "ready") throw new Error(`The list is ${log.state}.`)
  return log.entries.map(({ what, outcome }) => [what, outcome]).reverse()
}
/** A month of changes as the app wrote it until January 2027. */
const OLD_MONTH = `bot/${OWNER.userId}/list-changes/2026-12.json`

describe("a new bot", () => {
  it("on paper starts in an account of its own, and the bots that run are left alone", async () => {
    const tools = await bench()
    const before = await controlOf(tools, { id: "paper", side: "paper" })
    const { bot, problem } = await changed(tools, PAPER)
    expect(problem).toBe(null)
    expect(bot).toMatchObject({ name: "Above 98", side: "paper", share: null })
    const control = await controlOf(tools, bot ?? { id: "", side: "paper" })
    expect(control).toMatchObject({ enabled: true, mode: "paper" })
    expect(control.money?.openedTs).toBe(NOW)
    expect(await controlOf(tools, { id: "paper", side: "paper" })).toEqual(
      before
    )
    expect(await logOf(tools)).toEqual([
      ["Make the paper bot Above 98 and start it.", "Done."],
    ])
  })

  it("on paper is noted as that of its version when it trades one alone", async () => {
    const tools = await bench()
    const versionOf = async (name: string, legs: unknown[]) =>
      (await changed(tools, { ...PAPER, name, legs })).bot?.version
    const [one, two] = [leg("KXBTC15M"), leg("KXETH15M")]
    const other = { ...two, id: "b", strategy: "version:learned-odds@1" }
    expect(await versionOf("One", [one])).toBe("above-98@1")
    expect(await versionOf("Coins", [one, { ...two, id: "b" }])).toBe(
      "above-98@1"
    )
    expect(await versionOf("Two", [one, other])).toBe(null)
    expect((await changed(tools, ETHER)).bot?.version).toBe(null)
  })

  it("is one of as many on paper as somebody likes, each with another id", async () => {
    const tools = await bench()
    for (let n = 1; n <= 12; n++)
      await changed(tools, { ...PAPER, name: `Paper ${n}` })
    const ids = (await listOf(tools)).map(({ id }) => id)
    expect(new Set(ids).size).toBe(14)
  })

  it("with real money gets its share, and all of them make up the whole", async () => {
    const tools = await bench()
    const { bot, bots } = await changed(tools, ETHER)
    expect(bot).toMatchObject({ series: "KXETH15M", share: 4_000 })
    const shares = bots
      .filter(({ side }) => side === "real")
      .map(({ share }) => share)
    expect(shares).toEqual([6_000, 4_000])
    const control = await controlOf(tools, bot ?? { id: "", side: "real" })
    expect(control).toMatchObject({ enabled: true, mode: "live" })
    expect((await logOf(tools))[0]?.[0]).toBe(
      "Make Ether, a bot with real money for Ethereum with 40% of the capital, and start it."
    )
  })

  describe("with real money, where the program knows the accounts at Kalshi", () => {
    const REAL = ownerOfBot(OWNER, { id: "real", side: "real" })
    const at = (subaccount: number) => ({
      ...{ subaccount, cash: 500_000_000, cashElsewhere: 0 },
    })
    const withAccounts = async (accounts: Partial<BotAccounts> = {}) => {
      const tools = await bench()
      await writeBotStatus(tools.store, REAL, {
        ...{ ...botStatus("live"), engine: ENGINE_VERSION, listed: true },
        ...{ grows: true, sets: true, shares: true },
        accounts: {
          used: 0,
          usable: [at(0), at(3)],
          isBound: false,
          ...accounts,
        },
      })
      return tools
    }
    const madeIn = async (tools: BotTools, change: BotListChange) => {
      const { bot, problem } = await changed(tools, change)
      expect(problem).toBe(null)
      const control = await controlOf(tools, bot ?? { id: "", side: "real" })
      expect(control).toMatchObject({ enabled: true, mode: "live" })
      return control.subaccount
    }

    it("trades in the account that the owner picked, also before the bot there has followed", async () => {
      const tools = await withAccounts({ isBound: true })
      await setKalshiAccount(tools.store, REAL, NOW, 3)
      expect(await madeIn(tools, ETHER)).toBe(3)
    })

    it("trades in the account of the first bot when nobody picked one", async () => {
      expect(await madeIn(await withAccounts({ used: 3 }), ETHER)).toBe(3)
    })

    it("trades in the account that was asked for, and the first bot stays where it is", async () => {
      const tools = await withAccounts({ isBound: true })
      expect(await madeIn(tools, { ...ETHER, subaccount: 3 })).toBe(3)
      const first = await controlOf(tools, { id: "real", side: "real" })
      expect(first.subaccount).toBe(undefined)
      expect((await logOf(tools))[0]?.[0]).toContain("in subaccount 3")
    })

    it("is not made for an account that the key can't use", async () => {
      const tools = await withAccounts()
      const [, reason, error] = await refusal(tools, {
        ...ETHER,
        subaccount: 9,
      })
      expect([reason, error]).toEqual([
        "bad_account",
        expect.stringContaining("can't use subaccount 9"),
      ])
      expect(await listOf(tools)).toHaveLength(2)
    })

    it("leaves a paper bot without one", async () => {
      const tools = await withAccounts({ used: 3 })
      const { bot } = await changed(tools, PAPER)
      const control = await controlOf(tools, bot ?? { id: "", side: "paper" })
      expect(control.subaccount).toBe(undefined)
      const asked = { ...PAPER, name: "Two", subaccount: 3 }
      expect((await refusal(tools, asked))[2]).toContain("no account at Kalshi")
    })
  })

  it("gets no account from a program that would take it for damaged, and is not made when one was asked for", async () => {
    const tools = await bench()
    const asked = await refusal(tools, { ...ETHER, subaccount: 3 })
    expect(asked[1]).toBe("old_bot")
    const { bot } = await changed(tools, ETHER)
    const control = await controlOf(tools, bot ?? { id: "", side: "real" })
    expect(control).toMatchObject({ enabled: true })
    expect(control.subaccount).toBe(undefined)
  })

  it("stays off when nobody asked for its start", async () => {
    const tools = await bench()
    const { bot } = await changed(tools, { ...ETHER, starts: false })
    const control = await controlOf(tools, bot ?? { id: "", side: "real" })
    expect(control.enabled).toBe(false)
    expect(control.plan).not.toBe(null)
  })

  it("is refused with real money for a contract type that another bot trades with real money", async () => {
    const tools = await bench()
    await changed(tools, ETHER)
    const again = await refusal(tools, { ...ETHER, name: "Ether 2" })
    expect(again[1]).toBe("series_taken")
    expect(again[2]).toContain("Ether already trades Ethereum with real money")
    expect(await listOf(tools)).toHaveLength(3)
  })

  it("is told which contract types are taken: those of each bot with real money, and of the first one while it is on", async () => {
    const tools = await bench()
    const taken = async () => {
      const answer = await readBots(tools)
      return answer.ok ? answer.value.taken : null
    }
    expect(await taken()).toEqual([])
    await changed(tools, PAPER)
    await changed(tools, ETHER)
    expect(await taken()).toEqual(["KXETH15M"])
    const viewer = ownerOfBot(OWNER, { id: "real", side: "real" })
    for (const command of [
      { kind: "assign_set", legs: [leg("KXSOL15M")] },
      { kind: "arm", forMs: null },
    ])
      expect(await sendCommand({ ...tools, viewer }, command)).toMatchObject({
        ok: true,
      })
    expect(await taken()).toEqual(["KXSOL15M", "KXETH15M"])
  })

  it("is refused for strategies on another contract type than its own", async () => {
    const tools = await bench()
    expect(
      await refusal(tools, { ...ETHER, legs: [leg("KXSOL15M")] })
    ).toContain("series_taken")
    expect(await listOf(tools)).toHaveLength(2)
  })

  it.each([
    [{ name: " " }, "a name"],
    [{ name: "paper" }, "There is a bot called paper already"],
    [{ legs: [] }, "Choose a strategy"],
    [{ share: 5_000 }, "takes no share"],
    [{ side: "real" }, "Choose the contract type"],
    [{ side: "real", series: "NOPE" }, "Choose the contract type"],
    [{ side: "real", series: "KXETH15M", share: 10_001 }, "from 0 to 100"],
  ])("is refused with %j", async (part, words) => {
    const tools = await bench()
    const [status, reason, error] = await refusal(tools, { ...PAPER, ...part })
    expect([status, reason]).toEqual([400, "bad_bot"])
    expect(error).toContain(words)
    expect(await listOf(tools)).toHaveLength(2)
  })

  it("is refused while the program on the server runs two bots only", async () => {
    const tools = await bench(false)
    const [, reason, error] = await refusal(tools, PAPER)
    expect(reason).toBe("old_bot")
    expect(error).toContain("runs two bots only")
    expect(await listOf(tools)).toHaveLength(2)
  })

  it("is refused with a strategy that the program on the server is too old for", async () => {
    const tools = await bench()
    const paper = ownerOfBot(OWNER, { id: "paper", side: "paper" })
    const old = { ...botStatus("paper"), listed: true, engine: 1 }
    await writeBotStatus(tools.store, paper, old)
    expect((await refusal(tools, PAPER))[1]).toBe("old_bot")
    expect(await listOf(tools)).toHaveLength(2)
  })

  it("is refused when its strategy is not there", async () => {
    const tools = await bench()
    const legs = [{ ...leg("KXBTC15M"), strategy: "version:nothing@1" }]
    expect((await refusal(tools, { ...PAPER, legs }))[1]).toBe(
      "no_such_strategy"
    )
    expect(await listOf(tools)).toHaveLength(2)
  })
})

describe("the shares of the capital", () => {
  const sharesOf = async (tools: BotTools) =>
    (await listOf(tools))
      .filter(({ side, archivedTs }) => side === "real" && archivedTs === null)
      .map(({ share }) => share)

  it("change together, and the ones not named keep their proportions", async () => {
    const tools = await bench()
    const { bot } = await changed(tools, ETHER)
    await changed(tools, { kind: "shares", shares: { [bot?.id ?? ""]: 7_500 } })
    expect(await sharesOf(tools)).toEqual([2_500, 7_500])
    expect((await logOf(tools)).at(-1)).toEqual([
      "Share out the capital: Ether 75%.",
      "Done.",
    ])
  })

  it("are refused when they do not make up the whole", async () => {
    const tools = await bench()
    const { bot } = await changed(tools, ETHER)
    const shares = { real: 5_000, [bot?.id ?? ""]: 4_000 }
    const [status, , error] = await refusal(tools, { kind: "shares", shares })
    expect(status).toBe(400)
    expect(error).toContain("add up to 90%")
    expect(await sharesOf(tools)).toEqual([6_000, 4_000])
    expect((await logOf(tools)).at(-1)?.[1]).toContain("add up to 90%")
  })
})

describe("a bot that is put away", () => {
  it("is told to stop first, and its share goes to the others", async () => {
    const tools = await bench()
    const { bot } = await changed(tools, ETHER)
    const { id } = bot ?? { id: "" }
    const { bots } = await changed(tools, { kind: "put_away", bot: id })
    expect(bots.find((one) => one.id === id)?.archivedTs).toBe(NOW)
    expect(bots.find((one) => one.id === "real")?.share).toBe(WHOLE_SHARE)
    expect((await controlOf(tools, { id, side: "real" })).enabled).toBe(false)
    // Its contract type is free again.
    expect((await changed(tools, ETHER)).bot?.id).not.toBe(id)
  })

  describe("on paper keeps the version that it traded alone last", () => {
    const [ONE, TWO] = ["above-98@1", "learned-odds@1"] as const
    const legs = (version: string) => [
      { ...leg("KXBTC15M"), strategy: `version:${version}` },
    ]
    /** One for `ONE`. */
    const madeBot = async (tools: BotTools) => {
      const { bot } = await changed(tools, PAPER)
      if (!bot) throw new Error("No bot was made.")
      return { bot, viewer: ownerOfBot(OWNER, bot) }
    }
    /** As every bot from before the list kept versions has none. */
    const forgetVersion = ({ store }: BotTools) =>
      changeBotList(store, OWNER, (bots) =>
        bots.map((bot) => ({ ...bot, version: null }))
      )
    const isOffered = async (tools: BotTools, version: string) => {
      const answer = await readBots(tools)
      if (!answer.ok || answer.value.toMake === null)
        throw new Error("Nobody can tell.")
      return answer.value.toMake.some((one) => one.version === version)
    }

    it("so nobody is offered another bot for it, also when none was noted before", async () => {
      const tools = await bench()
      const { bot } = await madeBot(tools)
      await forgetVersion(tools)
      const away = await changed(tools, { kind: "put_away", bot: bot.id })
      expect(away.bot).toMatchObject({ version: ONE, archivedTs: NOW })
      expect(await isOffered(tools, ONE)).toBe(false)
      expect(await isOffered(tools, TWO)).toBe(true)
    })

    it("in place of the one that it was made for", async () => {
      const tools = await bench()
      const { bot, viewer } = await madeBot(tools)
      const command = { kind: "assign_set", legs: legs(TWO) }
      const assigned = await sendCommand({ ...tools, viewer }, command)
      expect(assigned.ok).toBe(true)
      const away = await changed(tools, { kind: "put_away", bot: bot.id })
      expect(away.bot?.version).toBe(TWO)
      expect(await isOffered(tools, TWO)).toBe(false)
    })

    it("by its last run, where its commands were damaged", async () => {
      const tools = await bench()
      const { bot, viewer } = await madeBot(tools)
      await forgetVersion(tools)
      await writeBotStatus(tools.store, viewer, {
        ...{ ...botStatus("paper"), engine: ENGINE_VERSION, sets: true },
        strategy: findVersion(ONE)?.hash ?? null,
      })
      await tools.store.write(`${botFolder(viewer)}control.json`, "not json")
      const away = await changed(tools, { kind: "put_away", bot: bot.id })
      expect(away.bot?.version).toBe(ONE)
    })

    it("and is not put away while nobody can read what that is", async () => {
      /** Puts a bot away, and storage gives no answer to the read of its commands with this number. */
      const putAwayWith = async (broken: number | null) => {
        const tools = await bench()
        const { bot, viewer } = await madeBot(tools)
        await forgetVersion(tools)
        const name = `${botFolder(viewer)}control.json`
        const { read } = tools.store
        let reads = 0
        tools.store.read = (...asked) =>
          asked[0] === name && ++reads === broken
            ? Promise.reject(new Error("no answer"))
            : read(...asked)
        const put = () => changeBots(tools, { kind: "put_away", bot: bot.id })
        return { answer: await put(), reads, put }
      }
      // The last read comes after the stop, for the version.
      const { reads } = await putAwayWith(null)
      const { answer, put } = await putAwayWith(reads)
      expect(answer).toMatchObject({ refusal: { reason: "unreachable" } })
      expect(await put()).toMatchObject({ value: { bot: { version: ONE } } })
    })
  })

  it("is never one of the first two", async () => {
    const tools = await bench()
    const [status, , error] = await refusal(tools, {
      ...{ kind: "put_away", bot: "real" },
    })
    expect(status).toBe(400)
    expect(error).toContain("You can stop it")
  })
})

describe("a change of the list", () => {
  it("gives a bot another name and leaves the rest", async () => {
    const tools = await bench()
    const change = { kind: "rename", bot: "paper", name: "First on paper" }
    const { bot } = await changed(tools, change)
    expect(bot).toMatchObject({ id: "paper", name: "First on paper" })
    expect(await logOf(tools)).toEqual([
      ["Call Paper First on paper.", "Done."],
    ])
  })

  it.each([
    [{ kind: "rename", bot: "b00009", name: "New" }, 404],
    [{ kind: "put_away", bot: "b00009" }, 404],
    [{ kind: "shares", shares: { b00009: 5_000 } }, 400],
    [{ kind: "shares", shares: { real: "all" } }, 400],
    [{ kind: "delete", bot: "paper" }, 400],
  ])("is refused when nobody can make it: %j", async (change, status) => {
    const tools = await bench()
    const before = await listOf(tools)
    expect((await refusal(tools, change))[0]).toBe(status)
    expect(await listOf(tools)).toEqual(before)
  })

  it("keeps who made the ones before it, also a word that only a newer app knows", async () => {
    const tools = await bench()
    const newer: ListLogEntry = {
      ...{ id: "newer", ts: NOW, userId: OWNER.userId, by: "phone" },
      ...{ what: "Call Paper Practice.", outcome: "Done." },
    }
    const file = JSON.stringify({ entries: [newer] })
    await tools.store.write(OLD_MONTH, file)
    await changed(tools, { kind: "rename", bot: "paper", name: "Mine" })
    expect(await readListChanges(tools.store, OWNER, 5)).toMatchObject({
      state: "ready",
      entries: [{ what: "Call Paper Mine.", outcome: "Done." }, newer],
    })
    // What an older app wrote is read, and never written again.
    const old = await tools.store.read(OLD_MONTH)
    expect(new TextDecoder().decode(old?.body)).toBe(file)
  })

  it("is not made when it could not be written down", async () => {
    const tools = await bench()
    await tools.store.write(`${listRecord(OWNER)}000000001.json`, "{")
    expect((await refusal(tools, PAPER))[1]).toBe("not_written_down")
    expect(await listOf(tools)).toHaveLength(2)
  })

  it("is refused for an account that has no bot", async () => {
    const tools = await bench()
    const viewer = {
      ...tools.viewer,
      role: "member" as const,
      accountId: "someones",
    }
    expect((await refusal({ ...tools, viewer }, PAPER))[0]).toBe(403)
  })
})
