import { type BotAccounts } from "@ktrader/core"
import { readBotControl, writeBotStatus } from "@ktrader/db"
import { beforeEach, expect, it } from "vitest"

import { botStatus, OWNER, type TestTools, testTools } from "../testing/tools"
import { invokeWithWhy as invoke } from "../testing/invoke"

import type { Asker } from "./invoke"

const REAL = { ...OWNER, side: "real" } as const
const ACCOUNTS: BotAccounts = {
  used: 0,
  usable: [
    { subaccount: 0, cash: 500_000_000, cashElsewhere: 0 },
    { subaccount: 3, cash: 100_000_000, cashElsewhere: 40_000_000 },
  ],
  isBound: false,
}

let tools: TestTools
let asker: Asker
beforeEach(() => {
  tools = testTools()
  // The command line, which is an agent like the one of the app.
  asker = { viewer: OWNER, tools, via: "cli", conversation: null }
})

const says = (accounts: Partial<BotAccounts>) =>
  writeBotStatus(tools.store, REAL, {
    ...botStatus("live"),
    accounts: { ...ACCOUNTS, ...accounts },
  })
const pick = (subaccount: number) =>
  invoke("bot_set_kalshi_account", { bot: "real", subaccount }, asker)
const picked = async () =>
  (await readBotControl(tools.store, REAL)).control.subaccount

it("lets an agent move the bot with real money to another account at once", async () => {
  await says({})
  const status = await invoke("bot_status", { bot: "real" }, asker)
  expect(status).toMatchObject({
    ok: true,
    value: {
      value: {
        bot: {
          kalshiAccounts: {
            used: 0,
            told: null,
            usable: [
              {
                subaccount: 0,
                balanceDollars: 500,
                cashDollars: 500,
                cashElsewhereDollars: 0,
              },
              {
                subaccount: 3,
                balanceDollars: 140,
                cashDollars: 100,
                cashElsewhereDollars: 40,
              },
            ],
            hasSomethingOpen: false,
          },
        },
      },
    },
  })
  expect(await pick(3)).toMatchObject({
    ok: true,
    value: {
      kind: "done",
      approval: {
        outcome: "Told the bot with real money to trade in subaccount 3.",
        details: expect.arrayContaining([
          { label: "Account now", value: "the main account" },
          { label: "Account from then on", value: "subaccount 3" },
        ]) as unknown,
      },
    },
  })
  expect(await picked()).toBe(3)
})

it("refuses what the page refuses, in the same words", async () => {
  const refused = async (subaccount: number) => {
    const answer = await pick(subaccount)
    return answer.ok ? "It was done." : answer.refusal.error
  }
  await says({ isBound: true })
  expect(await refused(3)).toMatch(/still has orders, or contracts/)
  expect(await refused(4)).toMatch(/can't use subaccount 4/)
  expect(await refused(0)).toMatch(/in this account already/)
  const paper = { bot: "paper", subaccount: 3 }
  expect((await invoke("bot_set_kalshi_account", paper, asker)).ok).toBe(false)
  expect(await picked()).toBeUndefined()
})

it("tells apart a bot that has not reported, one that is too old, and storage that does not answer", async () => {
  const refusal = async () => {
    const answer = await pick(3)
    return answer.ok ? null : answer.refusal
  }
  expect(await refusal()).toEqual({
    reason: "no_bot",
    error:
      "No bot for real money has reported yet, so nobody can tell which accounts it can use. Start the bot's program, then pick the account.",
  })
  await writeBotStatus(tools.store, REAL, botStatus("live"))
  expect(await refusal()).toEqual({
    reason: "old_bot",
    error:
      "The bot on your server is an older version that can't change its account at Kalshi. Update the bot on its server, then pick the account.",
  })
  const { store } = tools
  const read = store.read.bind(store)
  store.read = (name) =>
    name.endsWith("/status.json")
      ? Promise.reject(new Error("No answer."))
      : read(name)
  expect(await refusal()).toMatchObject({
    reason: "unreachable",
    error: expect.stringMatching(/File storage does not answer/) as string,
  })
  expect(await picked()).toBeUndefined()
})
