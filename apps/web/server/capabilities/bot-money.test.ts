import {
  assignSet,
  changeBotControl,
  readBotControl,
  writeBotStatus,
} from "@ktrader/db"
import { defaultPlan } from "@ktrader/core"
import { DOLLAR, MOST_CASH, MOST_QTY } from "@ktrader/core/units"
import { beforeEach, expect, it } from "vitest"

import {
  botStatus,
  NOW,
  OWNER,
  type TestTools,
  testTools,
} from "../testing/tools"
import { invokeWithWhy as invoke } from "../testing/invoke"

import type { Asker } from "./invoke"
import { readApprovals } from "./store"

const PAPER = { ...OWNER, side: "paper" } as const

let tools: TestTools
let asker: Asker
beforeEach(async () => {
  tools = testTools()
  asker = { viewer: OWNER, tools, via: "app", conversation: "talk" }
  await writeBotStatus(tools.store, PAPER, {
    ...botStatus("paper"),
    shares: true,
    sets: true,
  })
})

/** Makes a change and answers with its card and what is stored then. */
async function set(name: string, input: object) {
  const answer = await invoke(name, { bot: "paper", ...input }, asker)
  if (!answer.ok) throw new Error(answer.refusal.error)
  const { approval: card } = answer.value
  if (card?.state !== "done") throw new Error("It was not done.")
  const { control } = await readBotControl(tools.store, PAPER)
  return { card, control }
}
const refused = async (name: string, input: object): Promise<string> => {
  const answer = await invoke(name, { bot: "paper", ...input }, asker)
  return answer.ok ? "It was done." : answer.refusal.error
}

it("takes what the page takes: parts of a contract, and as much as can be counted", async () => {
  const most = { dollars: MOST_CASH / DOLLAR, contracts: MOST_QTY / 100 }
  const { control } = await set("bot_set_limits", {
    limits: {
      ...{ maxOrderContracts: 0.29, maxQuoteAgeSeconds: 90 },
      ...{ minSecondsToClose: 7_200, maxOrdersPerMinute: 20_000 },
      ...{ maxOpenOrders: Number.MAX_SAFE_INTEGER },
      maxDailyLossDollars: most.dollars,
    },
  })
  expect(control.limits).toMatchObject({
    ...{ maxOrderContracts: 0.29, maxQuoteAgeMs: 90_000 },
    ...{ minSecondsToClose: 7_200, maxOrdersPerMinute: 20_000 },
    ...{ maxOpenOrders: Number.MAX_SAFE_INTEGER, maxDailyLoss: MOST_CASH },
  })
  const largest = await set("bot_set_limits", {
    limits: { maxOrderContracts: most.contracts },
  })
  expect(largest.control.limits.maxOrderContracts).toBe(most.contracts)

  const money = {
    ...{ paperAccountDollars: 2_000_000, minTradeDollars: 1_500_000 },
    maxTradeDollars: most.dollars,
  }
  for (const sizing of [
    { kind: "contracts", contracts: 2_147_483_647 },
    { kind: "dollars", dollars: 2_000_000 },
  ]) {
    const { control } = await set("bot_set_money", { ...money, sizing })
    expect(control.money).toMatchObject({
      ...{ bankroll: 2_000_000 * DOLLAR, maxTrade: MOST_CASH },
      sizing: { kind: sizing.kind },
    })
  }
})

it("lets a share of the account and a sum take each other's place", async () => {
  const share = await set("bot_set_limits", {
    limits: { maxDailyLossPercent: 5 },
  })
  expect(share.control.money?.shares).toEqual({ maxDailyLoss: 0.05 })
  expect(share.control.limits.maxDailyLoss).toBeNull()
  expect(JSON.stringify(share.card.details)).toContain("5% of the account")

  // What is not named stays, the share too.
  const size = await set("bot_set_money", {
    maxTradePercent: 10,
    sizing: { kind: "kelly", fraction: 0.25 },
  })
  expect(size.control.money).toMatchObject({
    shares: { maxDailyLoss: 0.05, maxTrade: 0.1 },
    maxTrade: null,
    sizing: { kind: "kelly", fraction: 0.25 },
  })

  const sum = await set("bot_set_money", {
    maxTradeDollars: 20,
    limits: { maxDailyLossDollars: 50 },
  })
  expect(sum.control.money?.shares).toBeUndefined()
  expect(sum.control.money?.maxTrade).toBe(20 * DOLLAR)
  expect(sum.control.limits.maxDailyLoss).toBe(50 * DOLLAR)
})

