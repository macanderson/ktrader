/**
 * The web app's half of the gate for a pace (`strategy/pace-gate.ts`): a bot with real money
 * gets no strategy that follows every change of the market, by whatever command, and a bot on
 * paper does. The bot's own half is in `apps/bot/src/paced.test.ts`.
 */
import { planFor } from "@ktrader/core"
import {
  ENTRIES_BY_CHANGE,
  EXITS_BY_CHANGE,
} from "@ktrader/core/rules/pace-test"
import { ENGINE_VERSION } from "@ktrader/core/strategy/version"
import {
  changeBotControl,
  ownerOfBot,
  readBotControl,
  writeBotStatus,
} from "@ktrader/db"
import { expect, it } from "vitest"

import { botStatus, NOW, OWNER, testTools } from "../../../server/testing/tools"
import { readBot, sendCommand } from "../bot/service"
import type { BotTools } from "../bot/service"
import { changeBots } from "./changes"

const SERIES = "KXETH15M"
const legs = (version: string) => [
  {
    ...{ id: "a", strategy: `version:${version}` },
    markets: [{ series: SERIES, share: 1 }],
  },
]
/** Every way to give a bot a strategy. */
const WAYS = (version: string) => [
  { kind: "assign", strategy: `version:${version}` },
  { kind: "assign_set", legs: legs(version) },
]
const REFUSED = {
  ok: false,
  refusal: {
    reason: "bad_plan",
    error: expect.stringMatching(/trades on paper only/) as string,
  },
}

/** The tools of one side, whose bot runs on the newest engine. */
async function bot(side: "paper" | "real"): Promise<BotTools> {
  const tools = await testTools().bot(side)
  await writeBotStatus(tools.store, ownerOfBot(OWNER, { id: side, side }), {
    ...botStatus(side === "real" ? "live" : "paper"),
    ...{ engine: ENGINE_VERSION, grows: true, sets: true, shares: true },
    listed: true,
  })
  return tools
}
const planOf = async ({ store, viewer }: BotTools) =>
  (await readBotControl(store, viewer)).control.plan

it.each(["pace-test@2", "pace-test@4"])(
  "gives %s to the bot on paper and never to the one with real money",
  async (version) => {
    for (const command of WAYS(version)) {
      const real = await bot("real")
      const before = await planOf(real)
      expect(await sendCommand(real, command)).toMatchObject(REFUSED)
      expect(await planOf(real)).toEqual(before)
      const paper = await bot("paper")
      expect(await sendCommand(paper, command)).toMatchObject({ ok: true })
      expect(await planOf(paper)).not.toBeNull()
    }
  }
)

it("gives the one that decides in its turns to real money as well", async () => {
  for (const command of WAYS("pace-test@1"))
    expect(await sendCommand(await bot("real"), command)).toMatchObject({
      ok: true,
    })
})

it("makes no bot with real money on one, and makes it on paper", async () => {
  const make = async (side: "paper" | "real") =>
    changeBots(await bot("paper"), {
      ...{ kind: "create", name: `Fast ${side}`, side, starts: true },
      ...{ series: side === "real" ? SERIES : null },
      ...{ share: side === "real" ? 1_000 : null, legs: legs("pace-test@2") },
    })
  expect(await make("real")).toMatchObject(REFUSED)
  expect(await make("paper")).toMatchObject({ ok: true })
})

it("does not start real money on a plan that is there already, and the page says why", async () => {
  for (const rule of [ENTRIES_BY_CHANGE, EXITS_BY_CHANGE]) {
    const real = await bot("real")
    await changeBotControl(real.store, real.viewer, NOW, () => ({
      ...{ mode: "live", plan: planFor(rule) },
    }))
    expect(
      await sendCommand(real, { kind: "arm", forMs: 3_600_000 })
    ).toMatchObject(REFUSED)
    expect(await readBot(real)).toMatchObject({
      value: {
        planProblem: expect.stringMatching(/trades on paper only/) as string,
      },
    })
    const { control } = await readBotControl(real.store, real.viewer)
    expect(control.enabled).toBe(false)
  }
})
