/** A start never puts the standard settings in the place of what the owner chose. */
import { type BotStatus, DEFAULT_LIMITS, planFor } from "@ktrader/core"
import { findVersion } from "@ktrader/core/strategy/catalog"
import {
  botFolder,
  type DocumentStore,
  memoryStore,
  NO_SIGNALS,
  writeBotStatus,
} from "@ktrader/db"
import { beforeEach, describe, expect, it } from "vitest"

import type { BotCommand } from "../../bot/api"
import type { BotOwner } from "../../bot/side"
import { readCommands } from "./audit"
import { type BotTools, readBot, sendCommand } from "./service"

const NOW = Date.UTC(2026, 11, 30, 19)
const HOUR = 3_600_000

const ARM: BotCommand = { kind: "arm", forMs: null }
/** Not the one that a bot trades by itself. */
const ASSIGN: BotCommand = {
  kind: "assign",
  strategy: "version:learned-odds@4",
}
const MONEY = {
  kind: "money",
  money: {
    bankroll: 0,
    sizing: { kind: "percent", percent: 3 },
    minTrade: 2_000_000,
    maxTrade: 40_000_000,
  },
  limits: { ...DEFAULT_LIMITS, maxDailyLoss: 70_000_000 },
  newAccount: false,
} satisfies BotCommand

describe.each([
  { side: "real", mode: "live", bankroll: 0 },
  { side: "paper", mode: "paper", bankroll: 2_000_000_000 },
] as const)("damaged commands: $side", ({ side, mode, bankroll }) => {
  const viewer: BotOwner = { userId: "owner", role: "owner", side }
  const settings = { ...MONEY, money: { ...MONEY.money, bankroll } }
  const status = {
    runId: "run-1",
    heartbeatTs: NOW,
    revision: 0,
    mode,
    state: "running",
    stopReason: null,
    note: "Trading.",
    limits: DEFAULT_LIMITS,
    cash: 0,
    atRisk: 0,
    pnlToday: 0,
    pnlTotal: 0,
    feesTotal: 0,
    drawdown: 0,
    openOrders: [],
    positions: [],
    armedUntil: null,
    rule: null,
    shift: {
      holder: "a",
      startedTs: NOW,
      endsTs: null,
      leaseUntil: NOW + HOUR,
    },
    signals: NO_SIGNALS,
    problem: null,
    money: null,
    openEnds: true,
  } satisfies BotStatus & Record<string, unknown>

  let store: DocumentStore
  let tools: BotTools
  const send = (command: BotCommand) => sendCommand(tools, command)

  beforeEach(async () => {
    let ids = 0
    store = { ...memoryStore(), kind: "blob" }
    tools = {
      sample: null,
      viewer,
      caller: "person",
      store,
      openDb: () => Promise.resolve(null),
      commit: null,
      now: () => NOW,
      newId: () => `command-${++ids}`,
    }
    await writeBotStatus(store, viewer, status)
    await store.write(`${botFolder(viewer)}control.json`, "{ not json")
  })

  it("refuse a start and say what is lost, until all of it is saved again", async () => {
    expect(await send(ARM)).toEqual({
      ok: false,
      status: 409,
      refusal: {
        reason: "lost_settings",
        error:
          "The bot's commands in file storage were damaged. The strategy, the trade size and the limits that you chose are lost. Assign a strategy on the Strategies page and save the trading settings again. Then start the bot.",
      },
    })
    expect(await readBot(tools)).toMatchObject({
      value: { controlProblem: "damaged", control: { enabled: false } },
    })
    const list = await readCommands(store, viewer, 1)
    expect(list).toMatchObject({
      entries: [{ command: ARM, outcome: { kind: "refused" } }],
    })

    expect(await send(ASSIGN)).toMatchObject({
      ok: true,
      value: { reading: { lost: ["money", "limits"] } },
    })
    expect(await send(ARM)).toMatchObject({
      refusal: {
        reason: "lost_settings",
        error:
          "The bot's commands in file storage were damaged. The trade size and the limits that you chose are lost. Save the trading settings again. Then start the bot.",
      },
    })

    expect(await send(settings)).toMatchObject({ ok: true })
    expect(await send(ARM)).toMatchObject({
      ok: true,
      value: {
        reading: {
          permission: { ok: true },
          control: {
            enabled: true,
            mode,
            plan: planFor(findVersion("learned-odds@4")!.rule),
            money: settings.money,
            limits: settings.limits,
          },
        },
      },
    })
  })

  it("never keep the owner from a stop", async () => {
    for (const command of [
      { kind: "stop" },
      { kind: "stop", sells: true },
    ] as const)
      expect(await send(command)).toMatchObject({
        ok: true,
        value: {
          entry: { outcome: { kind: "done" } },
          reading: { control: { enabled: false } },
        },
      })
    // Nor in between, with a part of it saved.
    await send(ASSIGN)
    expect(await send({ kind: "stop" })).toMatchObject({ ok: true })
    expect(await send(ARM)).toMatchObject({
      refusal: { reason: "lost_settings" },
    })
  })
})