it("changes how the stakes follow the measured edge, one number at a time", async () => {
  const { control, card } = await set("bot_set_money", {
    followsEdge: { halfLifeDays: 60 },
  })
  expect(control.money?.edge).toEqual({
    follows: true,
    priorOrders: 1_000,
    halfLifeDays: 60,
  })
  expect(JSON.stringify(card.details)).toContain("after 60 days")
})

it("refuses an amount that is given twice, and a share for a bot that reads sums", async () => {
  expect(
    await refused("bot_set_limits", {
      limits: { maxDailyLossPercent: 5, maxDailyLossDollars: 5 },
    })
  ).toMatch(/not both/)
  await writeBotStatus(tools.store, PAPER, botStatus("paper"))
  expect(
    await refused("bot_set_limits", { limits: { maxDailyLossPercent: 5 } })
  ).toMatch(/older version/)
})

it("turns the moving of cash at Kalshi off and on again, for a bot with real money that can move it", async () => {
  const REAL = { ...OWNER, side: "real" } as const
  const report = (movesCash?: boolean) =>
    writeBotStatus(tools.store, REAL, {
      ...botStatus("live"),
      shares: true,
      ...(movesCash !== undefined && { movesCash }),
    })
  const moneyOfReal = async () =>
    (await readBotControl(tools.store, REAL)).control.money
  await report()
  const off = { bot: "real", movesCash: false }
  // Whether it is asked to begin or to leave off, a bot that cannot do it says so.
  for (const movesCash of [false, true])
    expect(await refused("bot_set_money", { bot: "real", movesCash })).toMatch(
      /older version/
    )
  expect(await moneyOfReal()).not.toHaveProperty("moveCash")

  await report(true)
  const { card } = await set("bot_set_money", off)
  expect(JSON.stringify(card.details)).toContain("The bot leaves the cash")
  expect(await moneyOfReal()).toMatchObject({ moveCash: false })
  // What is not named stays.
  await set("bot_set_money", { bot: "real", maxTradePercent: 10 })
  expect(await moneyOfReal()).toMatchObject({ moveCash: false })
  await set("bot_set_money", { bot: "real", movesCash: true })
  expect(await moneyOfReal()).not.toHaveProperty("moveCash")

  expect(await refused("bot_set_money", { movesCash: false })).toMatch(
    /Only the bot with real money/
  )

  // In a numbered subaccount what was set stays, and can be switched on again. After that there is nothing to switch.
  await set("bot_set_money", off)
  await report(false)
  await set("bot_set_money", { bot: "real", maxTradePercent: 12 })
  expect(await moneyOfReal()).toMatchObject({ moveCash: false })
  await set("bot_set_money", { bot: "real", movesCash: true })
  expect(await moneyOfReal()).not.toHaveProperty("moveCash")
  for (const movesCash of [false, true])
    expect(await refused("bot_set_money", { bot: "real", movesCash })).toMatch(
      /numbered subaccount/
    )
})

it("shows every strategy of a set, and where each one trades, before a start", async () => {
  await assignSet(tools.store, PAPER, NOW, [
    {
      id: "a",
      rule: defaultPlan().rule,
      markets: [
        { series: "KXBTC15M", share: 1 },
        { series: "KXETH15M", share: 0.5 },
      ],
    },
  ])
  const answer = await invoke("bot_start", { bot: "paper" }, asker)
  expect(answer.ok, JSON.stringify(answer)).toBe(true)
  const [card] = await readApprovals(tools.store, OWNER)
  expect(card?.details).toEqual(
    expect.arrayContaining([
      {
        label: "Trades 1",
        value: "Bitcoin: 100% of the stake, Ethereum: 50% of the stake",
      },
    ])
  )
})

it.each([
  ["bot_set_limits", { limits: { maxOpenOrders: 3 } }],
  ["bot_set_money", { sizing: { kind: "kelly", fraction: 0.25 } }],
])(
  "%s is refused when somebody else changes the settings after it read them",
  async (name, input) => {
    const { store } = tools
    const { compareAndSwap } = store
    let isBetween = false
    // The command is written down after the settings were read and before they are replaced.
    store.compareAndSwap = async (document, body, expected) => {
      if (document.includes("/command-record/") && !isBetween) {
        isBetween = true
        await changeBotControl(store, PAPER, NOW + 1, ({ limits }) => ({
          limits: { ...limits, maxOrdersPerMinute: 7 },
        }))
      }
      return compareAndSwap(document, body, expected)
    }
    expect(await refused(name, input)).toMatch(/have changed since/)
    expect(isBetween).toBe(true)
    const { control } = await readBotControl(store, PAPER)
    expect(control.limits.maxOrdersPerMinute).toBe(7)
    expect(control.limits.maxOpenOrders).not.toBe(3)
  }
)
