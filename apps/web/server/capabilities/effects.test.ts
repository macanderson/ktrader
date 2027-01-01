/**
 * The effect that a command of a bot declares is the strictest one of what it really changes.
 * Each is given here, and the bot's commands before and after say what it did.
 */
import {
  CAPABILITIES,
  type CapabilityName,
  NAMES,
  isChange,
} from "@ktrader/capabilities/registry"
import { botOf } from "@ktrader/capabilities/capability"
import {
  type BotControl,
  type BotSide,
  DEFAULT_LIMITS,
  DEFAULT_MONEY,
  type Order,
} from "@ktrader/core"
import {
  CAPABILITY_EFFECTS,
  type CapabilityEffect,
} from "@ktrader/core/platform/capability"
import { readBotControl, writeBotStatus } from "@ktrader/db"
import { expect, it } from "vitest"

import { sendCommand } from "../../app/api/bot/service"
import type { BotCommand } from "../../app/bot/api"
import { botStatus, NOW, OWNER, testTools } from "../testing/tools"

const LOST: Order = {
  clientId: "run-1-lost-1",
  orderId: null,
  ticker: "KXBTC15M-26DEC281415-15",
  book: "bid",
  price: 5_400,
  qty: 100,
  tif: "ioc",
  postOnly: false,
  reduceOnly: false,
  expiresTs: NOW - 3_000_000,
  reason: "Buy yes",
  status: "unknown",
  filledQty: 0,
  avgPrice: null,
  fees: 0,
  createdTs: NOW - 3_600_000,
  updatedTs: NOW - 3_000_000,
  error: null,
}

const ARM: BotCommand = { kind: "arm", forMs: null }
const STRATEGY = "version:learned-odds@5"
/** Not the one that a bot trades by itself. */
const OTHER = "version:learned-odds@4"
const { openedTs: _, ...MONEY } = DEFAULT_MONEY

/** Commands that show everything a capability can do. Each is given to a bot that trades. */
const GIVEN: Partial<Record<CapabilityName, [BotSide, BotCommand][]>> = {
  bot_start: [["paper", ARM]],
  bot_stop: [["paper", { kind: "stop", sells: true }]],
  bot_set_limits: [
    [
      "real",
      { kind: "limits", limits: { ...DEFAULT_LIMITS, maxOpenOrders: 3 } },
    ],
  ],
  bot_set_money: [
    [
      "paper",
      {
        kind: "money",
        money: { ...MONEY, bankroll: 5_000_000_000 },
        limits: DEFAULT_LIMITS,
        newAccount: true,
      },
    ],
  ],
  bot_set_kalshi_account: [["real", { kind: "kalshi_account", subaccount: 3 }]],
  bot_start_paper_run: [["paper", { kind: "paper_run", starts: true }]],
  bot_assign_strategy: [["real", { kind: "assign", strategy: OTHER }]],
  bot_assign_strategies: [
    [
      "real",
      {
        kind: "assign_set",
        legs: [
          {
            id: "btc",
            strategy: STRATEGY,
            markets: [{ series: "KXBTC15M", share: 0.5 }],
          },
        ],
      },
    ],
  ],
  bot_start_over: [["paper", { kind: "start_over", strategy: STRATEGY }]],
  bot_clear_order: [["real", { kind: "clear", clientId: LOST.clientId }]],
}
/** Changes of a bot that do not change its commands. Each with where its effect is seen. */
const ELSEWHERE: Partial<Record<CapabilityName, string>> = {
  bot_move: "It changes the version that the server is asked to run.",
  bot_create: "It starts a bot that was not there.",
  bot_rename: "It changes the list of bots.",
  bot_shares_set: "It changes the list of bots.",
  bot_put_away: "It stops the bot and takes it off the list.",
  bot_run_delete: "It removes a run from the database.",
}

const json = (value: unknown): string => JSON.stringify(value) ?? ""

/** What a change of the commands of a bot that trades comes to. */
function effectsOf(before: BotControl, after: BotControl): CapabilityEffect[] {
  const differs = (...keys: (keyof BotControl)[]): boolean =>
    keys.some((key) => json(before[key]) !== json(after[key]))
  return [
    // A run goes by one plan, one account and one permission: with another one it ends.
    ...(differs(
      "enabled",
      "armedTs",
      "armedUntil",
      "plan",
      "mode",
      "subaccount"
    ) || before.money?.openedTs !== after.money?.openedTs
      ? (["power"] as const)
      : []),
    ...(differs("plan") ? (["strategy"] as const) : []),
    ...(differs("limits", "money", "flattenOnStop")
      ? (["setting"] as const)
      : []),
    ...(differs("clearedOrders") ? (["record"] as const) : []),
  ]
}
const strictest = (effects: readonly CapabilityEffect[]) =>
  CAPABILITY_EFFECTS.findLast((effect) => effects.includes(effect))

it.each(Object.entries(GIVEN))(
  "%s declares what it really does",
  async (name, given) => {
    const seen: CapabilityEffect[] = []
    for (const [side, command] of given) {
      const tools = testTools()
      const bot = await tools.bot(side)
      await writeBotStatus(tools.store, bot.viewer, {
        ...botStatus(side === "real" ? "live" : "paper"),
        ...{ shares: true, sets: true, grows: true, engine: 1_000 },
        ...{ paperOpenedTs: 0, paperRecord: null },
        openOrders: [LOST],
        accounts: {
          used: 0,
          usable: [0, 3].map((subaccount) => ({
            ...{ subaccount, cash: 500_000_000, cashElsewhere: 0 },
          })),
          isBound: false,
        },
      })
      if (command.kind !== "arm")
        expect(await sendCommand(bot, ARM)).toMatchObject({ ok: true })
      tools.clock.now += 1_000
      const before = await readBotControl(tools.store, bot.viewer)
      const answer = await sendCommand(bot, command)
      expect(answer.ok ? null : answer.refusal.error).toBeNull()
      const after = await readBotControl(tools.store, bot.viewer)
      seen.push(...effectsOf(before.control, after.control))
    }
    expect(
      CAPABILITIES[name as CapabilityName].effect,
      `effect of ${name} in packages/capabilities/src/registry.ts`
    ).toBe(strictest(seen))
  }
)

it("knows the effect and the bot of every change of a bot", () => {
  /** Neither acts on a bot that is there. */
  const NO_BOT = ["bot_create", "bot_run_delete"]
  for (const name of NAMES.filter(
    (one) => isChange(one) && one.startsWith("bot_")
  )) {
    expect(name in GIVEN || name in ELSEWHERE, name).toBe(true)
    expect(
      botOf(CAPABILITIES[name]) === null,
      `${name} in packages/capabilities/src/registry.ts has to say which bot it acts on: a field "bot" in its input, or actsOn.`
    ).toBe(NO_BOT.includes(name))
  }
})
