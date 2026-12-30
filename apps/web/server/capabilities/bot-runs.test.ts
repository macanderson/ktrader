/** What a yes to a start really stores, held against what the card said. */
import type { BotControl } from "@ktrader/core"
import { PAPER_RUN, PAPER_RUN_LIMITS } from "@ktrader/core/go-live/paper-run"
import { DEFAULT_MONEY, PAPER_LIMITS } from "@ktrader/core/money"
import { STRATEGY_VERSIONS } from "@ktrader/core/strategy/catalog"
import {
  changeBotControl,
  readBotControl,
  startPaperRun,
  stopBot,
  writeBotStatus,
} from "@ktrader/db"
import { beforeEach, describe, expect, it } from "vitest"

import { LIMIT_FIELDS } from "../../app/bot/limits"
import { sizingSentence } from "../../app/bot/money"
import {
  ENDS_PAPER_RUN,
  OPENS_PAPER_RUN,
  PAPER_RUN_LIMITS_FIXED,
} from "../../app/bot/words"
import {
  botStatus,
  NOW,
  OWNER,
  type TestTools,
  testTools,
} from "../testing/tools"

import { approve } from "./approve"
import { type Asker, invoke } from "./invoke"
import { limitNow } from "./plain"

const PAPER = { ...OWNER, side: "paper" } as const
const STRATEGY = `version:${STRATEGY_VERSIONS.at(-1)?.id}`

let tools: TestTools
let asker: Asker
beforeEach(async () => {
  tools = testTools()
  asker = { viewer: OWNER, tools, via: "app", conversation: "talk" }
  await writeBotStatus(tools.store, PAPER, {
    ...botStatus("paper"),
    shares: true,
    engine: 99,
    paperRecord: null,
  })
})

const control = async (): Promise<BotControl> =>
  (await readBotControl(tools.store, PAPER)).control

async function card(name: string, input: object) {
  const answer = await invoke(name, input, asker)
  if (!answer.ok) throw new Error(answer.refusal.error)
  if (answer.value.kind !== "asked") throw new Error("It was not asked for.")
  const { id, summary, details } = answer.value.approval
  return {
    summary,
    said: Object.fromEntries(details.map((one) => [one.label, one.value])),
    yes: async () => {
      expect(await approve(id, "button", asker)).toMatchObject({
        value: { state: "done" },
      })
      return control()
    },
  }
}

/** The size and every limit of the card are the ones that hold afterwards. */
function expectSame(
  said: Record<string, string>,
  { money, limits }: BotControl
): void {
  expect(said.Size).toBe(money && sizingSentence(money.sizing))
  for (const field of LIMIT_FIELDS)
    expect(said[field.label]).toBe(limitNow(field, limits, money?.shares))
}

describe("while the bot is on the paper run", () => {
  beforeEach(() => startPaperRun(tools.store, PAPER, NOW - 1_000, true))

  it("says that a start on a strategy ends the run, and what holds then", async () => {
    await stopBot(tools.store, PAPER, NOW - 500)
    const { said, yes } = await card("bot_start", { side: "paper" })
    expect(said["Paper run"]).toBe(ENDS_PAPER_RUN)
    const after = await yes()
    expect(after.limits).toEqual(PAPER_LIMITS)
    expect(after.money?.bankroll).toBe(DEFAULT_MONEY.bankroll)
    expectSame(said, after)
  })

  it("says that another strategy ends the run, and names the frozen one", async () => {
    const { said, yes } = await card("bot_assign_strategy", {
      side: "paper",
      strategy: STRATEGY,
    })
    expect(said["Paper run"]).toBe(ENDS_PAPER_RUN)
    expect(said["Strategy now"]).not.toBe(said.Strategy)
    expectSame(said, await yes())
  })

  it("goes on with the run in the same account", async () => {
    await stopBot(tools.store, PAPER, NOW - 500)
    const { summary, said, yes } = await card("bot_start_paper_run", {})
    expect(summary).toMatch(/goes on with the paper run/)
    expect(said).not.toHaveProperty("Paper account")
    expect((await yes()).money?.openedTs).toBe(NOW - 1_000)
  })

  it("begins a new run in place of an old one, and says so", async () => {
    await changeBotControl(tools.store, PAPER, NOW - 500, () => ({
      limits: { ...PAPER_RUN_LIMITS, maxDrawdown: 1_000_000 },
    }))
    const { said, yes } = await card("bot_start_paper_run", {})
    expect(said["Paper account"]).toBe(OPENS_PAPER_RUN)
    expect((await yes()).money).toMatchObject({
      bankroll: PAPER_RUN.bankroll,
      openedTs: NOW,
    })
  })

  it("asks for no other limits, because they are fixed", async () => {
    expect(
      await invoke(
        "bot_set_limits",
        { side: "paper", limits: { maxDailyLossDollars: 5 } },
        asker
      )
    ).toMatchObject({ refusal: { error: PAPER_RUN_LIMITS_FIXED } })
  })

  it("says that starting over ends the run", async () => {
    const { said, yes } = await card("bot_start_over", { strategy: STRATEGY })
    expect(said["Paper account"]).toBe(ENDS_PAPER_RUN)
    expectSame(said, await yes())
  })
})

it("says that a paper run takes the place of the account there is", async () => {
  const { said } = await card("bot_start_paper_run", {})
  expect(said["Paper account"]).toBe(OPENS_PAPER_RUN)
})

it("says what a first start sets, and nothing about a paper run", async () => {
  const { said, yes } = await card("bot_start", { side: "paper" })
  expect(said).not.toHaveProperty("Paper run")
  expectSame(said, await yes())
})

it("starts over with a new account, until the owner stops it", async () => {
  const { said, yes } = await card("bot_start_over", { strategy: STRATEGY })
  expect(said["Paper account"]).toMatch(/takes the place/)
  const after = await yes()
  expect(after).toMatchObject({ enabled: true, armedUntil: null })
  expectSame(said, after)
})
